import { sessionMinute } from '../providers/trends.js'
import type { TrendPoint, TrendSeries } from '../types.js'
import { cnStamp, percent, round, signed, validDate } from './types.js'
import type { EvidenceTable, Material } from './types.js'

const positive = (n: number) => n > 0 && Number.isFinite(n)
const turnover = (n: number | null | undefined): n is number => n != null && n >= 0 && Number.isFinite(n)

// An upstream minute may be stamped with the END of the current minute.
// Never borrow that point's price or cumulative totals for an earlier cutoff.
function session(series: TrendSeries | undefined, date: string, until: string) {
  const minutes = new Map<number, TrendPoint>()
  for (const p of series?.points ?? []) {
    if (p.date !== date || p.time > until || !positive(p.close)) continue
    const slot = sessionMinute(p.time)
    if (slot >= 0) minutes.set(slot, p)
  }
  return [...minutes.values()].sort((a, b) => a.time.localeCompare(b.time))
}

function total(series: TrendSeries, points: TrendPoint[], field: 'amount' | 'volume') {
  const last = points.at(-1)
  if (!last) return
  const sum = last.sessionTotals?.[field]
  if (turnover(sum)) return sum
  if (series.volumeMode !== 'minute') return
  let value = 0
  for (const [i, p] of points.entries()) {
    const n = p[field]
    if (sessionMinute(p.time) !== i || !turnover(n)) return
    value += n
  }
  return value
}

// Same convention as the chart: opening print through this exact minute,
// median of 3–4 comparable sessions. Never divide a partial day by a full day.
function comparable(history: TrendSeries, last: TrendPoint, today: number | undefined) {
  const end = sessionMinute(last.time)
  if (end <= 0 || today === undefined) return
  const dates = [...new Set(history.points.map(p => p.date).filter(d => validDate(d) && d < last.date))]
  const samples: number[] = []
  for (const date of dates.sort().slice(-4)) {
    const past = session(history, date, last.time)
    if (past.at(-1)?.time !== last.time) continue
    const n = total(history, past, 'volume')
    if (n !== undefined) samples.push(n)
  }
  if (samples.length < 3) return
  samples.sort((a, b) => a - b)
  const median = (samples[1]! + samples[samples.length - 2]!) / 2
  if (median < 10 * end) return
  return [String(samples.length) + '日同期中位', median + '手', '累计量/同期', round(today / median) + '倍']
}

function tradingActivity(series: TrendSeries, points: TrendPoint[], history?: TrendSeries) {
  const last = points.at(-1)!
  const lots = total(series, points, 'volume')
  const amount = total(series, points, 'amount')
  const rows: string[][] = []
  if (lots !== undefined || amount !== undefined) {
    rows.push(['累计成交量', lots === undefined ? '—' : lots + '手',
      '累计成交额', amount === undefined ? '—' : round(amount / 10000) + '万元'])
  }
  if (history) {
    // A fallback provider may differ. In that case use its own numerator
    // at the same time, not the volume observed by another provider.
    const own = session(history, last.date, last.time)
    const volume = history.source === series.source && lots !== undefined ? lots
      : own.at(-1)?.time === last.time ? total(history, own, 'volume') : undefined
    const ratio = comparable(history, last, volume)
    if (ratio) rows.push(ratio)
  }
  return rows
}

export function intraday(m: Material, now: number, current?: TrendSeries, history?: TrendSeries, index?: TrendSeries) {
  const stamp = cnStamp(now)
  const date = stamp.slice(0, 10)
  const until = stamp.slice(11)
  const { code, asOf } = m.facts
  if (date <= asOf || until < '09:30') return
  const day = current?.code === code ? current : undefined
  const five = history?.code === code ? history : undefined
  const today = session(day, date, until)
  const fallback = session(five, date, until)
  const useDay = today.length && today.at(-1)!.time >= (fallback.at(-1)?.time ?? '')
  const points = useDay ? today : fallback
  const series = useDay ? day : five
  const last = points.at(-1)
  if (!series || !last) return
  const marketAt = date + 'T' + last.time + ':00+08:00'
  const first = points[0]!
  // Do not use an old day's preClose on a suspended security.
  const base = today.length && day && positive(day.preClose) ? day.preClose : series.preClose
  const previous = positive(base) ? base : undefined
  const high = (p: TrendPoint) => positive(p.high) ? Math.max(p.close, p.high) : p.close
  const low = (p: TrendPoint) => positive(p.low) ? Math.min(p.close, p.low) : p.close
  const peak = points.reduce((a, b) => high(a) >= high(b) ? a : b)
  const bottom = points.reduce((a, b) => low(a) <= low(b) ? a : b)
  const price = (v: number) => v.toFixed(2) + '元'
  const change = (p: TrendPoint) => previous ? signed(percent(p.close, previous)) : '—'
  const benchmark = index?.code === 'SH000300' && positive(index.preClose) ? index : undefined
  const sync = new Map(session(benchmark, date, last.time).map(p => [p.time, p.close]))
  const rows = [
    ['昨收', previous ? price(previous) : '—', '今开',
      first.time === '09:30' && positive(first.open) ? price(first.open) : '—'],
    ['最新', price(last.close), '较昨收', change(last)],
    ['高 ' + peak.time, price(high(peak)), '低 ' + bottom.time, price(low(bottom))],
    ...tradingActivity(series, points, five),
  ]
  const sample = points.filter(p => p === first || p === last || p === peak || p === bottom || sessionMinute(p.time) % 30 === 0)
  const tables: EvidenceTable[] = [{
    title: date + ' ' + last.time + ' · ' + (series.source === 'eastmoney' ? '东财分时' : '腾讯分时') + '样本',
    columns: ['项目', '数值', '项目', '数值'], rows,
  }, {
    title: '分时路径 · 同一分钟较昨收',
    columns: ['时间', '个股价格', '个股涨跌', '沪深 300'],
    rows: sample.map(p => {
      const level = sync.get(p.time)
      return [p.time, price(p.close), change(p), level && benchmark ? signed(percent(level, benchmark.preClose)) : '—']
    }),
  }]
  return { marketAt, tables }
}
