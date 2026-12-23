import { minute, thresholds } from './monitorEngine.js'
import type { Direction, Movement, Sample, Settings, Track } from './monitorEngine.js'

// An episode belongs to one security. Its first exchange timestamp is stable
// even if a later turn joins several moves into a single range.
export interface EventInfo {
  episode?: { kind: 'move' | 'range', start: number }
  silent?: true
  breakout?: { from: number, percent: number }
}

type Hit = { at: number, direction: Direction, start: number }
export type Activity =
  | { kind: 'moves', hits: Hit[] }
  | { kind: 'range', start: number, last: number, low: number, high: number }

const horizon = 5 * minute

// Call only after observe accepted a new sample, including ticks with no
// movement: a gradual exit from a range can outrun a latched rapid move.
export function classifyActivity(track: Track, sample: Sample, settings: Settings, move?: Movement): (Movement & EventInfo) | undefined {
  const { at, price } = sample
  if (at < track.since) return
  const priority = !!(move?.daily || move?.targets?.length)
  let event: (Movement & EventInfo) | undefined = move
  const range = track.activity
  if (range?.kind === 'range') {
    if (at - range.last >= horizon) {
      delete track.activity
    } else {
      // Freeze the band at confirmation. Moving the bounds after every quote
      // would hide a steady breakout composed of small steps.
      const from = price > range.high ? range.high : range.low
      const delta = price > range.high || price < range.low ? (price / from - 1) * 100 : 0
      const percent = Math.round(delta * 1e4) / 1e4
      if (Math.abs(percent) >= thresholds[settings.sensitivity][0]) {
        delete track.activity
        if (settings.rapid) {
          const direction = priority && move ? move.direction : percent > 0 ? 1 : -1
          event = { ...move, direction, breakout: { from, percent } }
        }
      } else {
        // A target or a new daily level stands alone; neither extends nor
        // interrupts an ongoing range.
        if (!move || priority) return move
        range.last = at
        return { ...move, episode: { kind: 'range', start: range.start }, silent: true }
      }
    }
  }
  if (!event || priority) return event

  // Keep raw turns, not just merged rows: a repeat can put a direction
  // inside the rolling window even when its first occurrence has aged out.
  const hits = track.activity?.kind === 'moves' ? track.activity.hits.filter(h => at - h.at <= horizon) : []
  const last = hits.at(-1)
  const repeat = last && last.direction === event.direction && at - last.start <= minute
  const start = repeat ? last.start : at
  hits.push({ at, direction: event.direction, start })
  let turns = 0
  for (let i = 1; i < hits.length; i++) {
    if (hits[i]!.direction !== hits[i - 1]!.direction) turns++
  }
  if (turns >= 2) {
    const first = hits[0]!.start
    let low = price
    let high = price
    for (const p of track.window) {
      if (p.at < first) continue
      low = Math.min(low, p.price)
      high = Math.max(high, p.price)
    }
    track.activity = { kind: 'range', start: first, last: at, low, high }
    return { ...event, episode: { kind: 'range', start: first } }
  }
  track.activity = { kind: 'moves', hits }
  return { ...event, episode: { kind: 'move', start }, ...(repeat ? { silent: true } : {}) }
}
