// All times are exchange timestamps, not wall-clock polling times.
export const minute = 60_000
export function exchangeTime(at: number) {
  const date = new Date(at + 8 * 60 * minute)
  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes()
  return {
    date: date.toISOString().slice(0, 10),
    minutes,
    weekday: date.getUTCDay() !== 0 && date.getUTCDay() !== 6,
    session: minutes >= 570 && minutes <= 690 ? 1 : minutes >= 780 && minutes <= 900 ? 2 : 0,
  }
}

export type Direction = 1 | -1
export interface Sample {
  code: string
  name: string
  at: number
  price: number
  prev: number
  // Cumulative volume in lots. Absent when the data source is not comparable.
  volume?: number
}
export const defaults = {
  rapid: true, reversal: true, daily: false, quiet: false,
  sensitivity: 'normal' as 'low' | 'normal' | 'high',
}
export type Settings = typeof defaults
export const thresholds = {
  low: [1.2, 2.25, 3],
  normal: [0.8, 1.5, 2],
  high: [0.5, 1, 1.3],
} as const

export interface Target { id: string, direction: Direction, price: number, createdAt: number }
export interface Movement {
  direction: Direction
  rapid?: { minutes: number, percent: number }
  reversal?: { from: number, percent: number }
  daily?: number
  targets?: number[]
  volumeRatio?: number
}
export interface Alert extends Movement {
  id: number
  code: string
  name: string
  at: number
  price: number
  percent: number
}
type Point = Pick<Sample, 'at' | 'price' | 'volume'>
export interface Track {
  since: number
  targets: Target[]
  last?: Sample
  window: Point[]
  rise: number
  fall: number
  swing: number
  high: number
  low: number
  rapidDirection: number
  legStart?: number
}
export function newTrack(since: number): Track {
  return { since, targets: [], window: [], rise: 0, fall: 0, swing: 0, high: 0, low: 0, rapidDirection: 0 }
}
const change = (price: number, base: number) => Math.round((price / base - 1) * 1e6) / 1e4

// Compare one complete minute with the preceding five; never mix minute bars
// with cumulative ticks or bridge lunch. Missing/reset volume is not evidence.
function relativeVolume(points: Point[], sample: Sample) {
  if (sample.volume === undefined) return
  const past = (minutes: number) => points.find(p => p.at >= sample.at - minutes * minute)
  const start = past(6)
  const last = past(1)
  if (!start?.volume || !last?.volume || last.at - start.at < 280_000 || sample.at - last.at < 48_000) return
  let volume = start.volume
  for (const p of points) {
    if (p.at < start.at) continue
    if (p.volume === undefined || p.volume < volume) return
    volume = p.volume
  }
  const baseline = (last.volume - start.volume) / 5
  if (baseline <= 0) return
  const ratio = (sample.volume - last.volume) / baseline
  if (ratio >= 2) return Math.round(ratio * 10) / 10
}

export function observe(track: Track, sample: Sample, settings: Settings): Movement | undefined {
  const { at, price, prev } = sample
  const last = track.last
  if (!Number.isFinite(at) || !Number.isFinite(price) || price <= 0 || !Number.isFinite(prev) || prev <= 0
    || (last && at <= last.at)) return
  const now = exchangeTime(at)
  if (!now.weekday || !now.session) return
  const prior = last && exchangeTime(last.at)
  const newDay = prior?.date !== now.date
  if (newDay) {
    track.high = track.low = price
    track.swing = track.rise = track.fall = 0
  }
  if (newDay || prior?.session !== now.session || !last || at - last.at > 90_000) {
    track.window = []
    track.legStart = at
    track.rapidDirection = 0
  }
  const [fast, slow, reversal] = thresholds[settings.sensitivity]
  track.window = track.window.filter(p => at - p.at <= 6 * minute)
  const result: Movement = { direction: price >= (last?.price ?? prev) ? 1 : -1 }
  const canEmit = at >= track.since
  // A rolling window can contain the same jump for minutes. Latch the leg
  // until the move has subsided, or a genuine counter-move takes over.
  const windows = [1, 5].map((minutes, i) => {
    const ref = track.window.find(p => p.at >= (track.legStart ?? 0) && at - p.at <= minutes * minute)
    const percent = ref ? change(price, ref.price) : 0
    return { minutes, percent, strength: Math.abs(percent) / (i ? slow : fast) }
  })
  const rapid = windows.find(w => w.strength >= 1)
  if (rapid) {
    const direction = Math.sign(rapid.percent) as Direction
    if (direction !== track.rapidDirection && canEmit && settings.rapid) {
      result.direction = direction
      result.rapid = { minutes: rapid.minutes, percent: rapid.percent }
    }
    // After a reversal the five-minute reference must not resurrect the
    // previous leg as soon as the one-minute counter-move leaves the window.
    if (track.rapidDirection && track.rapidDirection !== direction) track.legStart = last?.at ?? at
    track.rapidDirection = direction
  } else if (windows.every(w => w.strength < 0.55)) {
    track.rapidDirection = 0
  }

  // Track alternating peaks and troughs. A straight rise is not a rebound;
  // the opposite leg has to exist before it can reverse.
  track.high = Math.max(track.high, price)
  track.low = Math.min(track.low, price)
  const pullback = change(price, track.high)
  const rebound = change(price, track.low)
  if (!track.swing) {
    if (rebound >= fast || change(price, prev) >= fast) track.swing = 1
    else if (pullback <= -fast || change(price, prev) <= -fast) track.swing = -1
  } else if ((track.swing > 0 && pullback <= -reversal) || (track.swing < 0 && rebound >= reversal)) {
    const down = track.swing > 0
    track.swing = down ? -1 : 1
    if (canEmit && settings.reversal) {
      result.direction = down ? -1 : 1
      result.reversal = { from: down ? track.high : track.low, percent: down ? pullback : rebound }
    }
    track.high = track.low = price
  }

  const percent = change(price, prev)
  const level = Math.floor(Math.abs(percent) / 3) * 3
  const side = percent > 0 ? 'rise' : 'fall'
  if (level > track[side]) {
    track[side] = level
    if (canEmit && settings.daily && (last || track.since < Date.parse(now.date + 'T09:30:00+08:00'))) {
      result.daily = Math.sign(percent) * level
      result.direction = percent > 0 ? 1 : -1
    }
  }
  const hits = track.targets.filter(t => {
    if (at < t.createdAt) return false
    const before = last?.price ?? prev
    return (before - t.price) * t.direction < 0 && (price - t.price) * t.direction >= 0
  })
  if (hits.length) {
    result.targets = hits.map(t => t.price)
    result.direction = hits[0]!.direction
    track.targets = track.targets.filter(t => !hits.includes(t))
  }
  const ratio = relativeVolume(track.window, sample)
  if (ratio) result.volumeRatio = ratio
  const point: Point = { at, price }
  if (sample.volume !== undefined) point.volume = sample.volume
  track.window.push(point)
  track.last = sample
  return result.rapid || result.reversal || result.daily || result.targets ? result : undefined
}
