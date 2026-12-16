import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { stocks } from 'stock-api'
import { TrendProvider } from '../src/providers/trends.js'
import { StockApiProvider } from '../src/providers/stockApi.js'

function tencent(t: TestContext, data: unknown, code = 'sh600703') {
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.hostname !== 'ifzq.gtimg.cn') return Response.json({})
    const json = JSON.stringify({ data: { [code]: { data, qt: { [code]: ['', 'a=b', '', '', '8'] } } } })
    return new Response(url.searchParams.has('_var') ? 'fdays_data_' + code + '=' + json + ';' : json)
  })
  return new TrendProvider(3000, 0)
}

test('Tencent plain JSON: difference totals but keep cumulative average, and real zeros', async t => {
  const provider = tencent(t, { date: '20261215', data: [
    '0930 7.99 2160 1725840.00', '0931 8.01 13902 11115768.15',
    '0932 8.01 19567 15651612.00', '0933 8.01 19567 15651612.00',
  ] })
  const s = await provider.get('SH600703', 1)
  assert.equal(s.source, 'tencent')
  assert.equal(s.volumeMode, 'minute')
  assert.equal(s.name, 'a=b')
  assert.deepEqual(s.points.map(p => p.volume), [2160, 11742, 5665, 0])
  assert.deepEqual(s.points.map(p => p.amount), [1725840, 9389928.15, 4535843.85, 0])
  assert.equal(s.points[1]?.average, 11115768.15 / 1390200)
})

test('Tencent wrapped five-day JSON: sort, dedupe, skip lunch and postmarket, reset each day', async t => {
  const provider = tencent(t, [
    { date: '20261215', data: ['0930 100 13 200', '0931 101 24 500', '0931 101 25 502'] },
    { date: '20261214', data: ['0930 99 32 900', '1130 100 80 1400', '1300 100 80 1400',
      '1301 102 86 1530', '1459 102 101 1800', '1500 100 104 1820', '1506 100 114 1950'] },
  ], 'sh000001')
  const s = await provider.get('SH000001', 5)
  assert.deepEqual(s.points.map(p => [p.time, p.volume]), [
    ['09:30', 32], ['11:30', null], ['13:01', 6], ['14:59', null], ['15:00', 3], ['09:30', 13], ['09:31', 12],
  ])
  assert.ok(s.points.every(p => p.average === p.close))
})

test('Tencent missing, decreasing or partial totals do not create volume spikes', async t => {
  const provider = tencent(t, { date: '20261215', data: [
    '1000 8 18000 1000000', '1001 8 18006 1000010', '1002 8 - -', '1003 8 20000 1100000',
    '1004 8 20008 1100080', '1005 8 19996 1099960', '1006 8 19999 1099990',
  ] })
  const s = await provider.get('SH600703', 1)
  assert.deepEqual(s.points.map(p => p.volume), [null, 6, null, null, 8, null, 3])
})

test('Tencent preserves corrected cumulative amount without inventing a negative minute', async t => {
  const provider = tencent(t, { date: '20261216', data: [
    '1120 1.215 116449 14084823.88', '1121 1.215 116449 14084802.00',
  ] })
  const { points } = await provider.get('SH600703', 1)
  assert.equal(points[0]?.sessionTotals, undefined)
  assert.equal(points[1]?.volume, 0)
  assert.equal(points[1]?.amount, null)
  assert.deepEqual(points[1]?.sessionTotals, { volume: 116449, amount: 14084802 })
})

test('Eastmoney is already per minute, preserve zero and distinguish missing data', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: { trends: [
    '2026-12-15 09:31,8,8,8,8,8,6400,8', '2026-12-15 09:30,8,8,8,8,22,17600,8',
    '2026-12-15 09:32,8,8,8,8,0,0,8', '2026-12-15 09:33,8,8,8,8,,-,8',
    '2026-12-15 09:34,8,8,8,8,-1,-2,8', '2026-12-15 15:01,8,8,8,8,10,8000,8',
  ] } }))
  const s = await new TrendProvider(3000, 0).get('SH600703', 1)
  assert.equal(s.source, 'eastmoney')
  assert.equal(s.volumeMode, 'minute')
  assert.deepEqual(s.points.map(p => p.volume), [22, 8, 0, null, null])
  assert.deepEqual(s.points.map(p => p.amount), [17600, 6400, 0, null, null])
})

test('Index daily volume is not differenced and missing values stay absent', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: { sh000001: {
    day: ['121', '0', '', null, '-'].map((v, i) => ['2026-12-1' + i, 8, 8, 8, 8, v]),
  } } }))
  const rows = await new StockApiProvider().getKlines('SH000001', 5, 'day', 'qfq', 'auto')
  assert.deepEqual(rows.map(row => row.volume), [121, 0, undefined, undefined, undefined])
})

test('daily stock fallback handles web errors without silently switching to unadjusted data', async t => {
  t.mock.method(stocks.tencent, 'getKlines', async () => { throw new Error('HTTP 501') })
  const raw = ['2026-12-15', '7.99', '8.00', '8.04', '7.86', '475653']
  const fetch = t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(new URL(url).searchParams.get('param'), 'sh600703,day,,,1,qfq')
    return Response.json({ data: { sh600703: { qfqday: [raw, raw], day: [] } } })
  })
  const api = new StockApiProvider()
  assert.deepEqual(await api.getKlines('SH600703', 1, 'day', 'qfq', 'tencent'), [
    { date: '2026-12-15', open: 7.99, close: 8, high: 8.04, low: 7.86, volume: 475653, source: 'tencent' },
  ])
  await assert.rejects(api.getKlines('SH600703', 1, 'day', 'none', 'tencent'), /501/)
  assert.equal(fetch.mock.callCount(), 1)
  fetch.mock.mockImplementation(async () => Response.json({ data: { sh600703: { day: [raw] } } }))
  await assert.rejects(api.getKlines('SH600703', 1, 'day', 'qfq', 'tencent'), /暂无数据/)
})

function tencentQuote(code: string, type: string) {
  const fields = Array<string>(62).fill('')
  fields[2] = code
  fields[61] = type
  return fields
}

test('Tencent ETF daily bars: prefer qfq, otherwise flag raw prices and keep the latest requested sessions', async t => {
  t.mock.method(stocks.tencent, 'getKlines', async () => { throw new Error('HTTP 501') })
  const api = new StockApiProvider()
  const qt = { sz159552: tencentQuote('159552', 'ETF') }
  const day = [
    ['2026-12-14', '1.821', '1.830', '1.840', '1.819', '3456'],
    ['2026-12-15', '1.825', '1.839', '1.841', '1.812', '0'],
    ['2026-12-16', '1.839', '1.843', '1.848', '1.829', '93233.000'],
  ]
  let qfqday: string[][] | undefined
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: { sz159552: { qt, day, qfqday } } }))
  const load = () => api.getKlines('SZ159552', 2, 'day', 'qfq', 'tencent')
  const result = await load()
  assert.deepEqual(result.map(k => [k.date, k.close, k.volume, k.adjust]), [
    ['2026-12-15', 1.839, 0, 'none'], ['2026-12-16', 1.843, 93233, 'none'],
  ])
  qfqday = []
  assert.deepEqual(await load(), result)
  qfqday = [['2026-12-16', '1.8', '1.82', '1.84', '1.79', '100']]
  const adjusted = await load()
  assert.equal(adjusted.length, 1)
  assert.equal(adjusted[0]?.close, 1.82)
  assert.notEqual(adjusted[0]?.adjust, 'none')
})

test('Raw day is not a generic fallback for missing or mismatched Tencent ETF metadata', async t => {
  t.mock.method(stocks.tencent, 'getKlines', async () => [])
  const api = new StockApiProvider()
  const day = [['2026-12-16', '1.839', '1.843', '1.848', '1.829', '93233']]
  let quote: string[] | undefined
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: { sz159552: { qt: { sz159552: quote }, day } } }))
  for (quote of [undefined, tencentQuote('159552', 'GP-A'), tencentQuote('159591', 'ETF')]) {
    await assert.rejects(api.getKlines('SZ159552', 30, 'day', 'qfq', 'tencent'), /暂无数据/)
  }
})
