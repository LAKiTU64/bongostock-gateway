import { AnalysisError, cnStamp, round, signed, validDate } from './types.js'
import type { EvidenceTable, Material, Reference } from './types.js'

export type Row = Record<string, unknown>
type Value = number | null

const periods = ['03-31', '06-30', '09-30', '12-31']
const periodLabels = ['一季度', '上半年', '前三季度', '全年']
const main = {
  TOTALOPERATEREVE: '营业总收入', PARENTNETPROFIT: '归母净利润',
  KCFJCXSYJLR: '扣非净利润', NETCASH_OPERATE_PK: '经营净现金流',
}
const changes: Record<string, string> = {
  TOTALOPERATEREVE: 'TOTALOPERATEREVETZ', PARENTNETPROFIT: 'PARENTNETPROFITTZ', KCFJCXSYJLR: 'KCFJCXSYJLRTZ',
}
const lines = {
  GINCOME: {
    TOTAL_OPERATE_INCOME: '营业总收入', OPERATE_COST: '营业成本', SALE_EXPENSE: '销售费用',
    MANAGE_EXPENSE: '管理费用', RESEARCH_EXPENSE: '研发费用', FINANCE_EXPENSE: '财务费用',
    CREDIT_IMPAIRMENT_INCOME: '信用减值损益', INVEST_INCOME: '投资收益',
    OPERATE_PROFIT: '营业利润', PARENT_NETPROFIT: '归母净利润', NETPROFIT: '净利润',
  },
  GCASHFLOW: {
    SALES_SERVICES: '销售收现', BUY_SERVICES: '采购付现', PAY_STAFF_CASH: '职工付现',
    PAY_ALL_TAX: '支付税费', NETCASH_OPERATE: '经营净现金流',
  },
  GBALANCE: {
    MONETARYFUNDS: '货币资金', ACCOUNTS_RECE: '应收账款', INVENTORY: '存货',
    SHORT_LOAN: '短期借款', TOTAL_ASSETS: '资产合计', TOTAL_LIABILITIES: '负债合计',
  },
}
const bankRatios = {
  NET_INTEREST_MARGIN: '净息差', NONPERLOAN: '不良贷款率', BLDKBBL: '拨备覆盖率',
  HXYJBCZL: '核心一级资本充足率', NEWCAPITALADER: '资本充足率',
}
const bankBalances = { GROSSLOANS: '贷款总额', TOTALDEPOSITS: '存款总额', NON_PERFORMING_LOAN: '不良贷款余额' }
const bankIncome = {
  INVEST_INCOME: '投资收益', MANAGE_EXPENSE: '业务及管理费', CREDIT_IMPAIRMENT_LOSS: '信用减值损失', OPERATE_PROFIT: '营业利润',
}
const bankFields = [
  'TOTAL_OPERATE_INCOME', 'PARENT_NETPROFIT', 'INTEREST_INCOME', 'INTEREST_EXPENSE',
  'FEE_COMMISSION_INCOME', 'FEE_COMMISSION_EXPENSE', ...Object.keys(bankIncome),
]
type Statement = keyof typeof lines
const statements: Statement[] = ['GINCOME', 'GCASHFLOW', 'GBALANCE']
const lineLabels = { GINCOME: '利润表', GCASHFLOW: '现金流量表', GBALANCE: '资产负债表' }
const common = ['SECUCODE', 'REPORT_DATE', 'NOTICE_DATE', 'CURRENCY']
export const profile = ['SECUCODE', 'SECURITY_NAME_ABBR', 'SECURITY_TYPE_CODE', 'MAIN_BUSINESS']
const core = [...common, 'SECURITY_NAME_ABBR', 'SECURITY_TYPE_CODE', 'ORG_TYPE', 'UPDATE_DATE',
  ...Object.keys(main), ...Object.values(changes), 'DJD_DPNP_YOY', 'XSMLL', 'ZCFZL', 'ROEJQ',
  ...Object.keys(bankRatios), ...Object.keys(bankBalances)]
export const id = (code: string) => code.slice(2) + '.' + code.slice(0, 2)
const asDate = (v: unknown) => typeof v === 'string' ? v.slice(0, 10) : ''
const text = (v: unknown) => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
const number = (row: Row | undefined, key: string): Value => {
  const v = row?.[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}
const wan = (v: Value) => v === null ? null : round(v / 10000)
const subtract = (a: Value, b: Value) => a === null || b === null ? null : a - b
const yoy = (a: Value, b: Value) => a === null || !b ? null : round((a - b) * 100 / Math.abs(b))
const matches = (a: Value, b: Value) => a === null || b === null || Math.abs(a - b) <= 0.12
const show = (v: Value) => v === null ? '—' : String(wan(v))
function amount(v: number) {
  if (Math.abs(v) >= 1e8) return round(v / 1e8) + ' 亿元'
  if (Math.abs(v) < 1e4) return round(v) + ' 元'
  return round(v / 1e4) + ' 万元'
}

function change(a: Value, b: Value, profit = false) {
  if (a === null || b === null) return '—'
  if (b === a) return '持平'
  if (a === 0) return profit ? '盈亏平衡' : '归零'
  if (profit && a < 0) return b >= 0 ? '转亏' : a > b ? '减亏' : '增亏'
  if (profit && b < 0) return '扭亏'
  if (!b) return '—'
  if (b < 0) return a > 0 ? '转正' : a > b ? '负值收窄' : '负值扩大'
  return a < 0 ? '转负' : signed(yoy(a, b)!)
}

function performance(label: string, a: number, b: Value) {
  const describe = (v: number) => v < 0 ? '亏损 ' + amount(-v) : v > 0 ? '盈利 ' + amount(v) : '盈亏平衡'
  if (b === null) return label + describe(a) + '。'
  if (a === b) return label + describe(a) + '，与上年同期持平。'
  if (a < 0 && b < 0) {
    const direction = a > b ? '收窄至' : '扩大至'
    return `${label}亏损从上年同期的 ${amount(-b)}${direction} ${amount(-a)}。`
  }
  if (a <= 0 || b <= 0) return `${label}由上年同期${describe(b)}转为${describe(a)}。`
  return `${label}净利润 ${amount(a)}，同比 ${change(a, b)}。`
}

// A standalone quarter is the difference between two cumulative figures from
// the same fiscal year. Never compare to a different period if either is absent.
function quarterValue(rows: Map<string, Row>, year: number, q: number, key: string) {
  const value = number(rows.get(year + '-' + periods[q]), key)
  return q === 0 ? value : subtract(value, number(rows.get(year + '-' + periods[q - 1]), key))
}

// Compute each ratio from unrounded same-period amounts. A negative or zero
// denominator cannot be described as a share of positive earnings.
function profitability(rows: Map<string, Row>, statements: Row[], year: number, q: number,
  ordinary: boolean, mismatches: string[]): EvidenceTable[] {
  const income = new Map<string, Row>()
  for (const [date, report] of rows) {
    const verified = verifiedStatement('GINCOME', statements, report)
    if (verified) income.set(date, verified)
  }
  const ratio = (a: Value, b: Value) => a === null || b === null || b <= 0 ? '—' : round(a / b * 100) + '%'
  const dates = [...rows.keys()].sort().reverse().slice(0, 8)
  const margins: string[][] = []
  const nonRecurring: string[][] = []
  function append(date: string, quarter: boolean) {
    const y = Number(date.slice(0, 4))
    const i = periods.indexOf(date.slice(5))
    const label = quarter ? `${y}Q${i + 1}` : y + ' ' + periodLabels[i]!
    const amount = (key: string, data = rows) => quarter ? quarterValue(data, y, i, key) : number(data.get(date), key)
    const sales = amount('TOTALOPERATEREVE')
    const parent = amount('PARENTNETPROFIT')
    const adjusted = amount('KCFJCXSYJLR')
    const gap = subtract(parent, adjusted)
    if (gap !== null && !mismatches.some(label => /归母|扣非/.test(label))) {
      nonRecurring.push([label, show(parent), show(gap), ratio(gap, parent)])
    }
    if (!ordinary || mismatches.includes('营业总收入')) return
    const gross = subtract(sales, amount('OPERATE_COST', income))
    const net = amount('NETPROFIT', income)
    if (sales && sales > 0 && (gross !== null || net !== null)) {
      margins.push([label, ratio(gross, sales), ratio(net, sales),
        mismatches.includes('扣非净利润') ? '—' : ratio(adjusted, sales)])
    }
  }
  if (q > 0) for (const y of [year, year - 1]) append(y + '-' + periods[q], false)
  for (const date of dates) append(date, true)
  const tables: EvidenceTable[] = []
  if (nonRecurring.length) tables.push({
    title: '非经常性损益 · 万元', columns: ['期间', '归母', '归母减扣非', '差额占归母'], rows: nonRecurring,
  })
  if (margins.length) tables.push({
    title: '盈利能力 · 占营收', columns: ['期间', '毛利率', '净利率', '扣非归母/营收'], rows: margins,
  })
  return tables
}

type Input = {
  reports: Row[]
  profile?: Row | undefined
  announcements?: Row[]
  statements?: Partial<Record<Statement, Row[]>>
}

function reportsByDate(rows: Row[], code: string, today: string) {
  const byDate = new Map<string, Row>()
  for (const row of rows) {
    if (row.SECUCODE !== id(code) || row.SECURITY_TYPE_CODE !== '058001001' || row.CURRENCY !== 'CNY') {
      throw new AnalysisError(422, '财报代码或币种不匹配')
    }
    const end = asDate(row.REPORT_DATE)
    const notice = asDate(row.NOTICE_DATE)
    if (!validDate(end) || !periods.includes(end.slice(5)) || !validDate(notice) || notice < end || notice > today) continue
    if (byDate.has(end)) throw new AnalysisError(422, '同一报告期存在多份数据')
    byDate.set(end, row)
  }
  return byDate
}

// Optional statements may be updated on a different schedule. A matching
// symbol/date alone is insufficient if a restatement changed the actual totals.
function verifiedStatement(type: Statement, rows: Row[], report: Row) {
  const found = rows.filter(r => r.SECUCODE === report.SECUCODE && r.CURRENCY === 'CNY'
    && asDate(r.REPORT_DATE) === asDate(report.REPORT_DATE) && asDate(r.NOTICE_DATE) === asDate(report.NOTICE_DATE))
  const r = found[0]
  if (!r || found.length !== 1) return
  const equal = (k: string, ref: string) => {
    const delta = subtract(number(r, k), number(report, ref))
    return delta !== null && Math.abs(delta) < 1
  }
  if (type === 'GINCOME' && equal('PARENT_NETPROFIT', 'PARENTNETPROFIT') && equal('TOTAL_OPERATE_INCOME', 'TOTALOPERATEREVE')) return r
  if (type === 'GCASHFLOW' && equal('NETCASH_OPERATE', 'NETCASH_OPERATE_PK')) return r
  const assets = number(r, 'TOTAL_ASSETS')
  const debts = number(r, 'TOTAL_LIABILITIES')
  const pct = number(report, 'ZCFZL')
  if (type === 'GBALANCE' && assets && debts !== null && pct !== null && matches(debts / assets * 100, pct)) return r
}

function references(code: string, asOf: string, notice: string, q: number, rows: Row[]): Reference[] {
  const match = [/第一季度|一季报/, /半年度|半年报/, /第三季度|三季度|三季报/, /年度报告|年报/][q]!
  const filing = rows.find(r => {
    const title = text(r.title)
    return asDate(r.notice_date) === notice && /^AN\d{18}$/.test(text(r.art_code))
      && title.includes(asOf.slice(0, 4)) && match.test(title) && !/摘要|预告|提示|审计|意见|决议|说明|英文|半年度.*年度报告/.test(title)
      && !(q === 3 && /半年/.test(title))
      && Array.isArray(r.codes) && r.codes.some(c => c?.stock_code === code.slice(2) && c.market_code === (code.startsWith('SH') ? '1' : '0'))
  })
  const sources = [{
    title: '东方财富 · 财务分析', date: notice, excerpt: '按披露的报告期列示，金额为人民币。',
    url: `https://emweb.securities.eastmoney.com/pc_hsf10/pages/index.html?type=web&code=${code}&color=b#/cwfx`,
  }]
  if (filing) sources.unshift({
    title: text(filing.title).slice(0, 100), date: notice, excerpt: '查看公司定期报告原文',
    url: `https://data.eastmoney.com/notices/detail/${code.slice(2)}/${filing.art_code}.html`,
  })
  return sources
}

export function financeMaterial(code: string, input: Input, now: number): Material {
  const rows = reportsByDate(input.reports, code, cnStamp(now).slice(0, 10))
  const asOf = [...rows.keys()].sort().at(-1)
  if (!asOf) throw new AnalysisError(422, '暂无已披露的定期报告')
  const current = rows.get(asOf)!
  const year = Number(asOf.slice(0, 4))
  const q = periods.indexOf(asOf.slice(5))
  const prior = rows.get((year - 1) + asOf.slice(4))
  const ordinary = current.ORG_TYPE === '通用'
  const published = asDate(current.NOTICE_DATE)
  const period = periodLabels[q]!
  const bank = current.ORG_TYPE === '银行'
  let revenueText = ''
  let profitText = ''
  const tables: EvidenceTable[] = []
  const cumulative: string[][] = []
  const quarterly: string[][] = []
  const mismatches: string[] = []
  let revenueChange: Value = null
  const parent = number(current, 'PARENTNETPROFIT')
  const adjusted = number(current, 'KCFJCXSYJLR')
  if (parent === null || number(current, 'TOTALOPERATEREVE') === null) throw new AnalysisError(422, '最新一期营收或归母净利润缺失')

  for (const [key, label] of Object.entries(main)) {
    if (!ordinary && key === 'NETCASH_OPERATE_PK') continue
    const a = number(current, key)
    if (a === null) continue
    let b = number(prior, key)
    if (changes[key] && !matches(yoy(a, b), number(current, changes[key]))) {
      mismatches.push(label)
      b = null
    }
    const profit = key === 'PARENTNETPROFIT' || key === 'KCFJCXSYJLR'
    cumulative.push([label, show(b), show(a), change(a, b, profit)])
    if (key === 'TOTALOPERATEREVE') {
      revenueChange = b && b > 0 ? yoy(a, b) : null
      revenueText = `${period}营业总收入 ${amount(a)}` + (revenueChange === null ? '。' : `，同比 ${signed(revenueChange)}。`)
    }
    if (key === 'PARENTNETPROFIT') profitText = performance('归母', a, b)
    if (!q) continue
    const curQ = quarterValue(rows, year, q, key)
    const prevQ = quarterValue(rows, year - 1, q, key)
    if (curQ === null || mismatches.includes(label)) continue
    if (key === 'PARENTNETPROFIT') {
      if (!matches(yoy(curQ, prevQ), number(current, 'DJD_DPNP_YOY'))) {
        mismatches.push('单季归母')
        continue
      }
    }
    quarterly.push([label, show(prevQ), show(curQ), change(curQ, prevQ, profit)])
  }
  if (adjusted !== null) {
    const prevGap = mismatches.some(label => label === main.PARENTNETPROFIT || label === main.KCFJCXSYJLR)
      ? null : subtract(number(prior, 'PARENTNETPROFIT'), number(prior, 'KCFJCXSYJLR'))
    cumulative.push(['归母与扣非差额', show(prevGap), show(parent - adjusted), '—'])
  }
  const columns = ['项目', '上年同期', '本期', '同比']
  tables.push({ title: `${year} 年${period} · 万元`, columns, rows: cumulative })
  if (quarterly.length) tables.push({ title: `单季推算 · 第 ${q + 1} 季度 · 万元`, columns, rows: quarterly })

  // Do not reintroduce a rejected comparison via the historical series.
  const series: string[][] = []
  for (const d of [...rows.keys()].sort().reverse().slice(0, 8)) {
    const y = Number(d.slice(0, 4))
    const i = periods.indexOf(d.slice(5))
    const values = (['TOTALOPERATEREVE', 'PARENTNETPROFIT', 'KCFJCXSYJLR'] as const).map(key => {
      if (mismatches.includes(main[key]) || (key === 'PARENTNETPROFIT' && mismatches.includes('单季归母'))) return '—'
      return show(quarterValue(rows, y, i, key))
    })
    if (values.some(v => v !== '—')) series.push([`${y}Q${i + 1}`, ...values])
  }
  if (series.length >= 2) tables.push({
    title: '单季推算 · 万元', columns: ['季度', '营收', '归母', '扣非'], rows: series,
  })

  const ratios: string[][] = []
  const fields = {
    ROEJQ: '加权净资产收益率',
    ...(ordinary ? { XSMLL: '毛利率', ZCFZL: '资产负债率' } : {}),
    ...(bank ? bankRatios : {}),
  }
  for (const [key, label] of Object.entries(fields)) {
    const a = number(current, key)
    const b = number(prior, key)
    if (a === null) continue
    ratios.push([label, b === null ? '—' : round(b) + '%', round(a) + '%',
      b === null ? '—' : round(round(a) - round(b)) + '个百分点'])
  }
  if (ratios.length) tables.push({ title: '关键比率', columns: ['项目', '上年同期', '本期', '变化'], rows: ratios })

  function table(title: string, labels: Record<string, string>, cur: Row, prev?: Row) {
    const data: string[][] = []
    for (const [key, label] of Object.entries(labels)) {
      if (['TOTAL_OPERATE_INCOME', 'PARENT_NETPROFIT', 'NETCASH_OPERATE'].includes(key)) continue
      const a = number(cur, key)
      const b = number(prev, key)
      if (a !== null) data.push([label, show(b), show(a), change(a, b)])
    }
    if (data.length) tables.push({ title: title + ' · 万元', columns, rows: data })
  }
  if (bank) {
    table('银行规模与资产质量 · 期末', bankBalances, current, prior)
    const data = input.statements?.GINCOME ?? []
    const income = (r: Row) => ({
      ...r,
      interestNet: subtract(number(r, 'INTEREST_INCOME'), number(r, 'INTEREST_EXPENSE')),
      feesNet: subtract(number(r, 'FEE_COMMISSION_INCOME'), number(r, 'FEE_COMMISSION_EXPENSE')),
    })
    const cur = verifiedStatement('GINCOME', data, current)
    const prev = prior && verifiedStatement('GINCOME', data, prior)
    if (cur) table('银行利润表 · 累计', {
      interestNet: '利息净收入', feesNet: '手续费及佣金净收入', ...bankIncome,
    }, income(cur), prev && income(prev))
  }
  if (ordinary) for (const type of statements) {
    const data = input.statements?.[type] ?? []
    const cur = verifiedStatement(type, data, current)
    const prev = prior && verifiedStatement(type, data, prior)
    if (cur) table(lineLabels[type] + (type === 'GBALANCE' ? ' · 期末' : ' · 累计'), lines[type], cur, prev)
  }
  tables.push(...profitability(rows, input.statements?.GINCOME ?? [], year, q, ordinary, mismatches))
  if (mismatches.length) tables.push({ title: '可比性提示', columns: ['未采用的同比数据', '原因'], rows: mismatches.map(m => [m, '历史口径不符']) })
  const business = input.profile?.SECUCODE === id(code) && input.profile.SECURITY_TYPE_CODE === '058001001'
    ? text(input.profile.MAIN_BUSINESS).slice(0, 320) : ''
  return {
    facts: {
      code, name: text(current.SECURITY_NAME_ABBR).slice(0, 32), asOf, kind: 'finance', published,
      metrics: [revenueChange, wan(parent), wan(adjusted)],
      overview: revenueText + profitText,
      tables, references: references(code, asOf, published, q, input.announcements ?? []),
      ...(business ? { business } : {}),
    },
    // A missing optional profile, statement or publisher URL is not a new
    // report and should not create a second charge for the same disclosure.
    revisionData: [...rows.keys()].sort().map(date => core.map(key => rows.get(date)![key])),
    filings: [...rows].map(([period, r]) => ({
      period, published: asDate(r.NOTICE_DATE), sales: number(r, 'TOTALOPERATEREVE'),
    })),
  }
}

export class FinanceProvider {
  private readonly blocked = new Map<string, number>()
  constructor(private readonly request: typeof fetch = fetch) {}

  private async json(url: string) {
    const host = new URL(url).hostname
    if ((this.blocked.get(host) ?? 0) > Date.now()) throw new Error('Cooling down')
    const response = await this.request(url, { signal: AbortSignal.timeout(4500), redirect: 'error' })
    if (response.status === 403 || response.status === 429) this.blocked.set(host, Date.now() + 5 * 60_000)
    if (!response.ok) throw new Error('Financial data unavailable')
    return await response.json() as { success?: boolean, code?: number, result?: { data?: Row[] }, data?: Row & { list?: Row[] } }
  }

  async data(code: string, reportName: string, columns: string[], count: number,
    sort = count > 1 ? 'REPORT_DATE' : '', filter = '') {
    const params = new URLSearchParams({
      reportName, columns: columns.join(','), filter: `(SECUCODE="${id(code)}")` + filter,
      ...(sort ? { sortColumns: sort, sortTypes: '-1' } : {}),
      pageNumber: '1', pageSize: String(count), source: 'HSF10', client: 'PC',
    })
    const payload = await this.json('https://datacenter.eastmoney.com/securities/api/data/v1/get?' + params)
    if (payload.success !== true || payload.code !== 0 || !Array.isArray(payload.result?.data)) throw new Error('Invalid financials')
    return payload.result.data.filter(r => r && typeof r === 'object')
  }

  async notices(code: string, reportsOnly: boolean) {
    // A single transaction can publish a large batch of supporting documents.
    const size = reportsOnly ? 20 : 50
    const data = await this.json('https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=' + size + '&page_index=1&ann_type=A&stock_list='
      + code.slice(2) + (reportsOnly ? '&f_node=1' : ''))
    return Array.isArray(data.data?.list) ? data.data.list : []
  }

  async noticeText(article: string, page: number) {
    if (!/^AN\d{18}$/.test(article)) return
    const data = await this.json(`https://np-cnotice-stock.eastmoney.com/api/content/ann?art_code=${article}&client_source=web&page_index=${page}`)
    return data.data
  }

  async load(code: string, now: number) {
    // One extra cumulative period is needed for the oldest standalone quarter.
    const reports = await this.data(code, 'RPT_F10_FINANCE_MAINFINADATA', core, 9)
    const periods = reportsByDate(reports, code, cnStamp(now).slice(0, 10))
    const latest = periods.get([...periods.keys()].sort().at(-1) ?? '')
    if (!latest) throw new AnalysisError(422, '暂无已披露的定期报告')
    const bank = latest.ORG_TYPE === '银行'
    const needed: Statement[] = latest.ORG_TYPE === '通用' ? statements : bank ? ['GINCOME'] : []
    const [profileRows, notices, details] = await Promise.all([
      this.data(code, 'RPT_F10_ORG_BASICINFO', profile, 1).catch(() => []),
      this.notices(code, true).catch(() => []),
      Promise.all(needed.map(async type => {
        const fields = bank ? bankFields : Object.keys(lines[type])
        const data = await this.data(code, 'RPT_F10_FINANCE_' + type, [...common, ...fields], 9).catch(() => [])
        return [type, data] as const
      })),
    ])
    return financeMaterial(code, {
      reports, profile: profileRows[0], announcements: notices,
      statements: Object.fromEntries(details),
    }, now)
  }
}
