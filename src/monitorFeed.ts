import type { Server } from 'node:http'
import { exchangeTime, minute, type Sample } from './monitorEngine.js'
import type { Monitor } from './monitor.js'
import type { MarketProvider, TrendSeries } from './types.js'

// stock-api's normalised quotes discard the exchange timestamp. Read the same
// public snapshot feed in batches, keeping fields 30 (time) and 6 (lots).
export function parseTicks(text: string, codes: readonly string[], now: number) {
  const rows: Sample[] = []
  for (const match of text.matchAll(/v_((?:sh|sz)\d{6})="([^"]+)"/g)) {
    const code = match[1]!.toUpperCase()
    const fields = match[2]!.split('~')
    const time = fields[30] ?? ''
    if (!codes.includes(code) || fields[2] !== code.slice(2) || !/^\d{14}$/.test(time)) continue
    const at = Date.parse(time.replace(/^(....)(..)(..)(..)(..)(..)$/, '$1-$2-$3T$4:$5:$6+08:00'))
    const price = Number(fields[3])
    const prev = Number(fields[4])
    const volume = Number(fields[6])
    if (!Number.isFinite(at) || at > now + 15_000 || !Number.isFinite(price) || !Number.isFinite(prev)
      || price <= 0 || prev <= 0 || !exchangeTime(at).session || !exchangeTime(at).weekday) continue
    const row: Sample = { code, name: fields[1] || code, at, price, prev }
    if (Number.isFinite(volume) && volume > 0) row.volume = volume
    rows.push(row)
  }
  return rows
}

async function fetchBatch(codes: readonly string[]) {
  const url = 'https://qt.gtimg.cn/q=' + codes.join(',').toLowerCase()
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) })
  if (!res.ok) throw new Error('行情暂不可用')
  return parseTicks(new TextDecoder('gb18030').decode(await res.arrayBuffer()), codes, Date.now())
}

// Minute closes repair gaps and warm a new track. Exclude the unfinished
// minute when a tick is available. Cross-provider volume units differ: only
// use consecutive live ticks for volume evidence.
export function minuteSamples(series: TrendSeries, until: number) {
  const rows: Sample[] = []
  for (const p of series.points) {
    const at = Date.parse(p.date + 'T' + p.time.slice(0, 5) + ':00+08:00')
    if (Number.isFinite(at) && at <= until && p.close > 0 && series.preClose > 0) {
      rows.push({ at, price: p.close, name: series.name, code: series.code, prev: series.preClose })
    }
  }
  return rows
}

function samplingHours(now: number) {
  const time = exchangeTime(now)
  return time.weekday && ((time.minutes >= 570 && time.minutes <= 693) || (time.minutes >= 780 && time.minutes <= 903))
}

export async function sampleMarket(books: Monitor[], provider: Pick<MarketProvider, 'getTrends'>, now: number,
  getTicks: (codes: string[]) => Promise<Sample[]> = fetchBatch) {
  const time = exchangeTime(now)
  const trading = samplingHours(now)
  const requests = new Map<string, number>()
  const active = new Map<Monitor, Set<string>>()
  for (const book of books) {
    try {
      const tracks = await book.reconcile()
      const codes = new Set<string>()
      for (const { code, at } of tracks) {
        if (!trading && at) continue
        codes.add(code)
        requests.set(code, Math.min(requests.get(code) ?? Infinity, at))
      }
      if (codes.size) active.set(book, codes)
    } catch { console.error('monitor: could not read account state') }
  }
  const codes = [...requests.keys()]
  if (!codes.length) return
  const samples: Sample[] = []
  const batches: string[][] = []
  for (let i = 0; i < codes.length; i += 25) batches.push(codes.slice(i, i + 25))
  for (let i = 0; i < batches.length; i += 4) {
    await Promise.all(batches.slice(i, i + 4).map(async batch => {
      try { samples.push(...await getTicks(batch)) } catch { /* minute fallback below */ }
    }))
  }
  const live = new Map(samples.map(row => [row.code, row]))
  const gaps = codes.filter(code => {
    const last = requests.get(code)!
    const tick = live.get(code)
    if (!tick || (trading && now - tick.at > 90_000)) return !last || now - last >= minute
    return tick.at - last > 90_000 && (!last || exchangeTime(tick.at).session === exchangeTime(last).session
      || tick.at - last > 95 * minute)
  })
  // Bound fan-out even on a cold start or provider outage. Rotate the start
  // of the fallback queue so a bad symbol cannot block everyone behind it.
  if (gaps.length) {
    const offset = (Math.floor(now / 10000) * 4) % gaps.length
    const subset = [...gaps.slice(offset), ...gaps.slice(0, offset)].slice(0, 4)
    await Promise.all(subset.map(async code => {
      try {
        const tick = live.get(code)
        const until = tick && now - tick.at <= 90_000 ? Math.floor(tick.at / minute) * minute - 1 : now
        const rows = minuteSamples(await provider.getTrends(code, 1), until)
        samples.push(...rows.filter(row => row.at > requests.get(code)! && exchangeTime(row.at).date === time.date))
      } catch { /* Keep the last verified price; never invent a timestamp. */ }
    }))
  }
  samples.sort((a, b) => a.at - b.at)
  await Promise.all([...active].map(async ([book, watched]) => {
    try { await book.consume(samples.filter(s => watched.has(s.code))) }
    catch { console.error('monitor: could not save account state') }
  }))
}

export function startMonitor(server: Server, books: Monitor[], provider: MarketProvider) {
  let busy = false
  let nextColdCheck = 0
  let timer: NodeJS.Timeout
  const run = async () => {
    if (busy) return
    const now = Date.now()
    if (!samplingHours(now)) {
      if (now < nextColdCheck) return
      nextColdCheck = now + minute
    }
    busy = true
    try { await sampleMarket(books, provider, now) }
    catch { console.error('monitor: sampling failed') }
    finally { busy = false }
  }
  server.on('listening', () => {
    timer = setInterval(run, 10_000)
    timer.unref()
    void run()
  })
  server.on('close', () => clearInterval(timer))
}
