import type { Kline, MarketProvider } from '../types.js'
import { AnalysisError, bounded, cnStamp, md, movement, ordinaryShare, percent, round, signed, validDate } from './types.js'
import type { EvidenceTable, Material } from './types.js'

export function completedBefore(now: number) {
  const stamp = cnStamp(now)
  // A quote cached just before 15:00 can survive for five minutes.
  return stamp.slice(11) < '15:05' ? stamp.slice(0, 10) : cnStamp(now + 86400_000).slice(0, 10)
}

function sessions(rows: Kline[], before: string) {
  const days = rows.filter(r => validDate(r.date) && r.date < before)
    .sort((a, b) => a.date.localeCompare(b.date)).slice(-61)
  if (days.some((row, i) => row.date === days[i - 1]?.date || !(row.close > 0)
    || !Number.isFinite(row.close) || (row.adjust && row.adjust !== 'qfq'))) return []
  return days
}

function meanLots(days: Kline[]) {
  if (!days.length || !days.every(r => r.volume !== undefined && Number.isFinite(r.volume) && r.volume >= 0)) return null
  return days.reduce((sum, r) => sum + r.volume!, 0) / days.length
}
const price = (v: number) => v.toFixed(2) + '元'
const lots = (v: number | null) => v === null ? '—' : (v / 10000).toFixed(2) + '万手'

// End-to-end returns hide reversals. Order extrema in time; the percentage
// here is a fraction of a price *difference*, not a return on the stock.
function pathTables(days: Kline[], tables: EvidenceTable[]) {
  const last = days.at(-1)!
  const averages: string[][] = []
  const swings: string[][] = []
  for (const n of [5, 10, 20, 60]) {
    if (days.length < n) continue
    const avg = days.slice(-n).reduce((sum, d) => sum + d.close, 0) / n
    averages.push([`MA${n}`, price(avg), signed(percent(last.close, avg))])
    if (days.length <= n || n === 10) continue
    const window = days.slice(-n - 1)
    const high = window.reduce((a, b) => a.close > b.close ? a : b)
    const low = window.reduce((a, b) => a.close < b.close ? a : b)
    if (high.close === low.close) continue
    const up = low.date < high.date
    const [first, second] = up ? [low, high] : [high, low]
    const ratio = (second.close - last.close) / (second.close - first.close)
    const point = (d: Kline) => md(d.date) + ' ' + price(d.close)
    swings.push([`${n} 日`, point(first), point(second),
      second === last ? '最新为极值' : (up ? '回吐 ' : '收复 ') + round(ratio * 100) + '%'])
  }
  if (averages.length) tables.push({ title: '前复权均线', columns: ['周期', '均价', '收盘偏离'], rows: averages })
  if (swings.length) tables.push({
    title: '区间收盘路径 · 含基准日', columns: ['区间', '较早极值', '较晚极值', '至今占价差'], rows: swings,
  })
}

export function trendMaterial(code: string, name: string, prices: Kline[], index: Kline[], now: number): Material {
  const before = completedBefore(now)
  const days = sessions(prices, before)
  if (days.length < 6) throw new AnalysisError(422, '至少需要 6 个完整交易日的有效前复权收盘价')
  const benchmark = new Map(sessions(index, before).map(r => [r.date, r.close]))
  const last = days.at(-1)!
  const change = (n: number) => percent(last.close, days.at(-1 - n)!.close)
  const periods: string[][] = []
  let dailyIndex: number | null = null
  for (const n of [1, 3, 5, 10, 20, 60]) {
    const start = days.at(-1 - n)
    if (!start) continue
    const a = benchmark.get(start.date)
    const b = benchmark.get(last.date)
    const relative = a && b ? percent(b, a) : null
    if (n === 1) dailyIndex = relative
    const own = change(n)
    periods.push([`${n} 日`, md(start.date), signed(own), relative === null ? '—' : signed(relative),
      relative === null ? '—' : round(own - relative) + '个百分点'])
  }

  const high = days.reduce((a, b) => a.close > b.close ? a : b)
  const low = days.reduce((a, b) => a.close < b.close ? a : b)
  const points = [high, low].map((d, i) => [
    i === 0 ? '最高收盘' : '最低收盘', md(d.date), price(d.close), signed(percent(last.close, d.close)),
  ])
  const tables: EvidenceTable[] = [
    { title: '区间涨跌 · 同期对照', columns: ['区间', '基准日', '个股', '沪深 300', '相差'], rows: periods },
    {
      title: '腾讯日线 · 前复权', columns: ['日期', '收盘价', '涨跌幅', '成交量'],
      rows: days.map((r, i) => [
        md(r.date), price(r.close), i ? signed(percent(r.close, days[i - 1]!.close)) : '—', lots(meanLots([r])),
      ]).reverse(),
    },
  ]

  // Adjacent windows compare activity without conflating a single session
  // with a five-day average. Do not substitute zero for missing volume.
  const volume: string[][] = []
  function compareVolume(label: string, recent: Kline[], previous: Kline[]) {
    const a = meanLots(recent)
    const b = meanLots(previous)
    if (a === null || !b) return null
    const delta = percent(a, b)
    volume.push([label, lots(a), lots(b), signed(delta)])
    return delta
  }
  const dailyVolume = compareVolume('最新 / 前 3 日', days.slice(-1), days.slice(-4, -1))
  const vol = days.length < 10 ? null : compareVolume('近 5 日 / 前 5 日', days.slice(-5), days.slice(-10, -5))
  if (volume.length) tables.push({
    title: '日均成交量对比', columns: ['区间', '近期', '此前', '变化'], rows: volume,
  })
  tables.push({ title: '所列交易日的收盘高低点', columns: ['位置', '日期', '收盘', '至今涨跌'], rows: points })
  pathTables(days, tables)
  const recent = days.slice(-6)
  const peak = recent.reduce((a, b) => a.close > b.close ? a : b)
  const trough = recent.slice(recent.indexOf(peak)).reduce((a, b) => a.close < b.close ? a : b)
  if (peak.close > last.close && last.close > trough.close) {
    const recovered = round((last.close - trough.close) * 100 / (peak.close - trough.close))
    tables.push({
      title: '近 5 日 · 收盘回撤与修复', columns: ['高点', '随后低点', '收盘价差', '收复比例'],
      rows: [[md(peak.date), md(trough.date), price(peak.close - trough.close), recovered + '%']],
    })
  }
  const overview = `最新收盘 ${last.close.toFixed(2)} 元，${movement(change(1))}`
    + (dailyIndex === null ? '。' : `，同期沪深 300 ${movement(dailyIndex)}。`)
    + (dailyVolume === null ? '' : `当日成交 ${lots(last.volume!)}，较此前 3 日均量`
      + (dailyVolume === 0 ? '持平。' : (dailyVolume > 0 ? '增加 ' : '减少 ') + Math.abs(dailyVolume).toFixed(2) + '%。'))
  return {
    facts: {
      code, name, kind: 'trend', asOf: last.date,
      metrics: [change(5), days.length >= 21 ? change(20) : null, vol],
      overview, tables, references: [],
    },
    // A transient missing benchmark must not bill another interpretation.
    revisionData: days.map(r => [r.date, r.close, r.volume]),
    tradingDays: days.map(({ date, close, volume }) => ({ date, close, ...(volume !== undefined && { volume }) })),
    comparison: { dates: days.slice(-4).map(r => r.date), prices: days.slice(-4).map(r => r.close) },
  }
}

export async function getTrend(provider: MarketProvider, code: string, now: number) {
  const [prices, index, quote] = await Promise.all([
    bounded(provider.getKlines(code, 65, 'day', 'qfq', 'tencent'), 8500),
    bounded(provider.getKlines('SH000300', 65, 'day', 'qfq', 'tencent'), 5200).catch(() => []),
    bounded(provider.getStock(code, 'tencent'), 4200).catch(() => null),
  ])
  const name = quote?.code === code && quote.name !== '---' ? quote.name.trim().slice(0, 32) : ''
  return trendMaterial(code, name, prices, index, now)
}

// Use the feed's stock tags, never names or tickers suggested by the model.
// A tag alone isn't enough: its quoted name must appear in the same article.
export async function comparePeers(material: Material, stories: { codes: string[], text: string }[], provider: MarketProvider) {
  const span = material.comparison
  if (!span) return
  const codes = [...new Set(stories.flatMap(s => s.codes).filter(c => ordinaryShare(c) && c !== material.facts.code))].slice(0, 4)
  if (!codes.length) return
  const quotes = await bounded(provider.getStocks(codes, 'tencent'), 2000).catch(() => [])
  const first = span.dates[0]!
  const last = span.dates.at(-1)!
  const format = (name: string, a: number, b: number) => [name, a.toFixed(2), b.toFixed(2), signed(percent(b, a))]
  const peers = await Promise.all(codes.map(async code => {
    try {
      const hits = quotes.filter(q => q.code === code)
      if (hits.length !== 1) return
      const name = hits[0]!.name.trim()
      if (!name || !stories.some(s => s.codes.includes(code) && s.text.includes(name))) return
      const rows = await bounded(provider.getKlines(code, 25, 'day', 'qfq', 'tencent'), 3000)
      const nextDay = new Date(Date.parse(last) + 86_400_000).toISOString().slice(0, 10)
      const days = sessions(rows, nextDay).filter(r => r.date >= first)
      if (days.length !== span.dates.length || days.some((r, i) => r.date !== span.dates[i])) return
      return format(name, days[0]!.close, days.at(-1)!.close)
    } catch { return }
  }))
  const rows = peers.filter((r): r is string[] => !!r)
  if (!rows.length) return
  const own = format(material.facts.name || material.facts.code, span.prices[0]!, span.prices.at(-1)!)
  const comparison: EvidenceTable = {
    title: '同篇报道提及的股票', columns: ['名称', md(first), md(last), '3 日涨跌'], rows: [own, ...rows],
  }
  return comparison
}
