import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import { classifyActivity } from './monitorActivity.js'
import { defaults, exchangeTime, minute, newTrack, observe, thresholds } from './monitorEngine.js'
import type { Alert, Sample, Settings, Track } from './monitorEngine.js'
import { WatchlistError, type WatchlistStore } from './watchlist.js'

interface State {
  settings: Settings
  tracks: Record<string, Track>
  seq: number
  read: number
  events: Alert[]
  days: string[]
}

function empty(): State {
  return { settings: { ...defaults }, tracks: {}, seq: 0, read: 0, events: [], days: [] }
}

// Shared-account preview mirrors membership, never the owner's Track objects.
interface SharedStars {
  codes(hadStars: boolean): Promise<string[]>
  set(code: string, value: boolean): Promise<void>
}

export class Monitor {
  private state = empty()
  private loaded = false
  private checkpoint = 0
  private queue = Promise.resolve()
  constructor(private file: string, private list: WatchlistStore, private sharedStars?: SharedStars) {}

  get sharesStars() { return !!this.sharedStars }

  private serialize<T>(fn: () => Promise<T>) {
    const result = this.queue.then(async () => {
      if (!this.loaded) {
        try {
          const saved = JSON.parse(await readFile(this.file, 'utf8'))
          if (!saved.tracks || !saved.settings || !Array.isArray(saved.events)) throw new Error('Invalid monitor state')
          this.state = saved
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
        this.loaded = true
      }
      return fn()
    })
    this.queue = result.then(() => {}, () => {})
    return result
  }

  private async commit(next: State) {
    await mkdir(dirname(this.file), { recursive: true })
    await writeFile(this.file + '.tmp', JSON.stringify(next), { mode: 0o600 })
    await rename(this.file + '.tmp', this.file)
    this.state = next
    this.checkpoint = Date.now()
  }

  // Called inside serialize: a slow read cannot undo a later local star change.
  private async refreshStars() {
    const current = Object.keys(this.state.tracks)
    let codes: string[]
    if (this.sharedStars) {
      codes = await this.sharedStars.codes(current.length > 0)
    } else {
      if (!current.length) return
      // A security may occur in several groups. Only its final removal stops tracking.
      const list = await this.list.getState()
      const listed = new Set(list.groups.flatMap(group => group.codes))
      codes = current.filter(code => listed.has(code))
    }
    if (codes.length === current.length && codes.every((code, i) => code === current[i])) return
    const now = Date.now()
    const tracks = Object.fromEntries(codes.map(code => [code, this.state.tracks[code] ?? newTrack(now)]))
    await this.commit({ ...this.state, tracks })
  }

  async reconcile() {
    return this.serialize(async () => {
      await this.refreshStars()
      return Object.entries(this.state.tracks).map(([code, t]) => ({ code, at: t.last?.at ?? 0 }))
    })
  }

  async snapshot(brief = false, since = -1) {
    return this.serialize(async () => {
      const { settings, seq, read, events, tracks } = this.state
      // A single poll can contain a price hit followed by silent updates.
      // Keep the animation cursor independent from the unabridged log.
      const signal = events.find(e => !e.silent)
      const head = {
        seq, read, quiet: settings.quiet, count: Object.keys(tracks).length, latest: events[0]?.at ?? 0,
        signal: signal ? { id: signal.id, at: signal.at } : null,
      }
      if (brief) return head
      const stars = Object.entries(tracks).map(([code, t]) => ({
        code, name: t.last?.name || code, price: t.last?.price ?? 0,
        prev: t.last?.prev ?? 0, at: t.last?.at ?? 0, targets: t.targets,
      }))
      return { ...head, settings, stars, oldestDay: this.state.days[0], ...(since === seq ? {} : { events }) }
    })
  }

  async change(body: Record<string, unknown>, now = Date.now()) {
    return this.serialize(async () => {
      const { action, code, direction, price, id, through } = body
      if (this.sharedStars && (action === 'target' || action === 'cancel')) await this.refreshStars()
      const next = structuredClone(this.state)
      if (action === 'read') {
        if (typeof through !== 'number' || !Number.isSafeInteger(through) || through > next.seq || through < 0) {
          throw new WatchlistError('无效的已读位置')
        }
        if (through <= next.read) return
        next.read = through
      } else if (action === 'settings') {
        const { key, value } = body
        if (key === 'sensitivity' && typeof value === 'string' && Object.hasOwn(thresholds, value)) {
          next.settings.sensitivity = value as Settings['sensitivity']
        } else if ((key === 'rapid' || key === 'daily' || key === 'quiet' || key === 'reversal') && typeof value === 'boolean') {
          next.settings[key] = value
        } else throw new WatchlistError('无效的盯盘设置')
        if ((key === 'rapid' || key === 'reversal' || key === 'sensitivity') && this.state.settings[key] !== value) {
          for (const track of Object.values(next.tracks)) delete track.activity
        }
      } else {
        if (typeof code !== 'string' || !/^(SH|SZ)\d{6}$/.test(code)) throw new WatchlistError('证券代码无效')
        const track = next.tracks[code]
        if (action === 'star' && typeof body.value === 'boolean') {
          if (this.sharedStars) {
            await this.sharedStars.set(code, body.value)
            return this.refreshStars()
          }
          if (body.value) {
            if (!(await this.list.getState()).groups.some(g => g.codes.includes(code))) {
              throw new WatchlistError('请先同步自选股', 409)
            }
            next.tracks[code] ??= newTrack(now)
          } else {
            if (body.protectTargets === true && track?.targets.length) {
              throw new WatchlistError('请先在正式版取消该证券的到价提醒', 409)
            }
            delete next.tracks[code]
          }
        } else if (!track) throw new WatchlistError('请先添加星标', 409)
        else if (action === 'target') {
          if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0 || price > 1e8
            || Math.abs(price * 1000 - Math.round(price * 1000)) > 1e-5 || (direction !== 1 && direction !== -1)) {
            throw new WatchlistError('无效的目标价或方向')
          }
          if (track.last && (price - track.last.price) * direction <= 0) throw new WatchlistError('目标价与当前价格方向不符', 422)
          if (track.targets.length >= 10) throw new WatchlistError('每只证券最多 10 条到价提醒', 422)
          if (track.targets.some(t => t.price === price && t.direction === direction)) throw new WatchlistError('该提醒已存在', 409)
          track.targets.push({ id: randomUUID(), price, direction, createdAt: now })
        } else if (action === 'cancel' && typeof id === 'string') {
          track.targets = track.targets.filter(t => t.id !== id)
        } else throw new WatchlistError('无效的盯盘操作')
      }
      await this.commit(next)
    })
  }

  async consume(samples: readonly Sample[]) {
    if (!samples.length) return
    return this.serialize(async () => {
      const next = { ...this.state, tracks: structuredClone(this.state.tracks), days: [...this.state.days] }
      const added: Alert[] = []
      let changed = false
      for (const sample of samples) {
        const track = next.tracks[sample.code]
        if (!track) continue
        const previous = track.last
        const movement = observe(track, sample, next.settings)
        if (previous === track.last) continue
        const result = classifyActivity(track, sample, next.settings, movement)
        changed = true
        const day = exchangeTime(sample.at).date
        if (!next.days.includes(day)) next.days = [...next.days, day].sort().slice(-5)
        if (!result) continue
        const { code, name, at, price, prev } = sample
        added.push({ id: ++next.seq, code, name, at, price, percent: (price / prev - 1) * 100, ...result })
      }
      if (!changed) return
      const expired = this.state.days[0] !== next.days[0]
      if (added.length || expired) {
        next.events = [...added.reverse(), ...next.events].filter(e => exchangeTime(e.at).date >= next.days[0]!).slice(0, 3000)
        if (!next.events.some(e => e.id > next.read)) next.read = next.seq
      }
      // Persist a fired target and its deletion together, before any client sees it.
      if (added.length || expired || Date.now() - this.checkpoint >= minute) await this.commit(next)
      else this.state = next
    })
  }
}
