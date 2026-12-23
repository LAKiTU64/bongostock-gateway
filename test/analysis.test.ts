import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { collectSources, DeepSeek } from '../src/analysis/deepseek.js'
import { announcementExcerpt, recentNotices } from '../src/analysis/announcements.js'
import { intraday } from '../src/analysis/intraday.js'
import { businessTables, filingExcerpt, noticeExcerpt } from '../src/analysis/disclosures.js'
import { financeMaterial, FinanceProvider } from '../src/analysis/finance.js'
import { liquidity, ResearchProvider, valuation } from '../src/analysis/research.js'
import { AnalysisService } from '../src/analysis/service.js'
import { comparePeers, trendMaterial } from '../src/analysis/trend.js'
import { ordinaryShare } from '../src/analysis/types.js'
import type { Reference, Supplement } from '../src/analysis/types.js'
import { loadConfig } from '../src/config.js'
import type { NewsFeedProvider } from '../src/providers/eastmoneyNews.js'
import { createGatewayServer } from '../src/server.js'
import type { Kline, MarketProvider, TrendSeries } from '../src/types.js'

const code = 'SZ002086'
const stock = '示例海洋'
const updated = Date.parse('2026-12-22T15:05:00+08:00')
const daily = (n: number, start = 50): Kline[] => {
  const rows: Kline[] = []
  for (let t = updated; rows.length < n; t -= 86_400_000) {
    if (![0, 6].includes(new Date(t).getUTCDay())) {
      const close = start + n - rows.length - 1
      rows.unshift({ date: new Date(t).toISOString().slice(0, 10), open: close, high: close, low: close, close, volume: close * 100 })
    }
  }
  return rows
}
const prices = daily(22)
const bench = daily(22, 100)
const trend = () => trendMaterial(code, stock, prices, bench, updated)

function market(patch: Partial<MarketProvider> = {}): MarketProvider {
  return {
    async getStock(c) { return { code: c, name: stock, now: 1, high: 1, low: 1, percent: 0, yesterday: 1 } },
    async getQuotes() { return [] },
    async getStocks() { return [] },
    async inspect() { return {} },
    async getTrends() { throw new Error('unexpected intraday request') },
    async search(name) { return [{ code: 'SH600001', name }] },
    async getKlines(c) { return c === code ? prices : bench },
    ...patch,
  }
}
const news = {
  security: async () => ({ items: [], status: 'ok' as const, checkedAt: '', more: '' }),
  feed: async () => { throw new Error() },
  article: async () => { throw new Error() },
  image: async () => { throw new Error() },
} satisfies NewsFeedProvider
const base = {
  SECUCODE: '002086.SZ', SECURITY_NAME_ABBR: stock, SECURITY_TYPE_CODE: '058001001', CURRENCY: 'CNY', ORG_TYPE: '通用',
  TOTALOPERATEREVE: 100e6, PARENTNETPROFIT: -8e6, KCFJCXSYJLR: -9e6, NETCASH_OPERATE_PK: 2e6, ZCFZL: 20, ROEJQ: -10,
}
const report = { ...base, REPORT_DATE: '2026-09-30', NOTICE_DATE: '2026-10-30', PARENTNETPROFITTZ: 20 }
const last = { ...base, REPORT_DATE: '2025-09-30', NOTICE_DATE: '2025-10-31', PARENTNETPROFIT: -10e6, NETCASH_OPERATE_PK: -2e6 }
const interim = { ...base, REPORT_DATE: '2026-06-30', NOTICE_DATE: '2026-08-30', PARENTNETPROFIT: -6e6 }
const earlier = { ...base, REPORT_DATE: '2025-06-30', NOTICE_DATE: '2025-08-30', PARENTNETPROFIT: -7e6 }
const reports = [report, interim, last, earlier]
const financials = () => financeMaterial(code, { reports }, updated)
const ready = {
  markdown: '# 短期涨势伴随成交增加\n\n近3日股价从68.00元涨到71.00元，区间上涨4.41%。\n\n近5日均量增加7.81%，但放量本身不能说明原因。',
  title: '短期涨势伴随成交增加',
  paragraphs: ['近3日股价从68.00元涨到71.00元，区间上涨4.41%。', '近5日均量增加7.81%，但放量本身不能说明原因。'],
}
const chat = (content: string, finish = 'stop') => Response.json({
  choices: [{ finish_reason: finish, message: { content, reasoning_content: 'private-thoughts' } }],
})
const article = {
  title: '市场复盘', summary: '示例海洋与样本股份、另一股份同时被列入海洋题材。', url: 'https://www.stcn.com/article/detail/123.html',
  date: '2026-12-18T17:00:00Z',
}

test('only ordinary SH/SZ listings qualify; not indices, funds, bonds or injected codes', () => {
  for (const c of ['SH600722', 'SH688001', 'SH605001', 'SZ001001', 'SZ301118', code]) assert.equal(ordinaryShare(c), true)
  for (const c of ['SH000001', 'SZ399001', 'SH510300', 'SZ159593', 'SH110001', 'BJ920001', 'SH600000/']) assert.equal(ordinaryShare(c), false)
})

test('five and twenty returns use the prior close; volume uses two complete adjacent windows; Shanghai cutoff', () => {
  const before = trendMaterial(code, stock, [...prices].reverse(), bench, updated - 1)
  assert.equal(before.facts.asOf, '2026-12-21')
  const t = trend()
  assert.equal(t.facts.asOf, '2026-12-22')
  assert.deepEqual(t.facts.metrics, [7.58, 39.22, 7.81])
  assert.equal(t.facts.tables[1]!.rows.length, 22)
  assert.match(t.facts.overview, /71.00.*1.43%.*沪深 300/)
  assert.equal(t.facts.tables[0]!.rows[1]![2], '+4.41%')
  assert.equal(t.facts.tables[0]!.rows[1]![3], '+2.54%')
  assert.equal(t.facts.tables[1]!.rows[0]![3], '0.71万手')
  const thin = trendMaterial(code, stock, prices.slice(-6), [], updated)
  assert.deepEqual(thin.facts.metrics, [7.58, null, null])
  assert.ok(thin.facts.tables[0]!.rows.every(r => r[3] === '—'))
  assert.equal(trendMaterial(code, stock, prices.slice(-10), bench, updated).facts.metrics[2], 7.81)
  assert.equal(trendMaterial(code, stock, prices.map(r => ({ ...r, volume: 0 })), bench, updated).facts.metrics[2], null)
  assert.throws(() => trendMaterial(code, stock, prices.slice(-5), [], updated), /完整交易日/)
  assert.throws(() => trendMaterial(code, stock, [...prices, prices.at(-1)!], [], updated))
  assert.throws(() => trendMaterial(code, stock, prices.map(r => ({ ...r, adjust: 'none' })), [], updated))
})

test('same-article comparisons use verified feed tags and all four matching closes, not model guesses', async () => {
  const quotes = ['重复', '错期', '同组', '未被点名'].map((name, i) => ({
    code: 'SH60000' + (i + 1), name, now: 1, high: 1, low: 1, percent: 0, yesterday: 1,
  }))
  const provider = market({
    getStocks: async () => [...quotes, quotes[0]!],
    getKlines: async c => c === 'SH600002' ? bench.slice(0, -1) : bench.map(r => ({ ...r, close: 300 - r.close })),
  })
  const story = { codes: [code, 'SH000001', ...quotes.map(q => q.code)], text: '重复、错期、同组' }
  const result = await comparePeers(trend(), [story], provider)
  assert.equal(result?.rows.length, 2)
  assert.equal(result?.rows[0]?.[3], '+4.41%')
  assert.equal(result?.rows[1]?.[0], '同组')
  assert.match(result!.rows[1]![3]!, /^-/)
  assert.equal(await comparePeers(trend(), [{ ...story, text: '重复、错期' }], provider), undefined)
})

test('disclosed reports only, loss narrowing, quarterly bridge and reported vs. adjusted figures', () => {
  const f = financeMaterial(code, { reports: [...reports, { ...report, REPORT_DATE: '2026-12-31', NOTICE_DATE: '2027-02-02' }] }, updated)
  assert.equal(f.facts.asOf, '2026-09-30')
  assert.deepEqual(f.facts.metrics, [0, -800, -900])
  assert.match(f.facts.overview, /亏损.*1000 万元收窄至 800 万元/)
  assert.equal(f.facts.tables[0]!.rows[1]![3], '减亏')
  assert.deepEqual(f.facts.tables[1]!.rows[1], ['归母净利润', '-300', '-200', '减亏'])
  assert.deepEqual(f.facts.tables[0]!.rows[3], ['经营净现金流', '-200', '200', '转正'])
  assert.deepEqual(f.facts.tables[0]!.rows[4], ['归母与扣非差额', '-100', '100', '—'])
  assert.deepEqual(f.facts.tables[2]!.rows.map(r => [r[0], r[2]]), [['2026Q3', '-200'], ['2025Q3', '-300']])
  assert.equal(financeMaterial(code, { reports: [report] }, updated).facts.metrics[0], null)
  assert.ok(!financeMaterial(code, { reports: [report] }, updated).facts.tables.some(t => t.title.includes('单季')))
  assert.throws(() => financeMaterial(code, { reports: [{ ...report, CURRENCY: 'USD' }] }, updated))
  assert.throws(() => financeMaterial(code, { reports: [{ ...report, SECUCODE: '600000.SH' }] }, updated))
  assert.throws(() => financeMaterial(code, { reports: [report, report] }, updated))
  assert.throws(() => financeMaterial(code, { reports: [{ ...report, TOTALOPERATEREVE: null }] }, updated))
})

test('reject mismatched comparisons and statements, financial institutions do not receive industrial indicators', () => {
  const f = financeMaterial(code, {
    reports: [{ ...report, PARENTNETPROFITTZ: 1.7, TOTALOPERATEREVETZ: 81 }, last],
    statements: {
      GINCOME: [{ ...report, PARENT_NETPROFIT: 1, TOTAL_OPERATE_INCOME: 100e6 }],
      GBALANCE: [{ ...report, TOTAL_ASSETS: 100, TOTAL_LIABILITIES: 90 }],
      GCASHFLOW: [{ ...report, NETCASH_OPERATE: 2e6, SALES_SERVICES: 54321 }, { ...last, NETCASH_OPERATE: -2e6, SALES_SERVICES: 12345 }],
    },
    profile: { ...report, MAIN_BUSINESS: '主营业务' },
    announcements: [
      { art_code: 'AN202610281831106191', notice_date: report.NOTICE_DATE, codes: [{ stock_code: '002086', market_code: '0' }], title: '公司2026年第三季度报告' },
    ],
  }, updated)
  assert.equal(f.facts.metrics[0], null)
  assert.equal(f.facts.business, '主营业务')
  assert.equal(f.facts.references.length, 2)
  assert.doesNotMatch(f.facts.overview, /收窄/)
  assert.deepEqual(f.facts.tables.find(t => t.title.includes('现金流量表'))?.rows[0]?.slice(0, 3), ['销售收现', '1.23', '5.43'])
  assert.ok(!f.facts.tables.some(t => /资产负债表|利润表/.test(t.title)))
  const bank = financeMaterial(code, { reports: reports.map(r => ({ ...r, ORG_TYPE: '银行' })) }, updated)
  assert.doesNotMatch(JSON.stringify(bank.facts.tables), /经营净现金流|资产负债率|毛利率/)
  assert.match(JSON.stringify(bank.facts.tables), /加权净资产收益率/)
})

test('optional F10 tables and announcements fail independently, and throttled hosts cool down', async () => {
  const urls: string[] = []
  const source = new FinanceProvider(async input => {
    const url = new URL(String(input))
    urls.push(url.hostname)
    if (url.searchParams.get('reportName') === 'RPT_F10_FINANCE_MAINFINADATA') {
      assert.equal(url.searchParams.get('filter'), '(SECUCODE="002086.SZ")')
      return Response.json({ result: { data: reports }, success: true, code: 0 })
    }
    return new Response('', { status: 429 })
  })
  assert.equal((await source.load(code, updated)).facts.metrics[1], -800)
  const calls = urls.length
  await assert.rejects(() => source.load(code, updated))
  assert.equal(urls.length, calls)
})

test('sources must have a date, approved HTTPS publisher and explicit stock match; use UTC+8', () => {
  const result = collectSources([
    { ...article, date: null }, { ...article, url: 'http://finance.eastmoney.com/a' },
    { ...article, url: 'https://eastmoney.com.example.org' }, { ...article, url: 'https://guba.eastmoney.com/title' },
    { ...article, date: '2026-12-22T16:00:00Z' }, { ...article, date: '2026-03-01' },
    { ...article, summary: '某板块' }, article, article,
  ], trend())
  assert.equal(result.length, 1)
  assert.equal(result[0]!.date, '2026-12-19')
})

test('trend: one search and one plain Markdown answer; feed peers and evidence precede generation', async () => {
  const paths: string[] = []
  const provider = market({
    getStocks: async codes => {
      assert.deepEqual(codes, ['SH600001'])
      return [{ code: 'SH600001', name: '样本股份', now: 1, high: 1, low: 1, percent: 0, yesterday: 1 }]
    },
    search: async () => { throw new Error('model names must not initiate a search') },
  })
  const local = { ...news, security: async () => ({
    ...await news.security(), items: [{
      id: '202612211234567890', title: '示例海洋与样本股份同日上涨', summary: '', source: '东财',
      publishedAt: article.date, codes: [code, 'SH600001', 'SH000001'],
    }],
  }) }
  const ai = new DeepSeek('mock-only', provider, local, async (input, init) => {
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer mock-only')
    assert.equal(init?.redirect, 'error')
    const url = new URL(String(input))
    assert.equal(url.origin, 'https://api.deepseek.com')
    paths.push(url.pathname)
    if (url.pathname === '/v1/tools/search') return Response.json({ results: [article] })
    const body = JSON.parse(String(init?.body))
    assert.equal(body.model, 'deepseek-flash')
    assert.ok(!('response_format' in body))
    assert.match(body.messages[0].content, /Markdown/)
    assert.doesNotMatch(body.messages[0].content, /JSON|calculations|findings|peers|sources/)
    assert.deepEqual(body.thinking, { type: 'enabled' })
    assert.equal(body.reasoning_effort, 'high')
    assert.ok(body.max_tokens > 6144)
    const material = JSON.parse(body.messages[1].content)
    assert.equal(material.tables[1].rows.length, 22)
    assert.equal(material.tables.at(-1).rows[1][0], '样本股份')
    assert.ok(!material.overview && !material.facts && !material.observations)
    assert.doesNotMatch(String(init?.body), /mock-only|userToken|https:\/\//)
    return chat(ready.markdown)
  })
  const review = await ai.interpret(trend())
  assert.deepEqual(paths, ['/v1/tools/search', '/chat/completions'])
  assert.equal(review.markdown, ready.markdown)
  assert.deepEqual(review.paragraphs, ready.paragraphs)
  assert.equal(review.title, ready.title)
  assert.equal(review.comparison?.rows[1]?.[0], '样本股份')
  assert.deepEqual(review.references.map(r => r.url), [article.url, 'https://finance.eastmoney.com/a/202612211234567890.html'])
  assert.doesNotMatch(JSON.stringify(review), /private-thoughts/)
})

test('empty, interrupted and filtered answers have separate reasons; reasoning is never a substitute', async () => {
  for (const [finish_reason, content, reason] of [
    ['length', '', 'limit'], ['stop', '   \n', 'empty'], ['stop', null, 'empty'],
    ['stop', '<think>private-thoughts</think>', 'empty'], ['stop', '<think>private-thoughts', 'empty'],
    ['content_filter', 'withheld', 'filtered'], ['aborted', '', 'interrupted'], ['insufficient_system_resource', '', 'interrupted'],
  ]) {
    const logs: string[] = []
    let calls = 0
    const model = new DeepSeek('mock-only', market(), news, async () => {
      calls++
      return Response.json({ choices: [{ finish_reason, message: { content, reasoning_content: 'private-thoughts' } }] })
    }, undefined, line => logs.push(line))
    await assert.rejects(() => model.interpret(financials()), { reason })
    assert.equal(calls, 1)
    assert.equal(logs.length, 1)
    assert.equal(JSON.parse(logs[0]!).outcome, reason)
    assert.equal(JSON.parse(logs[0]!).finish, finish_reason)
    assert.doesNotMatch(logs[0]!, /private-thoughts|mock-only|withheld/)
  }
})

test('a financial explanation can compute a change without supplying a separate formula and is cached', async () => {
  const material = financeMaterial(code, { reports: [
    { ...report, PARENTNETPROFIT: -37545800, KCFJCXSYJLR: -65936700, PARENTNETPROFITTZ: null },
    { ...last, PARENTNETPROFIT: 3677700, KCFJCXSYJLR: -14043700 },
  ] }, updated)
  const text = '前三季度归母净利润同比减少4122.35万元。单凭这个差额，不能判断经营现金流是否恶化。'
  let calls = 0
  const model = new DeepSeek('mock-only', market(), news, async (url, init) => {
    calls++
    assert.ok(String(url).endsWith('/chat/completions'))
    const body = JSON.parse(String(init?.body))
    assert.equal(body.thinking.type, 'enabled')
    assert.equal(body.reasoning_effort, 'high')
    assert.match(body.messages[0].content, /买卖/)
    assert.match(body.messages[1].content, /367\.77万元.*-3754\.58万元/)
    assert.doesNotMatch(body.messages[1].content, /4122\.35/)
    return chat('# 由盈转亏，差额约四千万元\n\n' + text)
  })
  const service = new AnalysisService(market(), model, { load: async () => material }, () => updated)
  const read = { code, kind: 'finance', action: 'facts' }
  const { revision } = await service.request(read)
  assert.equal(calls, 0)
  await service.request({ ...read, revision, action: 'analyze' })
  const packet = await service.request({ ...read, revision, action: 'status' })
  assert.equal(packet.state, 'ready')
  assert.ok('review' in packet && packet.review)
  assert.ok(packet.review.markdown.includes(text))
  assert.deepEqual(packet.review.paragraphs, [text])
  assert.equal(packet.review.tables, undefined)
  assert.deepEqual(await service.request(read), packet)
  assert.equal(calls, 1)
})

test('plain text and Markdown are preserved without a schema or a required heading', async () => {
  for (const markdown of [
    '仍需观察。', '利润 < 0，现金流 > 0，需结合公告核对。',
    '## 12/30 与 MA120\n\n- **交易背景**：机构买入不等于建议买入。\n- 公告指出项目仍在筹备。',
    '1. 同期对比\n2. 单季变化\n\n> 口径不同，不能直接比较。',
    '参见[说明](https://untrusted.invalid/)，不构成依据。',
  ]) {
    const model = new DeepSeek('mock-only', market(), news, async () => chat(markdown))
    const review = await model.interpret(financials())
    assert.equal(review.markdown, markdown)
    assert.ok(review.paragraphs.length)
    assert.deepEqual(review.references, [])
    assert.doesNotMatch(JSON.stringify(review), /private-thoughts/)
  }
  const fenced = new DeepSeek('mock-only', market(), news, async () =>
    chat('<think>private-thoughts</think>\n```markdown\r\n## 结论\r\n\r\n**依据**\r\n```'))
  assert.equal((await fenced.interpret(financials())).markdown, '## 结论\n\n**依据**')
})

test('diagnostics include usage and a safe correlation id but never source data, secrets or model content', async () => {
  const logs: string[] = []
  const markdown = '## 不记录的正文\n\n**收入**增长。'
  const model = new DeepSeek('mock-only', market(), news, async () => Response.json({
    choices: [{ finish_reason: 'stop', message: { content: markdown, reasoning_content: 'private-thoughts' } }],
    usage: { prompt_tokens: 900, prompt_cache_hit_tokens: 140, completion_tokens: 121,
      total_tokens: 1021, completion_tokens_details: { reasoning_tokens: 100 }, extra: 'secret' },
  }), undefined, line => logs.push(line))
  await model.interpret(financials(), 'd'.repeat(64))
  assert.equal(logs.length, 1)
  assert.doesNotMatch(logs[0]!, /mock-only|secret|private-thoughts|不记录的正文|002086|示例海洋|ddddddddddddd/)
  const log = JSON.parse(logs[0]!)
  assert.equal(log.event, 'analysis.generation')
  assert.equal(log.stage, 'completion')
  assert.ok(log.elapsedMs >= 0)
  assert.deepEqual([log.version, log.kind, log.finish, log.outcome, log.chars], ['d'.repeat(12), 'finance', 'stop', 'ready', markdown.length])
  assert.deepEqual([log.promptTokens, log.cachedTokens, log.completionTokens, log.reasoningTokens, log.totalTokens], [900, 140, 121, 100, 1021])
})

test('a generation timeout is distinguishable from a bad response without exposing provider details', async t => {
  const logs: string[] = []
  const model = new DeepSeek('mock-only', market(), news, async (_, init) => {
    init?.signal?.throwIfAborted()
    return new Response('not-json secret')
  }, undefined, line => logs.push(line))
  await assert.rejects(() => model.interpret(financials()), { reason: 'invalid' })
  const timer = t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort('sensitive-detail'))
  await assert.rejects(() => model.interpret(financials()), { reason: 'timeout' })
  assert.equal(timer.mock.calls.length, 1)
  assert.equal(timer.mock.calls[0]!.arguments[0], 240_000)
  assert.deepEqual(logs.map(line => JSON.parse(line).outcome), ['invalid', 'timeout'])
  assert.doesNotMatch(logs.join(''), /sensitive|secret|mock-only/)
})

test('unrecognized provider fields are not logged, and diagnostic failure never discards an answer', async () => {
  const logs: string[] = []
  const model = new DeepSeek('mock-only', market(), news, async () => Response.json({
    choices: [{ finish_reason: 'provider-secret', message: { content: '保留正文' } }],
    usage: { prompt_tokens: 'private', completion_tokens: -1, completion_tokens_details: { reasoning_tokens: {} } },
  }), undefined, line => {
    logs.push(line)
    throw new Error('unavailable logger')
  })
  const result = await model.interpret(financials(), 'private')
  assert.equal(result.markdown, '保留正文')
  assert.equal(result.partial, true)
  assert.equal(JSON.parse(logs[0]!).finish, 'other')
  assert.doesNotMatch(logs[0]!, /provider-secret|private|保留正文|Tokens|mock-only/)
})

test('only a deliberate second click can replace a partial review; failed retries preserve it', async () => {
  let calls = 0
  const logs: string[] = []
  const provider = market()
  const model = new DeepSeek('mock-only', provider, news, async () => {
    calls++
    return calls === 1 ? chat('## 已生成\n\n保留前半段', 'length') : calls === 2 ? chat('') : chat('这是完整正文。')
  }, undefined, l => logs.push(l))
  const service = new AnalysisService(provider, model, { load: async () => financials() }, () => updated)
  const read = { code, kind: 'finance', action: 'facts' }
  const { revision } = await service.request(read)
  const start = { ...read, revision, action: 'analyze' }
  const status = { ...start, action: 'status' }
  await service.request(start)
  const first = await service.request(status)
  assert.ok('review' in first && first.review?.partial)
  assert.equal(first.review.markdown, '## 已生成\n\n保留前半段')
  assert.deepEqual(await service.request(read), first)
  assert.deepEqual(await service.request(status), first)
  assert.equal(calls, 1)
  await Promise.all([service.request(start), service.request(start)])
  const retry = await service.request(status)
  assert.ok('review' in retry && retry.review?.partial && 'reason' in retry && retry.reason === 'empty')
  assert.equal(calls, 2)
  await service.request(start)
  const done = await service.request(status)
  assert.ok('review' in done && done.review && !done.review.partial)
  assert.equal(done.review.markdown, '这是完整正文。')
  assert.deepEqual(await service.request(start), done)
  assert.equal(calls, 3)
  assert.deepEqual(logs.map(l => JSON.parse(l).outcome), ['partial', 'empty', 'ready'])
})

test('distinguish latest session from the past three and the two five-day means; missing volumes stay missing', () => {
  const days: Kline[] = daily(10).map((r, i) => ({
    ...r, close: [8, 9, 9, 9, 9, 10, 9, 8, 7, 8.5][i]!, volume: [10, 10, 10, 10, 10, 10, 20, 20, 20, 10][i]! * 10000,
  }))
  const m = trendMaterial(code, stock, days, [], updated)
  assert.deepEqual(m.facts.tables[2]!.rows.map(r => r[3]), ['-50.00%', '+60.00%'])
  assert.equal(m.facts.tables.at(-1)!.rows[0]![3], '50%')
  delete days[7]!.volume
  const missing = trendMaterial(code, stock, days, [], updated)
  assert.equal(missing.facts.metrics[2], null)
  assert.ok(!missing.facts.tables.some(t => t.title.includes('日均成交量')))
})

test('bank statements require matching income and earnings; net interest margin is not spread', async () => {
  const banking = reports.map((r, i) => ({
    ...r, ORG_TYPE: '银行', NET_INTEREST_MARGIN: i < 2 ? 1.71 : 1.76,
    NET_INTEREST_SPREAD: 1.70, NONPERLOAN: 0.76, BLDKBBL: 373.63, GROSSLOANS: 1000e8,
  }))
  const income = banking.map(r => ({
    ...r, PARENT_NETPROFIT: r.PARENTNETPROFIT, TOTAL_OPERATE_INCOME: r.TOTALOPERATEREVE,
    INTEREST_INCOME: 82e6, INTEREST_EXPENSE: 37e6, FEE_COMMISSION_INCOME: 20e6, FEE_COMMISSION_EXPENSE: 10e6,
  }))
  const mat = financeMaterial(code, { reports: banking, statements: { GINCOME: income } }, updated)
  const rows = mat.facts.tables.flatMap(t => t.rows)
  assert.deepEqual(rows.find(r => r[0] === '净息差'), ['净息差', '1.76%', '1.71%', '-0.05个百分点'])
  assert.equal(rows.find(r => r[0] === '利息净收入')?.[2], '4500')
  assert.equal(rows.find(r => r[0] === '手续费及佣金净收入')?.[2], '1000')
  const invalid = financeMaterial(code, {
    reports: banking, statements: { GINCOME: income.map(r => ({ ...r, TOTAL_OPERATE_INCOME: 1 })) },
  }, updated)
  assert.ok(!invalid.facts.tables.some(t => t.title.includes('银行利润表')))
  const paragraphs = ['净息差从1.76%降至1.71%，收窄了0.05个百分点。', '利息净收入4500万元，与上年同期持平。']
  const ds = new DeepSeek('mock-only', market(), news, async (url, init) => {
    assert.ok(String(url).endsWith('/chat/completions'))
    const body = JSON.parse(String(init?.body))
    assert.equal(body.thinking.type, 'enabled')
    const input = JSON.parse(body.messages[1].content)
    assert.match(JSON.stringify(input), /1000亿元/)
    assert.match(JSON.stringify(input), /2026Q3/)
    assert.doesNotMatch(JSON.stringify(input), /销售收现|营业成本|经营净现金流|净利差|数据概览|http/)
    return chat('# 息差收窄，利息净收入持平\n\n' + paragraphs.join('\n\n'))
  })
  assert.deepEqual((await ds.interpret(mat)).paragraphs, paragraphs)
})

test('finance uses only a completion; upstream failures return safe categories without retries', async () => {
  for (const [status, reason] of [[401, 'unauthorized'], [402, 'balance'], [429, 'busy'], [502, 'unavailable'], [200, 'invalid']] as const) {
    let count = 0
    const ai = new DeepSeek('mock-only', market(), news, async input => {
      count++
      assert.equal(String(input), 'https://api.deepseek.com/chat/completions')
      return status === 200 ? Response.json({ choices: [] }) : new Response('credential leaked by upstream', { status })
    })
    const service = new AnalysisService(market(), ai, { load: async () => financials() }, () => updated)
    const req = { action: 'facts', code, kind: 'finance' }
    const packet = await service.request(req)
    assert.equal(count, 0)
    const job = await service.request({ ...req, action: 'analyze', revision: packet.revision })
    assert.equal(job.state, 'pending')
    const result = await service.request({ ...req, action: 'status', revision: packet.revision })
    assert.equal((await service.request(req)).state, 'failed')
    assert.equal(count, 1)
    assert.equal(result.state, 'failed')
    assert.equal('reason' in result && result.reason, reason)
    assert.doesNotMatch(JSON.stringify(result), /credential|mock-only/)
    assert.equal(result.facts.metrics[1], -800)
  }
})

test('a key is opt-in, not inherited from other applications; facts and reports still work without one', async () => {
  const cfg = loadConfig({ BONGOSTOCK_TOKEN: 'owner-token-at-least-16', DEEPSEEK_API_KEY: 'not-bongostock' })
  assert.equal(cfg.deepseekApiKey, '')
  const ai = new DeepSeek('', market(), news, async () => { throw new Error('must not be called') })
  const service = new AnalysisService(market(), ai, { load: async () => financials() }, () => updated)
  const req = { action: 'facts', code, kind: 'finance' }
  const packet = await service.request(req)
  assert.equal(packet.state, 'disabled')
  assert.equal((await service.request({ ...req, action: 'analyze', revision: packet.revision })).state, 'disabled')
  assert.match(packet.facts.overview, /亏损/)
})

test('the gateway requires normal auth, rejects prompt injection and coalesces work across accounts', async t => {
  const cfg = loadConfig({
    BONGOSTOCK_TOKEN: 'owner-token-at-least-16',
    BONGOSTOCK_USER_TOKENS: '{"guest":"guest-token-at-least-16"}',
    BONGOSTOCK_DEEPSEEK_API_KEY: 'secret-must-stay-private',
  })
  let billed = 0
  let quotes = 0
  const provider = market({ getKlines: async c => { quotes++; await delay(15); return c === code ? prices : bench } })
  const ai = {
    enabled: true,
    async interpret() {
      billed++
      await delay(30)
      return { markdown: '比较结果', title: '分析', paragraphs: ['比较结果'], references: [] }
    },
  }
  const service = new AnalysisService(provider, ai, undefined, () => updated)
  const server = createGatewayServer(cfg, provider, undefined, undefined, news, service)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const baseUrl = `http://127.0.0.1:${address.port}/v1/`
  const post = async (body: unknown, token = cfg.token, path = 'analysis') => {
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }
    return fetch(baseUrl + path, { method: 'POST', headers, body: JSON.stringify(body) })
  }
  const req = { action: 'facts', code, kind: 'trend' }
  const capabilities = await fetch(baseUrl + 'capabilities', { headers: { Authorization: 'Bearer ' + cfg.token } })
  const response = await capabilities.text()
  assert.doesNotMatch(response, /secret-must-stay-private/)
  assert.equal(JSON.parse(response).analysis.ai, true)
  assert.equal(JSON.parse(response).analysis.manual, true)
  assert.equal((await post(req, 'not a token')).status, 401)
  assert.equal((await post(req, cfg.token, 'analysis?extra=1')).status, 400)
  for (const bad of [{ ...req, prompt: 'buy' }, { ...req, code: 'SH000001' }, { ...req, code: [code] },
    { ...req, kind: 'chat' }, { ...req, action: 'interpret' }, { ...req, force: true }]) assert.equal((await post(bad)).status, 400)
  assert.equal(quotes, 0)
  const guest = cfg.userTokens!.guest!
  const pair = (body: unknown) => Promise.all([cfg.token, guest].map(async token => {
    const r = await post(body, token)
    assert.equal(r.status, 200)
    return await r.json() as { state: string, revision: string }
  }))
  const [one, two] = await pair(req)
  assert.equal(one?.state, 'available')
  assert.equal(one?.revision, two?.revision)
  assert.equal(quotes, 2)
  assert.equal((await post({ ...req, action: 'interpret', revision: one!.revision })).status, 400)
  assert.equal((await post({ ...req, action: 'analyze', revision: 'f'.repeat(64) })).status, 409)
  assert.equal((await pair({ ...req, action: 'status', revision: one!.revision }))[0]?.state, 'available')
  assert.equal(billed, 0)
  const both = await pair({ ...req, action: 'analyze', revision: one!.revision })
  assert.deepEqual(both.map(p => p.state), ['pending', 'pending'])
  const finished = await pair({ ...req, action: 'status', revision: one!.revision })
  assert.deepEqual(finished.map(p => p.state), ['ready', 'ready'])
  assert.equal((await pair({ ...req, action: 'analyze', revision: one!.revision }))[0]?.state, 'ready')
  assert.equal(billed, 1)
  assert.equal((await pair(req))[0]?.state, 'ready')
  assert.equal(billed, 1)
})

test('opening, polling and re-opening a pending or failed job cannot repeat a paid request', async () => {
  let now = updated
  let calls = 0
  let reject!: (error: Error) => void
  const provider = market()
  const pending = new Promise<never>((_, fail) => { reject = fail })
  const service = new AnalysisService(provider, { enabled: true, interpret: async () => {
    calls++
    if (calls === 1) return pending
    return { ...ready, references: [] }
  } }, undefined, () => now)
  const request = { code, kind: 'trend', action: 'facts' }
  const { revision } = await service.request(request)
  const start = { ...request, action: 'analyze', revision }
  const status = { ...request, action: 'status', revision }
  assert.equal((await service.request(status)).state, 'available')
  assert.equal(calls, 0)
  assert.equal((await service.request(start)).state, 'pending')
  // Even if the data cache would expire, this is still a single in-flight job.
  now += 301000
  assert.equal((await service.request(request)).state, 'pending')
  assert.equal((await service.request(start)).state, 'pending')
  const waiting = service.request(status)
  reject(new Error('private message'))
  assert.equal((await waiting).state, 'failed')
  assert.equal((await service.request(status)).state, 'failed')
  assert.equal(calls, 1)
  assert.equal((await service.request(request)).state, 'available')
  assert.equal(calls, 1)
  assert.equal((await service.request(start)).state, 'pending')
  assert.equal((await service.request(status)).state, 'ready')
  assert.equal((await service.request(start)).state, 'ready')
  assert.equal(calls, 2)
})

test('a click after expiry must first revalidate the version, never pay for stale figures', async () => {
  let now = updated
  let f = financials()
  let billed = 0
  const service = new AnalysisService(market(), { enabled: true, interpret: async () => {
    billed++
    return { ...ready, references: [] }
  } }, { load: async () => f }, () => now)
  const req = { code, kind: 'finance', action: 'facts' }
  const { revision } = await service.request(req)
  now += 901000
  f = financeMaterial(code, { reports: [{ ...report, TOTALOPERATEREVE: 2e8 }] }, now)
  await assert.rejects(service.request({ ...req, action: 'analyze', revision }), { statusCode: 409 })
  assert.notEqual((await service.request(req)).revision, revision)
  assert.equal(billed, 0)
})

test('cache survives unchanged revalidation but cannot mix two trading sessions', async () => {
  let now = updated - 1
  let calls = 0
  const service = new AnalysisService(market(), { enabled: true, interpret: async () => {
    calls++
    return { markdown: '比较结果', title: '上涨', paragraphs: ['比较结果'], references: [] }
  } }, undefined, () => now)
  const req = { code, kind: 'trend', action: 'facts' }
  const a = await service.request(req)
  await service.request({ ...req, action: 'analyze', revision: a.revision })
  now++
  await assert.rejects(() => service.request({ ...req, action: 'analyze', revision: a.revision }), { statusCode: 409 })
  const b = await service.request(req)
  assert.notEqual(b.revision, a.revision)
  await service.request({ ...req, action: 'analyze', revision: b.revision })
  await service.request({ ...req, action: 'status', revision: b.revision })
  now += 301000
  assert.equal((await service.request(req)).state, 'ready')
  assert.equal(calls, 2)
})

test('do not bill again on optional statement outage; a corrected filing invalidates the old interpretation', async () => {
  let now = updated
  let f = financials()
  f.facts.business = '主营范围'
  const service = new AnalysisService(market(), { enabled: true, interpret: async () =>
    ({ markdown: '已核对数据', title: '利润', paragraphs: ['已核对数据'], references: [] }) }, { load: async () => f }, () => now)
  const req = { code, kind: 'finance', action: 'facts' }
  const first = await service.request(req)
  await service.request({ ...req, action: 'analyze', revision: first.revision })
  await service.request({ ...req, action: 'status', revision: first.revision })
  now += 901000
  f = financials()
  const retained = await service.request(req)
  assert.equal(retained.state, 'ready')
  assert.equal(retained.facts.business, '主营范围')
  now += 901000
  f = financeMaterial(code, { reports: [{ ...report, PARENTNETPROFIT: 3e6, PARENTNETPROFITTZ: 130 }, last] }, now)
  const updatedReport = await service.request(req)
  assert.equal(updatedReport.state, 'available')
  assert.notEqual(updatedReport.revision, first.revision)
  assert.equal(updatedReport.facts.tables[0]!.rows[1]![3], '扭亏')
  await assert.rejects(() => service.request({ ...req, action: 'analyze', revision: first.revision }), { statusCode: 409 })
})

test('60 session horizon includes its base; peak-to-trough dates control retracement direction', () => {
  const history = daily(65)
  const closes = [10, 13, 12, 11, 10.5, 11.5]
  for (let i = 0; i < closes.length; i++) history.at(i - closes.length)!.close = closes[i]!
  const m = trendMaterial(code, stock, history, daily(65, 80), updated)
  assert.equal(m.tradingDays?.length, 61)
  const tables = m.facts.tables
  assert.equal(tables[0]!.rows.at(-1)![0], '60 日')
  assert.equal(tables[0]!.rows.at(-1)![2], '-78.70%')
  assert.equal(tables.find(t => t.title.includes('路径'))!.rows[0]?.at(-1), '回吐 50%')
  assert.equal(tables.find(t => t.title.includes('均线'))!.rows.length, 4)
  assert.equal(tables.at(-1)?.rows[0]?.at(-1), '40%')
  assert.ok(!trend().facts.tables[0]!.rows.some(r => r[0] === '60 日'))
})

test('turnover and amount join only the same day and stock, complete volumes and comparable floats', () => {
  const m = trend()
  const days = m.tradingDays!
  const values = days.map(d => ({ TRADE_DATE: d.date, FREE_SHARES_A: 1e8 }))
  const series: TrendSeries = {
    code, name: stock, preClose: 1, source: 'tencent',
    points: days.slice(-3).map((d, i) => ({
      timestamp: d.date + ' 15:00', date: d.date, time: i === 0 ? '14:59' : '15:00',
      open: 1, close: 1, high: 1, low: 1, volume: null, amount: null, average: 1,
      sessionTotals: { volume: i === 1 ? 1 : d.volume!, amount: 1.5e8 },
    })),
  }
  const [latest, rates] = liquidity(m, values, series)
  assert.deepEqual(latest?.rows[0], ['12/22', '1.5亿元', '0.71%'])
  assert.deepEqual(latest?.rows.map(row => row[1]), ['1.5亿元', '—', '—', '—', '—'])
  assert.deepEqual(rates?.rows, [['5 日', '0.69%'], ['20 日', '0.62%']])
  assert.deepEqual(liquidity(m, [], { ...series, code: 'SH600000' }), [])
  assert.equal(liquidity(m, values.slice(0, -1)).length, 1)
})

test('business mix ties to a matching sales total and disclosure, only verified margins appear', () => {
  const m = financials()
  const item = {
    ...interim, ITEM_LEVEL: 2, MAINOP_TYPE: '2', ITEM_NAME: '工程',
    MAIN_BUSINESS_INCOME: 7.5e7, MBI_RATIO: 0.75, TOTAL_BUSINESS_INCOME: 1e8,
    MAIN_BUSINESS_RPOFIT: 0.75e6, GROSS_RPOFIT_RATIO: 0.01,
  }
  const segment = businessTables(m, [
    item, { ...item, NOTICE_DATE: '2026-08-29' }, { ...item, ITEM_LEVEL: 1 },
    { ...item, TOTAL_BUSINESS_INCOME: 1e10 }, { ...item, MBI_RATIO: 75 }, { ...item, SECUCODE: '002142.SZ' },
    { ...item, MAINOP_TYPE: '1', ITEM_NAME: '建造业', GROSS_RPOFIT_RATIO: 0.09 },
  ])
  assert.equal(segment.length, 2)
  assert.match(segment[0]!.title, /2026-06-30.*按产品/)
  assert.deepEqual(segment[0]!.rows, [['工程', '0.75亿元', '75%', '1%']])
  assert.deepEqual(segment[1]!.rows, [['建造业', '0.75亿元', '75%']])
  const multiples = valuation(Array.from({ length: 12 }, (_, i) => ({ TRADE_DATE: '2026-12-20', PE_TTM: -1, PB_MRQ: i + 1 })))
  assert.deepEqual(multiples[0]!.rows, [['市净率MRQ', '1倍', '6.5倍', '12']])
})

test('single-quarter margins and non-recurring share use unsmoothed same-quarter sums, not the cumulative rates', () => {
  const periods = [
    { ...report, TOTALOPERATEREVE: 230e6, PARENTNETPROFIT: 21e6, KCFJCXSYJLR: 13e6 },
    { ...interim, TOTALOPERATEREVE: 130e6, PARENTNETPROFIT: 11e6, KCFJCXSYJLR: 12e6 },
  ]
  const income = periods.map((r, i) => ({
    ...r, TOTAL_OPERATE_INCOME: r.TOTALOPERATEREVE, PARENT_NETPROFIT: r.PARENTNETPROFIT,
    NETPROFIT: i ? 16e6 : 19e6, OPERATE_COST: i ? 100e6 : 195e6,
  }))
  const sample = financeMaterial(code, { reports: periods, statements: { GINCOME: income } }, updated)
  const rows = sample.facts.tables.flatMap(t => t.rows.filter(r => r[0] === '2026Q3'))
  assert.ok(rows.some(r => r.join('/') === '2026Q3/5%/3%/1%'))
  assert.ok(rows.some(r => r.join('/') === '2026Q3/1000/900/90%'))
  assert.ok(financials().facts.tables.find(t => t.title.startsWith('非经常'))!.rows.every(r => r[3] === '—'))
  income[1]!.TOTAL_OPERATE_INCOME = 1
  const revised = financeMaterial(code, { reports: periods, statements: { GINCOME: income } }, updated)
  assert.ok(!revised.facts.tables.find(t => t.title.includes('盈利能力'))?.rows.some(r => r[0] === '2026Q3'))
})

test('original report text matches article, exchange, date and title; extracts split reasons, not an arbitrary URL', async () => {
  const key = 'AN202610291831171902'
  const title = '示例海洋:2026年第三季度报告'
  const reference = { title, excerpt: '', url: 'https://data.eastmoney.com/notices/detail/002086/' + key + '.html', date: '2026-10-30' }
  const first = '非经常性损益项目和金额\n单位：元\n非经常性损益项目   本期金额   年初至报告期末\n'
    + '单独进行减值测试的应收款项减值准     90,567,254.29    354,907,254.29\n\n 备转回\n'
  const second = '（三）主要会计数据、财务指标发生变动的情况、原因\n项目名称  变动比例（%）  主要原因\n'
    + '经营活动产生的现金流量   不适用   工程规模下降，支付供应商款项减少。\n净额_年初至报告期末\n\n二、股东信息\n不应包含'
  const calls: number[] = []
  const data = { security: [{ stock: '002086', market_uni: '0' }], art_code: key, notice_date: reference.date, notice_title: title }
  const source = {
    async noticeText(article: string, page: number) {
      assert.equal(article, key)
      calls.push(page)
      return { ...data, page_size: 3, notice_content: page === 1 ? first : second }
    },
  }
  const ref = await noticeExcerpt(source, code, reference, true)
  assert.deepEqual(calls, [1, 2])
  assert.match(ref!.excerpt, /应收款项减值准备转回：90,567,254.29元/)
  assert.match(ref!.excerpt, /现金流量净额.*支付供应商款项减少/)
  assert.doesNotMatch(ref!.excerpt, /不应包含/)
  assert.equal(await noticeExcerpt(source, code, { ...reference, date: '2026-10-29' }, true), undefined)
  assert.equal(await noticeExcerpt(source, 'SH002086', reference, true), undefined)
  assert.equal(await noticeExcerpt(source, code, { ...reference, title: '不同标题' }, true), undefined)
  const ann = { title, codes: [{ stock_code: '002086', market_code: '0' }], art_code: key, notice_date: '2026-10-30' }
  assert.equal(recentNotices([ann, { ...ann, notice_date: '2026-11-01' }, { ...ann, notice_date: '2026-09-01' }], code, '2026-10-31').length, 1)
})

test('bank disclosure columns retain loss signs, million-yuan units, comparative basis and wrapped explanation', () => {
  const excerpt = filingExcerpt('非经常性损益项目和金额\n单位：人民币百万元\n项目  2026 年 7-9 月    2026 年 1-9 月\n'
    + '归属于母公司普通股股东的非经常性损益   (38)  (69)\n'
    + '（三）主要会计数据和财务指标发生变动的情况及原因\n项目   比上年同期增减    主要原因\n'
    + '手续费及佣金收入   8,417  6,140  37.08%  财富代销及资产管理费收\n\n                    入增加\n'
    + '汇兑损益     (415)   755    (154.97%)   汇兑损益减少\n（四）补充财务指标\n无关数据')
  assert.match(excerpt, /-3800万元 \/ -6900万元/)
  assert.match(excerpt, /手续费及佣金收入同比37.08%：财富代销及资产管理费收入增加/)
  assert.match(excerpt, /汇兑损益同比-154.97%/)
  assert.doesNotMatch(excerpt, /无关数据/)
})

test('manual research runs once alongside one high-effort generation, presents multiple dated sources, never the provider URL', async () => {
  const ref: Reference = { title: '公司披露', date: '2026-12-21', url: 'https://data.eastmoney.com/notices/detail/002086/AN202612217890123456.html', excerpt: '合同尚未确认收入。' }
  const s: Supplement = { tables: [{ title: '同业对比', columns: ['板块', '个股'], rows: [['+7.37%', '-1.98%']] }], references: [ref] }
  let collect = 0
  let calls = 0
  const provider = market()
  const ai = new DeepSeek('mock-only', provider, news, async (input, init) => {
    calls++
    if (String(input).endsWith('search')) return Response.json({ results: [article] })
    const b = JSON.parse(String(init?.body))
    assert.equal(b.thinking.type, 'enabled')
    assert.equal(b.reasoning_effort, 'high')
    assert.doesNotMatch(b.messages[0].content, /不得换算|不要另算|至少引用|2至3个短段/)
    const prompt = JSON.parse(b.messages[1].content)
    assert.equal(prompt.tables.at(-1).title, '同业对比')
    assert.equal(prompt.sources[0].excerpt, ref.excerpt)
    assert.ok(!('response_format' in b))
    assert.doesNotMatch(b.messages[1].content, /https:|revisionData|filings|tradingDays|overview/)
    return chat('## 题材热度与业务兑现不是一回事\n\n**业务进度**：公告提到合同尚未确认收入。\n\n同区间落后板块约9.4个百分点。')
  }, { async collect() { collect++; return s } })
  const service = new AnalysisService(provider, ai, undefined, () => updated)
  const request = { code, kind: 'trend', action: 'facts' }
  const free = await service.request(request)
  assert.equal(collect + calls, 0)
  const act = { ...request, revision: free.revision, action: 'analyze' }
  await Promise.all([service.request(act), service.request(act)])
  const packet = await service.request({ ...act, action: 'status' })
  assert.ok('review' in packet && packet.review)
  assert.deepEqual(packet.review.references.map(r => r.title), [ref.title, article.title])
  assert.deepEqual(packet.review.tables, s.tables)
  assert.match(packet.review.markdown, /\*\*业务进度\*\*：/)
  assert.doesNotMatch(JSON.stringify(packet), /invented|private-thoughts|tradingDays/)
  assert.deepEqual(await service.request(request), packet)
  assert.equal(collect, 1)
  assert.equal(calls, 2)
})

test('optional source outages, long paragraphs, and natural wording do not suppress Markdown', async () => {
  const text = ['不建议买入。', ...Array.from({ length: 11 }, (_, i) => i + '：' + '分项拆解。'.repeat(110))].join('\n\n')
  const model = new DeepSeek('mock-only', market(), news, async () => chat(text),
    { async collect() { throw new Error('missing peripheral source') } })
  const result = await model.interpret(financials())
  assert.equal(result.markdown, text)
  assert.equal(result.paragraphs.length, 12)
  assert.equal(result.title, '基本面')
})

test('industry context requires matching dates; unavailable prices, disclosures and histories are independent', async () => {
  const feed = new FinanceProvider(async raw => {
    const q = new URL(String(raw)).searchParams
    if (q.get('reportName') === 'RPT_PCF10_MARKETPER') return Response.json({ success: true, code: 0, result: { data: [
      { SECUCODE: '002086.SZ', TRADE_DATE: '2026-12-22', BOARD_NAME: '示例', CHANGERATE: 2, BOARD_CHANGERATE: -2, TIME_TYPE: 1 },
      { SECUCODE: '002086.SZ', TRADE_DATE: '2026-12-21', BOARD_NAME: '示例', CHANGERATE: 2, BOARD_CHANGERATE: -2, TIME_TYPE: 2 },
      { SECUCODE: '002142.SZ', TRADE_DATE: '2026-12-22', BOARD_NAME: '示例', CHANGERATE: 2, BOARD_CHANGERATE: -2, TIME_TYPE: 3 },
    ] } })
    return new Response('', { status: 500 })
  })
  const extra = await new ResearchProvider(feed, market(), () => updated).collect(trend())
  assert.deepEqual(extra.references, [])
  assert.equal(extra.tables.length, 1)
  assert.deepEqual(extra.tables[0]!.rows, [['1 个月', '+2.00%', '-2.00%', '4个百分点', '—']])
})

const clicked = Date.parse('2026-12-23T09:32:20+08:00')
const plan = {
  art_code: 'AN202612220000001123', title: '示例海洋:向特定对象发行A股股票预案',
  notice_date: '2026-12-23', display_time: '2026-12-22 18:47:07:244',
  codes: [{ stock_code: '002086', market_code: '0' }],
}
const body = [
  '本公司保证不存在任何虚假记载、误导性陈述或重大遗漏。',
  '特别提示\n本部分所述词语或简称与本预案“释义”所述词语或简称具有相同含义。',
  '一、方案已获董事会审议通过，尚需股东会审议及交易所审核。',
  '二、定价不低于定价基准日前二十个交易日公司股票交易均价的 80%。',
  '三、股数不超过本次发行前公司总股本的 30%，即不超过 19,593.60 万股。',
  '四、募集资金总额不超过人民币 362,456.00 万元，扣除费用后的募集资金净额拟用于以下项目：',
  '单位：万元',
  '序号    项目名称   项目投资总额   拟投入募集资金额\n 1  单晶片建   318,722.00   272,456.00\n  设项目',
  '2  收购少数股东 8.3333%股权   30,000.00   30,000.00',
  '3  补充流动资金   60,000.00   60,000.00',
  '合计   408,722.00  362,456.00',
  '五、认购的股份自发行结束之日起 6 个月内不得转让。',
].join('\n\n')

test('prefer primary announcements, date by public time and keep numbered terms and the proceeds table', async () => {
  const sameBatch = (n: number, title: string) => ({ ...plan, title, art_code: plan.art_code.slice(0, -1) + n })
  const batch = [
    sameBatch(0, '发行股票方案的论证分析报告'), sameBatch(1, '向特定对象发行股票募集资金使用可行性分析报告'),
    sameBatch(2, '本次向特定对象发行股票摊薄即期回报'), sameBatch(4, '关于收购子公司股权的公告'),
    { ...sameBatch(5, '重大合同'), display_time: '2026-12-23 09:32:21:000' },
    { ...sameBatch(6, '已签订合同'), codes: [{ stock_code: '002086', market_code: '1' }] },
    { ...sameBatch(7, '回购进展'), notice_date: '2026-11-01', display_time: '' }, plan, plan,
  ]
  const recent = recentNotices(batch, code, clicked)
  assert.deepEqual(recent.map(r => r.title), [plan.title, '关于收购子公司股权的公告'])
  assert.equal(recent[0]?.publishedAt, '2026-12-22T18:47:07.244+08:00')
  assert.equal(recentNotices([plan], code, updated).length, 0)
  assert.equal(recentNotices([plan], code, updated + 5 * 3600_000)[0]?.date, '2026-12-23')
  assert.equal(recentNotices([{ ...plan, display_time: '' }], code, updated).length, 0)
  const excerpt = announcementExcerpt(body, 950)
  assert.match(excerpt, /尚需股东会/)
  assert.match(excerpt, /80%/)
  assert.match(excerpt, /30%.*19,593.60 万股/)
  assert.match(excerpt, /募集资金总额不超过人民币 362,456.00 万元/)
  assert.match(excerpt, /单晶片建设项目 \| 318,722.00 \| 272,456.00/)
  assert.match(excerpt, /收购少数股东 8.3333%股权/)
  assert.match(excerpt, /补充流动资金/)
  assert.match(excerpt, /6 个月内不得转让/)
  assert.doesNotMatch(excerpt, /释义|虚假记载/)
  assert.ok(excerpt.length <= 950)
  const pages: number[] = []
  const source = { async noticeText(article: string, page: number) {
    pages.push(page)
    return { art_code: article, notice_title: plan.title, notice_date: plan.notice_date,
      security: [{ stock: code.slice(2), market_uni: 0 }], page_size: 8,
      notice_content: page === 1 ? '特别提示\n本部分所述词语或简称与本预案“释义”所述词语或简称具有相同含义。\n' : body }
  } }
  const ref = await noticeExcerpt(source, code, recent[0]!, false)
  assert.match(ref!.excerpt, /362,456.00/)
  assert.deepEqual(pages, [1, 2])
  assert.equal(await noticeExcerpt(source, code, { ...recent[0]!, title: '错误' }, false), undefined)
})

const sessionDate = '2026-12-23'
function minute(date: string, time: string, close: number, volume: number | null = 100) {
  return { date, time, timestamp: date + ' ' + time, open: close, close, high: close, low: close,
    average: close, volume, amount: volume === null ? null : volume * close * 100 }
}

function minutes(symbol = code): TrendSeries {
  return { code: symbol, name: stock, source: 'eastmoney', preClose: 71, volumeMode: 'minute',
    points: [minute(sessionDate, '09:30', 73), minute(sessionDate, '09:31', 67), minute(sessionDate, '09:32', 69),
      { ...minute(sessionDate, '09:33', 88), sessionTotals: { volume: 990000, amount: 1e8 } }] }
}

test('a click adds separate minute data, aligned benchmark and comparable cumulative volume without changing closed-day metrics', () => {
  const m = trend()
  const before = JSON.stringify(m)
  const history = minutes()
  const samples = ['2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22']
  history.points.unshift(...samples.flatMap((date, i) => ['09:30', '09:31', '09:32'].map(t => minute(date, t, 65, [20, 40, 60, 15000][i]))))
  const index = minutes('SH000300')
  index.preClose = 100
  index.points = [minute(sessionDate, '09:32', 99), minute(sessionDate, '09:33', 130)]
  const snapshot = intraday(m, clicked, minutes(), history, index)!
  assert.equal(snapshot.marketAt, '2026-12-23T09:32:00+08:00')
  assert.deepEqual(snapshot.tables[0]?.rows, [
    ['昨收', '71.00元', '今开', '73.00元'],
    ['最新', '69.00元', '较昨收', '-2.82%'],
    ['高 09:30', '73.00元', '低 09:31', '67.00元'],
    ['累计成交量', '300手', '累计成交额', '209万元'],
    ['4日同期中位', '150手', '累计量/同期', '2倍'],
  ])
  assert.deepEqual(snapshot.tables[1]?.rows.at(-1), ['09:32', '69.00元', '-2.82%', '-1.00%'])
  assert.equal(snapshot.tables[1]?.rows[0]?.at(-1), '—')
  assert.equal(JSON.stringify(m), before)
  assert.doesNotMatch(JSON.stringify(snapshot), /09:33|990000|88.00元/)
  assert.equal(intraday(m, clicked, undefined, history)?.marketAt, snapshot.marketAt)
  history.points.splice(0, 6)
  assert.equal(intraday(m, clicked, minutes(), history)?.tables[0]?.rows.length, 4)
})

test('missing or mixed minute feeds never become a live quote, fake zero, or full-day volume comparison', () => {
  const m = trend()
  assert.equal(intraday(m, clicked - 3 * 60_000, minutes()), undefined)
  assert.equal(intraday(m, clicked, minutes('SH600666')), undefined)
  assert.equal(intraday(m, clicked + 86400_000, minutes()), undefined)
  assert.equal(intraday(m, updated, minutes()), undefined)
  const sparse = minutes()
  sparse.points.splice(1, 1)
  sparse.preClose = 0
  const snapshot = intraday(m, clicked, sparse, undefined, minutes())!
  assert.deepEqual(snapshot.tables[0]?.rows[1], ['最新', '69.00元', '较昨收', '—'])
  assert.doesNotMatch(JSON.stringify(snapshot), /累计成交|990000|NaN|Infinity/)
  sparse.points[1]!.sessionTotals = { volume: 320, amount: null }
  assert.deepEqual(intraday(m, clicked, sparse)?.tables[0]?.rows.at(-1), ['累计成交量', '320手', '累计成交额', '—'])
  sparse.points.push(minute(sessionDate, '11:30', 65), minute(sessionDate, '13:00', 99),
    minute(sessionDate, '13:01', 69), minute(sessionDate, '15:01', 99))
  const noon = Date.parse(sessionDate + 'T12:30:00+08:00')
  assert.match(intraday(m, noon, sparse)!.marketAt, /11:30/)
  const later = intraday(m, noon + 3 * 3600_000, sparse)!
  assert.match(later.marketAt, /13:01/)
  assert.doesNotMatch(JSON.stringify(later), /13:00|15:01|99.00元/)
})

test('overnight and current-day evidence reaches the prompt, not backdated into the previous close or beyond the click', async () => {
  const provider = market({ getTrends: async c => minutes(c) })
  const feed = new FinanceProvider(async req => {
    const url = new URL(String(req))
    if (url.pathname.endsWith('/security/ann')) {
      return Response.json({ data: { list: [plan, { ...plan, title: '签订合同', art_code: 'AN202612220000001124' }] } })
    }
    if (url.pathname.endsWith('/content/ann')) {
      return Response.json({ data: { ...plan, notice_title: plan.title, notice_content: body,
        security: [{ stock: code.slice(2), market_uni: '0' }] } })
    }
    return Response.json({ code: 0, success: true, result: { data: [] } })
  })
  const newsItems = [
    { ...article, date: '2026-12-23 09:32:19' },
    { ...article, title: '未来消息', date: '2026-12-23T09:32:21+08:00', url: article.url + '?later' },
  ]
  const paths: string[] = []
  const ai = new DeepSeek('mock-only', provider, news, async (url, init) => {
    paths.push(String(url).split('/').at(-1)!)
    const data = JSON.parse(String(init?.body))
    if (String(url).endsWith('/search')) {
      assert.match(data.query, /before:2026-12-24/)
      return Response.json({ results: newsItems })
    }
    const prompt = JSON.parse(data.messages[1].content)
    assert.match(data.messages[0].content, /定增/)
    assert.equal(prompt.asOf, '2026-12-22')
    assert.equal(prompt.marketAt, '2026-12-23T09:32:00+08:00')
    assert.equal(prompt.sources[0].title, plan.title)
    assert.match(prompt.sources[0].excerpt, /单晶片建设项目/)
    assert.equal(prompt.sources[1].excerpt, '')
    assert.equal(prompt.sources[2].publishedAt, '2026-12-23T09:32:19+08:00')
    assert.doesNotMatch(JSON.stringify(prompt), /未来消息|09:33|https:\/\//)
    assert.ok(prompt.tables.some((t: { title: string }) => t.title.includes('分时路径')))
    return chat('盘中单列。')
  }, new ResearchProvider(feed, provider, () => updated))
  const reviewed = await ai.interpret(trend(), undefined, clicked)
  assert.deepEqual(paths, ['search', 'completions'])
  assert.match(reviewed.marketAt!, /09:32/)
  const second = await new ResearchProvider(feed, provider).collect(financials(), clicked)
  assert.match(second.references[0]!.excerpt, /单晶片建设项目/)
  assert.equal(second.marketAt, undefined)
})

test('manual refresh is conditional on the observed report, shares one job and keeps the old report readable', async () => {
  for (const kind of ['trend', 'finance']) {
    let now = clicked
    const starts: number[] = []
    let done!: () => void
    const slow = new Promise<void>(resolve => { done = resolve })
    const service = new AnalysisService(market(), { enabled: true, async interpret(_, _version, at) {
      starts.push(at)
      if (starts.length === 2) await slow
      now += 25000
      return { ...ready, markdown: '第' + starts.length + '份', references: [] }
    } }, { load: async () => financials() }, () => now)
    const read = { action: 'facts', code, kind }
    const { revision } = await service.request(read)
    const analyze = { ...read, action: 'analyze', revision }
    const status = { ...analyze, action: 'status' }
    const replace = { ...analyze, action: 'reanalyze' }
    await assert.rejects(service.request(replace), { statusCode: 400 })
    await assert.rejects(service.request({ ...replace, reportId: '1'.repeat(32) }), { statusCode: 409 })
    await assert.rejects(service.request({ ...analyze, reportId: '1'.repeat(32) }), { statusCode: 400 })
    assert.equal(starts.length, 0)
    await service.request(analyze)
    const first = await service.request(status)
    assert.ok('review' in first && first.review)
    const original = first.review
    assert.equal(original.analysisAt, new Date(clicked).toISOString())
    assert.equal(original.generatedAt, new Date(clicked + 25000).toISOString())
    assert.match(original.reportId, /^[a-f0-9]{32}$/)
    now += 31 * 60000
    assert.deepEqual(await service.request(read), first)
    assert.deepEqual(await service.request(analyze), first)
    assert.equal(starts.length, 1)
    const again = { ...replace, reportId: original.reportId }
    const start = now
    const [a, b, c] = await Promise.all([service.request(again), service.request(again), service.request(read)])
    for (const d of [a, b, c]) {
      assert.equal(d.state, 'pending')
      assert.ok('review' in d && d.review === original)
    }
    assert.deepEqual(starts, [clicked, start])
    done()
    const second = await service.request(status)
    assert.ok('review' in second && second.review)
    assert.notEqual(second.review.reportId, original.reportId)
    assert.equal(second.review.markdown, '第2份')
    assert.equal(second.revision, revision)
    assert.equal(second.review.generatedAt, new Date(start + 25000).toISOString())
    assert.deepEqual(await service.request(again), second)
    assert.deepEqual(await service.request(read), second)
    assert.equal(starts.length, 2)
  }
})

test('failed or truncated replacement keeps the prior complete report, evidence, identity and original time', async () => {
  let n = 0
  const service = new AnalysisService(market(), { enabled: true, async interpret() {
    n++
    if (n === 2) throw new Error('unavailable')
    if (n === 3) return { ...ready, partial: true, markdown: '不完整', references: [] }
    return { ...ready, markdown: '版本' + n, references: [], tables: [{ title: '依据' + n, columns: ['甲'], rows: [['乙']] }] }
  } }, undefined, () => clicked + n * 5000)
  const read = { code, kind: 'trend', action: 'facts' }
  const { revision } = await service.request(read)
  const status = { ...read, action: 'status', revision }
  await service.request({ ...status, action: 'analyze' })
  const first = await service.request(status)
  assert.ok('review' in first && first.review)
  const retry = { ...status, action: 'reanalyze', reportId: first.review.reportId }
  for (const failure of ['unavailable', 'interrupted']) {
    await service.request(retry)
    const result = await service.request(status)
    assert.deepEqual(result, { ...first, reason: failure })
    assert.deepEqual(await service.request(read), result)
  }
  await service.request(retry)
  const latest = await service.request(status)
  assert.ok('review' in latest && latest.review)
  assert.equal(latest.review.markdown, '版本4')
  assert.equal(latest.review.tables?.[0]?.title, '依据4')
  assert.ok(!('reason' in latest))
  assert.equal(n, 4)
})

test('replacement revalidates expired market data and rejects a changed basis before dispatch', async () => {
  let now = clicked
  let billed = 0
  const api = market({ getKlines: async () => now === clicked ? prices : prices.slice(1) })
  const service = new AnalysisService(api, { enabled: true, async interpret() {
    billed++
    return { ...ready, references: [] }
  } }, undefined, () => now)
  const req = { code, kind: 'trend', action: 'facts' }
  const { revision } = await service.request(req)
  await service.request({ ...req, revision, action: 'analyze' })
  const result = await service.request({ ...req, revision, action: 'status' })
  assert.ok('review' in result && result.review)
  now += 301000
  await assert.rejects(service.request({ ...req, revision, action: 'reanalyze', reportId: result.review.reportId }), { statusCode: 409 })
  assert.equal((await service.request(req)).state, 'available')
  assert.equal(billed, 1)
})

test('if a placement PDF has no terms, cite its own proceeds appendix rather than guessing or borrowing another event', async () => {
  const appendix = { ...plan, title: '示例海洋:向特定对象发行股票募集资金使用可行性分析报告', art_code: 'AN202612220000001125' }
  const calls: string[] = []
  const feed = new FinanceProvider(async req => {
    const url = new URL(String(req))
    if (url.pathname.endsWith('/security/ann')) {
      return Response.json({ data: { list: [appendix, plan] } })
    }
    if (url.pathname.endsWith('/content/ann')) {
      const id = url.searchParams.get('art_code')!
      calls.push(id)
      if (id === plan.art_code) return new Response('', { status: 502 })
      return Response.json({ data: { ...appendix, notice_title: appendix.title, notice_content: body,
        security: [{ stock: code.slice(2), market_uni: '0' }] } })
    }
    return Response.json({ code: 0, success: true, result: { data: [] } })
  })
  const extra = await new ResearchProvider(feed, market()).collect(financials(), clicked)
  assert.deepEqual(calls, [plan.art_code, appendix.art_code])
  assert.deepEqual(extra.references.map(r => r.title), [plan.title, appendix.title])
  assert.equal(extra.references[0]?.excerpt, '')
  assert.match(extra.references[1]!.excerpt, /单晶片建设项目/)
  assert.ok(extra.references[1]?.url.endsWith(appendix.art_code + '.html'))
})
