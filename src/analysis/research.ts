import type { MarketProvider, TrendSeries } from '../types.js'
import { needsProceeds, proceedsAppendix, recentNotices } from './announcements.js'
import { businessTables, management, noticeExcerpt } from './disclosures.js'
import { id, profile } from './finance.js'
import type { FinanceProvider, Row } from './finance.js'
import { intraday } from './intraday.js'
import { completedBefore } from './trend.js'
import type { EvidenceTable, Material, Reference, Supplement } from './types.js'
import { bounded, cnStamp, md, ordinaryShare, percent, round, signed, validDate } from './types.js'

const numeric = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const day = (value: unknown) => typeof value === 'string' ? value.slice(0, 10) : ''
const text = (value: unknown) => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''
const valuationFields = ['SECUCODE', 'TRADE_DATE', 'BOARD_NAME', 'CLOSE_PRICE', 'PE_TTM', 'PB_MRQ', 'FREE_SHARES_A']
const segmentFields = ['SECUCODE', 'REPORT_DATE', 'NOTICE_DATE', 'MAINOP_TYPE', 'ITEM_NAME', 'BUSINESS_TYPE',
  'MAIN_BUSINESS_INCOME', 'TOTAL_BUSINESS_INCOME', 'MAIN_BUSINESS_RPOFIT', 'GROSS_RPOFIT_RATIO', 'ITEM_LEVEL', 'MBI_RATIO']

// A valuation belongs to its own trade date rather than the financial period.
// Negative earnings multiples are not comparable to positive ones.
export function valuation(rows: Row[]): EvidenceTable[] {
  const latest = rows[0]
  if (!latest) return []
  const ratios: string[][] = []
  const multiple = (n: number) => round(n) + '倍'
  for (const [key, label] of [['PE_TTM', '市盈率TTM'], ['PB_MRQ', '市净率MRQ']] as const) {
    const current = latest[key]
    if (!numeric(current) || current <= 0) continue
    const points = rows.map(r => r[key]).filter((n): n is number => numeric(n) && n > 0).sort((a, b) => a - b)
    const mid = Math.floor(points.length / 2)
    const median = (points[mid]! + points[Math.floor((points.length - 1) / 2)]!) / 2
    ratios.push([label, multiple(current), points.length >= 10 ? multiple(median) : '—', String(points.length)])
  }
  return ratios.length ? [{
    title: day(latest.TRADE_DATE) + ' 东财估值 · 近' + rows.length + '个交易日',
    columns: ['口径', '最新', '正值中位数', '有效日'], rows: ratios,
  }] : []
}

// Amounts are real trades, not adjusted price multiplied by lots. Check the
// same-day volume independently before joining the minute and daily feeds.
function amounts(series?: TrendSeries) {
  const groups = new Map<string, TrendSeries['points']>()
  for (const p of series?.points ?? []) {
    const list = groups.get(p.date) ?? []
    list.push(p)
    groups.set(p.date, list)
  }
  const result = new Map<string, { volume: number, amount: number }>()
  for (const [date, points] of groups) {
    const last = points.at(-1)
    if (last?.time !== '15:00') continue
    const totals = last.sessionTotals
    if (totals && numeric(totals.volume) && numeric(totals.amount)) {
      result.set(date, { volume: totals.volume, amount: totals.amount })
    } else if (series?.volumeMode === 'minute' && points.length >= 240
      && points.every(p => numeric(p.volume) && numeric(p.amount))) {
      result.set(date, { volume: points.reduce((s, p) => s + p.volume!, 0), amount: points.reduce((s, p) => s + p.amount!, 0) })
    }
  }
  return result
}

export function liquidity(m: Material, values: Row[], series?: TrendSeries): EvidenceTable[] {
  const floats = new Map(values.map(row => [day(row.TRADE_DATE), row.FREE_SHARES_A]))
  const money = amounts(series?.code === m.facts.code ? series : undefined)
  const history = (m.tradingDays ?? []).flatMap(({ date, volume }) => {
    if (!numeric(volume) || volume < 0) return []
    const shares = floats.get(date)
    const rate = numeric(shares) && shares > 0 ? volume * 10000 / shares : null
    const trades = money.get(date)
    const amount = trades && trades.amount > 0 && volume > 0 && Math.abs(trades.volume / volume - 1) < 0.01
      ? round(trades.amount / 1e8) + '亿元' : '—'
    return [{ date, rate, amount }]
  })
  const rows = history.slice(-5).reverse().filter(r => r.amount !== '—' || r.rate !== null)
    .map(r => [md(r.date), r.amount, r.rate === null ? '—' : round(r.rate) + '%'])
  const averages: string[][] = []
  for (const n of [5, 20, 60]) {
    const sample = history.slice(-n)
    if (sample.length !== n || sample.some(r => r.rate === null) || sample[0]?.date !== m.tradingDays?.at(-n)?.date) continue
    averages.push([n + ' 日', round(sample.reduce((s, r) => s + r.rate!, 0) / n) + '%'])
  }
  const tables: EvidenceTable[] = []
  if (rows.length) tables.push({ title: '近期交易 · 分时汇总与流通 A 股', columns: ['日期', '成交额', '换手率'], rows })
  if (averages.length) tables.push({ title: '日均换手 · 流通 A 股', columns: ['区间', '日均换手率'], rows: averages })
  return tables
}

function sector(m: Material, rows: Row[]): EvidenceTable[] {
  const points = rows.filter(r => r.SECUCODE === id(m.facts.code) && day(r.TRADE_DATE) === m.facts.asOf && text(r.BOARD_NAME))
  const board = points[0]?.BOARD_NAME
  const comparisons: string[][] = []
  for (const [i, label] of ['1 个月', '3 个月', '6 个月', '1 年'].entries()) {
    const row = points.find(p => Number(p.TIME_TYPE) === i + 1 && p.BOARD_NAME === board)
    if (!row || !numeric(row.CHANGERATE) || !numeric(row.BOARD_CHANGERATE)) continue
    comparisons.push([label, signed(row.CHANGERATE), signed(row.BOARD_CHANGERATE),
      round(round(row.CHANGERATE) - round(row.BOARD_CHANGERATE)) + '个百分点',
      numeric(row.HS300_CHANGERATE) ? signed(row.HS300_CHANGERATE) : '—'])
  }
  return comparisons.length ? [{ title: '东财行业 · ' + text(board),
    columns: ['区间', '个股', '行业', '较行业', '沪深 300'], rows: comparisons }] : []
}

async function industryPeers(m: Material, rows: Row[], market: MarketProvider) {
  const days = m.tradingDays
  if (!days || days.length < 6) return []
  const peers = rows.filter(r => r.SECUCODE === id(m.facts.code) && String(r.BOARD_TYPE_NEW) === '2'
    && numeric(r.TOTAL_CAP_RANK) && r.TOTAL_CAP_RANK > 0 && r.TOTAL_CAP_RANK <= 3
    && text(r.CORRE_SECURITY_NAME) && text(r.BOARD_NAME) && r.CORRE_SECUCODE !== id(m.facts.code))
    .sort((a, b) => Number(a.TOTAL_CAP_RANK) - Number(b.TOTAL_CAP_RANK))
  const board = peers[0]?.BOARD_NAME
  const periods = [5, 20, 60].filter(n => days.length > n)
  const compare = (name: string, prices: Map<string, number>) => {
    const last = prices.get(m.facts.asOf)
    if (!last) return
    const changes = periods.map(n => {
      const start = prices.get(days.at(-n - 1)!.date)
      return start ? signed(percent(last, start)) : '—'
    })
    if (changes.some(x => x !== '—')) return [name, ...changes]
  }
  const matched = await Promise.all(peers.filter(p => p.BOARD_NAME === board).slice(0, 2).map(async r => {
    const code = text(r.CORRE_SECUCODE).replace(/^(\d{6})\.(SH|SZ)$/, '$2$1')
    if (!ordinaryShare(code)) return
    const series = await bounded(market.getKlines(code, 65, 'day', 'qfq', 'tencent'), 3200).catch(() => [])
    const quotes = new Map(series.filter(k => (!k.adjust || k.adjust === 'qfq') && numeric(k.close) && k.close > 0)
      .map(k => [k.date, k.close]))
    return compare(text(r.CORRE_SECURITY_NAME), quotes)
  }))
  const own = compare(m.facts.name || m.facts.code, new Map(days.map(d => [d.date, d.close])))
  const others = matched.filter((r): r is string[] => !!r)
  return own && others.length ? [{ title: text(board) + ' · 同业市值前三中的对照股',
    columns: ['同日收盘', ...periods.map(n => n + ' 日')], rows: [own, ...others] }] : []
}

// Additional public material is fetched only for a new, explicitly started
// analysis. Omission or loss of an optional feed never triggers a second job.
export class ResearchProvider {
  constructor(private readonly feed: FinanceProvider, private readonly market: MarketProvider,
    private readonly clock = Date.now) {}

  private async notices(m: Material, now: number) {
    const started = Date.now()
    const { code, references } = m.facts
    const report = references.find(r => r.url.includes('/notices/detail/'))
    const filed = report ? bounded(noticeExcerpt(this.feed, code, report, true), 7600).catch(() => undefined) : undefined
    const announcements = await this.feed.notices(code, false).catch(() => [])
    const recent = recentNotices(announcements, code, now, report?.url)
    // Bound the combined text and each independent document read. An
    // unavailable appendix must not discard the plan or the recent filing.
    await Promise.all(recent.map(async (ref, i) => {
      const budget = i === 0 ? 1600 : 800
      const full = await bounded(noticeExcerpt(this.feed, code, ref, false, budget), 3200).catch(() => undefined)
      if (full) recent[i] = full
    }))
    // If the plan itself is missing its proceeds table, use at most one
    // same-batch appendix under its own title/URL, not as text of the plan.
    const missing = recent.find(r => needsProceeds(r.title, r.excerpt))
    const remaining = Math.min(1800, started + 7600 - Date.now())
    if (missing && remaining > 150) {
      const appendix = proceedsAppendix(announcements, code, now, missing)
      if (appendix && !recent.some(r => r.url === appendix.url)) {
        const more = await bounded(noticeExcerpt(this.feed, code, appendix, false, 800), remaining).catch(() => undefined)
        if (more) recent.splice(recent.indexOf(missing) + 1, 0, more)
      }
    }
    const excerpt = await filed
    return excerpt ? [excerpt, ...recent] : recent
  }

  async collect(m: Material, now = this.clock()): Promise<Supplement> {
    const { code, kind, asOf } = m.facts
    const trend = kind === 'trend'
    const cutoff = cnStamp(now)
    const today = cutoff.slice(0, 10)
    const stamp = trend ? asOf : today
    const live = trend && asOf < today && cutoff.slice(11) >= '09:30'
    const minutes = (symbol: string, days: 1 | 5) => bounded(this.market.getTrends(symbol, days), 5500).catch(() => undefined)
    const before = completedBefore(now)
    const query = (...args: Parameters<FinanceProvider['data']>) => this.feed.data(...args).catch(() => [])
    const [notices, values, lines, discussion, comparison, peers, activity, current, index, intro] = await Promise.all([
      bounded(this.notices(m, now), 8000).catch(() => []),
      query(code, 'RPT_VALUEANALYSIS_DET', valuationFields, 61, 'TRADE_DATE'),
      trend ? [] : query(code, 'RPT_F10_FN_SEGMENTSV', segmentFields, 48, 'REPORT_DATE', '(ITEM_LEVEL=2)(MAINOP_TYPE in ("1","2"))'),
      trend ? [] : query(code, 'RPT_F10_OP_BUSINESSANALYSIS', ['SECUCODE', 'REPORT_DATE', 'REPORT_NAME', 'BUSINESS_REVIEW'], 1, 'REPORT_DATE'),
      trend ? query(code, 'RPT_PCF10_MARKETPER', ['SECUCODE', 'TRADE_DATE', 'BOARD_NAME', 'TIME_TYPE', 'CHANGERATE',
        'BOARD_CHANGERATE', 'HS300_CHANGERATE'], 12, 'TRADE_DATE') : [],
      trend ? query(code, 'RPT_PCF10_INDUSTRY_MARKET', ['SECUCODE', 'BOARD_NAME', 'CORRE_SECUCODE', 'CORRE_SECURITY_NAME',
        'TOTAL_CAP_RANK', 'BOARD_TYPE_NEW'], 4, '', '(TOTAL_CAP_RANK<=3)').then(rows => industryPeers(m, rows, this.market)) : [],
      trend ? minutes(code, 5) : undefined,
      live ? minutes(code, 1) : undefined,
      live ? minutes('SH000300', 1) : undefined,
      trend ? query(code, 'RPT_F10_ORG_BASICINFO', profile, 1) : [],
    ])
    const matched = values.filter(r => r.SECUCODE === id(code) && validDate(day(r.TRADE_DATE))
      && day(r.TRADE_DATE) <= stamp && day(r.TRADE_DATE) < before)
    const prices = new Set(matched.map(row => day(row.TRADE_DATE))).size === matched.length
      ? matched.sort((a, b) => day(b.TRADE_DATE).localeCompare(day(a.TRADE_DATE))).slice(0, 60) : []
    const tables: EvidenceTable[] = []
    const currentSession = live ? intraday(m, now, current, activity, index) : undefined
    if (currentSession) tables.push(...currentSession.tables)
    const references: Reference[] = [...notices]
    if (trend) {
      tables.push(...sector(m, comparison), ...peers, ...liquidity(m, prices, activity))
      const row = intro.find(r => r.SECUCODE === id(code) && r.SECURITY_TYPE_CODE === '058001001')
      if (text(row?.MAIN_BUSINESS)) references.push({
        title: '公司主营业务', date: stamp, excerpt: text(row?.MAIN_BUSINESS).slice(0, 240),
        url: 'https://emweb.securities.eastmoney.com/pc_hsf10/pages/index.html?type=web&code=' + code + '&color=b#/gsgk',
      })
    } else {
      tables.push(...businessTables(m, lines), ...valuation(prices))
      const review = management(m, discussion)
      if (review) references.push(review)
    }
    return { tables, references, ...(currentSession && { marketAt: currentSession.marketAt }) }
  }
}
