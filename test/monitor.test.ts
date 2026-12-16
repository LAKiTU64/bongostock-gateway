import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'

import { Monitor } from '../src/monitor.js'
import { defaults, minute, newTrack, observe, type Sample } from '../src/monitorEngine.js'
import { parseTicks, sampleMarket } from '../src/monitorFeed.js'
import { WatchlistStore } from '../src/watchlist.js'

const code = 'SH600703'
const start = Date.parse('2026-12-15T09:30:00+08:00')
const sample = (n: number, price: number): Sample => ({ at: start + n * minute, code, prev: 20, name: '测试', price })

function replay(prices: number[], settings = defaults) {
  const track = newTrack(start)
  return prices.flatMap((p, i) => {
    const signal = observe(track, sample(i, p), settings)
    return signal ? [{ i, ...signal }] : []
  })
}

test('one jump generates one alert, a settled second leg can fire again', () => {
  const prices = [20, 20, 20, 20, 20, 21, 21, 21, 21, 21]
  assert.deepEqual(replay(prices), [{ i: 5, direction: 1, rapid: { minutes: 1, percent: 5 } }])
  assert.deepEqual(replay([...prices, 21, 22]).map(e => e.i), [5, 11])
  assert.deepEqual(replay([20, 20, 20, 20, 20, 21, 20.7, 20.7, 20.7, 20.7]).map(e => e.direction), [1, -1])
  assert.equal(replay([20, 20.07, 20.14, 20.21, 20.28, 20.35])[0]?.rapid?.minutes, 5)
  assert.deepEqual(replay(prices, { ...defaults, rapid: false }), [])
})

test('reversals merge with the move; daily levels only fire once per side per day', () => {
  const alerts = replay([20, 21, 20.5, 20.4, 20.9])
  assert.equal(alerts.length, 3)
  assert.equal(alerts[1]?.rapid?.minutes, 1)
  assert.equal(alerts[1]?.reversal?.from, 21)
  assert.equal(alerts[2]?.reversal?.from, 20.4)
  const daily = { ...defaults, daily: true, rapid: false, reversal: false }
  assert.deepEqual(replay([20, 20.6, 20.5, 20.6, 21.2, 19.4, 19.3], daily).map(e => e.daily), [3, 6, -3])
  const tr = newTrack(start)
  observe(tr, sample(0, 20), daily)
  assert.equal(observe(tr, sample(1, 20.6), daily)?.daily, 3)
  assert.equal(observe(tr, sample(1440, 20.6), daily)?.daily, 3)
  const late = newTrack(start + minute)
  assert.equal(observe(late, sample(2, 21), daily), undefined)
})

test('ignore duplicates and invalid prints; do not compute short-term returns over breaks or gaps', () => {
  const track = newTrack(start)
  for (const n of [0, 0, -1, 4, 120, 150, 210, 1440, 4 * 1440]) {
    assert.equal(observe(track, sample(n, n === 0 && !track.last ? 20 : 21), defaults), undefined)
  }
  assert.equal(track.last?.at, start + 1440 * minute)
  assert.equal(observe(track, sample(1441, NaN), defaults), undefined)
  assert.equal(track.last?.price, 21)
  const midday = newTrack(start)
  observe(midday, sample(120, 20), defaults)
  assert.equal(observe(midday, sample(210, 21), defaults), undefined)
  assert.equal(observe(midday, sample(211, 21.2), defaults)?.rapid?.minutes, 1)
})

test('changing cumulative turnover alone never creates or annotates a price movement', () => {
  const track = newTrack(start)
  const tick = (n: number, price: number, lots: number) => {
    const fields = ['1', '测试', '600703', String(price), '20', '20', String(lots)]
    fields[30] = '20261215093' + n + '00'
    const [row] = parseTicks('v_sh600703="' + fields.join('~') + '";', [code], start + n * minute)
    assert.deepEqual(row, sample(n, price))
    return observe(track, row!, defaults)
  }
  assert.equal(tick(0, 20, 100), undefined)
  assert.equal(tick(1, 20, 10100), undefined)
  const event = tick(2, 19.6, 10100)
  assert.equal(event?.rapid?.minutes, 1)
  assert.ok(event && !('volumeRatio' in event) && !('volumeComparison' in event))
})

async function account(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'bongostock-monitor-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const list = new WatchlistStore(join(dir, 'stocks.json'), async () => '测试')
  const groups = ['one', 'two'].map(id => ({ id, name: id, codes: [code] }))
  await list.replaceGroups(groups)
  const reopen = () => new Monitor(join(dir, 'monitor.json'), list)
  const book = reopen()
  await book.change({ action: 'star', code, value: true }, start)
  return { book, list, reopen, groups }
}

async function full(book: Monitor) {
  const state = await book.snapshot()
  assert.ok('stars' in state && state.events)
  return { ...state, events: state.events }
}

test('a price order is removed atomically, including across restart, jitter, simultaneous hits and duplicate ticks', async t => {
  const { book, reopen } = await account(t)
  await book.consume([sample(0, 20)])
  const target = { action: 'target', code, direction: 1, price: 20.5 }
  await assert.rejects(book.change({ ...target, price: 19 }))
  await assert.rejects(book.change({ ...target, price: 20.0001 }))
  await book.change(target, start + 10_000)
  await assert.rejects(book.change(target))
  await book.change({ ...target, price: 20.6 }, start + 20_000)
  await Promise.all([book.consume([sample(1, 20.6)]), book.consume([sample(1, 20.6)])])
  const again = reopen()
  await again.consume([sample(2, 20.49), sample(3, 20.61), sample(4, 20.49), sample(5, 20.61)])
  const state = await full(again)
  assert.equal(state.events.length, 1)
  assert.deepEqual(state.events[0]?.targets, [20.5, 20.6])
  assert.equal(state.stars[0]?.targets.length, 0)
  assert.equal('events' in await again.snapshot(false, state.seq), false)
  await assert.rejects(again.change({ action: 'read', through: state.seq + 1 }))
  await again.change({ action: 'read', through: state.seq })
  assert.equal((await reopen().snapshot(true)).read, state.seq)
})

test('earlier data warms up, notifies only after creation; cancellations and last group removal stop tracking', async t => {
  const { book, list, groups } = await account(t)
  await book.change({ action: 'star', code, value: false })
  await book.change({ action: 'star', code, value: true }, start + 2 * minute)
  await book.change({ action: 'target', code, direction: -1, price: 19.9 }, start + 2 * minute)
  await book.consume([sample(0, 20), sample(1, 19), sample(2, 19)])
  assert.equal((await full(book)).events.length, 0)
  const id = (await full(book)).stars[0]?.targets[0]?.id
  assert.ok(id)
  await book.change({ action: 'cancel', code, id })
  assert.equal((await full(book)).stars[0]?.targets.length, 0)
  await list.replaceGroups(groups.slice(1))
  assert.equal((await book.reconcile()).length, 1)
  await list.replaceGroups([])
  assert.equal((await book.reconcile()).length, 0)
  await assert.rejects(book.change({ action: 'star', code, value: true }))
})

test('retention is five observed session dates; expired unread records do not leave a ghost dot', async t => {
  const { book } = await account(t)
  await book.consume([sample(0, 20), sample(1, 21)])
  await book.consume([1, 2, 3, 6].map(n => sample(n * 1440, 21)))
  assert.equal((await full(book)).events.length, 1)
  await book.consume([sample(7 * 1440, 21)])
  const view = await full(book)
  assert.deepEqual(view.events, [])
  assert.equal(view.read, view.seq)
})

test('exchange timestamp is mandatory, rejects future, bad price, wrong code and non-session data', () => {
  const fields = ['1', '测试', '600703', '20', '20', '20', '100']
  for (const time of ['20261215093000', '', '20261215123000', '20261215093100']) {
    fields[30] = time
    const text = 'v_sh600703="' + fields.join('~') + '";'
    assert.equal(parseTicks(text, [code], start).length, time === '20261215093000' ? 1 : 0)
    assert.deepEqual(parseTicks(text, ['SH000001'], start), [])
    assert.deepEqual(parseTicks(text.replace('~20~', '~Infinity~'), [code], start), [])
  }
})

test('shared tick and minute requests, but independent account settings and price orders', async t => {
  const a = (await account(t)).book
  const b = (await account(t)).book
  await a.change({ action: 'target', direction: -1, price: 19.8, code }, start)
  await b.change({ action: 'settings', key: 'rapid', value: false })
  const points = [20, 19.7].map((close, i) => ({
    close, date: '2026-12-15', time: '09:3' + i, timestamp: '', open: close, low: close, high: close, average: close, volume: 0, amount: 0,
  }))
  let calls = 0
  await sampleMarket([a, b], { async getTrends() {
    calls++
    return { points, code, preClose: 20, name: '测试', source: 'eastmoney' }
  } }, start + 2 * minute, async codes => {
    calls++
    assert.deepEqual(codes, [code])
    return [sample(2, 19.7)]
  })
  assert.equal(calls, 2)
  assert.equal((await full(a)).events[0]?.targets?.[0], 19.8)
  assert.equal((await full(b)).seq, 0)
})
