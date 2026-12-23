import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'

import { Monitor } from '../src/monitor.js'
import { classifyActivity } from '../src/monitorActivity.js'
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

test('starting mid-rally needs a fresh rapid baseline, not a historical latch or a catch-up alert', () => {
  const run = (prices: number[]) => {
    const track = newTrack(start + 4 * minute - 1500)
    return prices.flatMap((price, i) => {
      const event = observe(track, { ...sample(i, price), prev: 27 }, { ...defaults, daily: true })
      return event ? [{ i, ...event }] : []
    })
  }
  assert.deepEqual(run([25.43, 25.77, 26, 25.85, 26.07, 26.35, 26.63, 27.21, 28.01]), [
    { i: 5, direction: 1, rapid: { minutes: 1, percent: 1.074 } },
    { i: 8, direction: 1, daily: 3 },
  ])
  assert.deepEqual(run([27, 27, 27, 25.65, 25.65, 25.65, 25.65]), [])
})

test('same direction uses a fixed minute from the first hit, a range needs two turns inside five minutes', () => {
  const track = newTrack(start)
  const hit = (seconds: number, direction: 1 | -1) => {
    const tick = { ...sample(0, 20), at: start + seconds * 1000 }
    return classifyActivity(track, tick, defaults, { direction, rapid: { minutes: 1, percent: direction } })!
  }
  const first = hit(0, 1)
  assert.equal(first.silent, undefined)
  assert.deepEqual(hit(60, 1).episode, first.episode)
  assert.equal(hit(61, 1).silent, undefined)
  assert.equal(hit(90, 1).silent, true)
  assert.equal(hit(180, -1).episode?.kind, 'move')
  assert.equal(hit(391, 1).episode?.kind, 'move')
  const turn = hit(410, -1)
  assert.deepEqual(turn.episode, { kind: 'range', start: start + 180_000 })
  assert.equal(turn.silent, undefined)
  assert.equal(hit(420, 1).silent, true)
  assert.equal(hit(719, -1).silent, true)
  const next = hit(1019, 1)
  assert.equal(next.silent, undefined)
  assert.deepEqual(next.episode, { kind: 'move', start: start + 1019_000 })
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

const tick = (index: number, price: number) => ({ ...sample(0, price), at: start + index * 10_000 })

test('confirmed range survives restart, keeps raw records and signals only the confirmation or an independent hit', async t => {
  const { book, reopen } = await account(t)
  await book.change({ action: 'settings', key: 'daily', value: true })
  await book.consume([20, 20.5, 20, 20.5, 20].map((p, i) => tick(i, p)))
  const before = await full(book)
  assert.equal(before.seq, 4)
  assert.deepEqual(before.signal, { id: 3, at: tick(3, 0).at })
  assert.deepEqual(before.events.map(e => e.episode?.kind), ['range', 'range', 'move', 'move'])
  assert.equal(before.events[0]?.silent, true)
  assert.equal(before.events[0]?.episode?.start, tick(1, 0).at)
  const resumed = reopen()
  await resumed.change({ action: 'read', through: 4 })
  await resumed.consume([tick(5, 20.5), tick(5, 20.5), tick(4, 20)])
  const quiet = await resumed.snapshot(true)
  assert.equal(quiet.seq, 5)
  assert.equal(quiet.read, 4)
  assert.equal(quiet.latest, tick(5, 0).at)
  assert.deepEqual(quiet.signal, before.signal)
  await resumed.change({ action: 'target', code, direction: 1, price: 20.59 }, tick(5, 0).at)
  await resumed.consume([tick(6, 20.6), tick(7, 20)])
  const after = await full(resumed)
  assert.equal(after.events.length, 7)
  assert.equal(after.events[0]?.silent, true)
  assert.equal(after.events[0]?.episode?.start, tick(1, 0).at)
  assert.equal(after.events[1]?.episode, undefined)
  assert.equal(after.events[1]?.silent, undefined)
  assert.deepEqual(after.events[1]?.targets, [20.59])
  assert.equal(after.events[1]?.daily, 3)
  assert.deepEqual(after.stars[0]?.targets, [])
  assert.deepEqual(after.signal, { id: 6, at: tick(6, 0).at })
  assert.deepEqual((await resumed.snapshot(true)).signal, after.signal)
})

test('daily levels and targets each keep their own signal during a range, even with later silent ticks', async t => {
  for (const daily of [true, false]) {
    const { book } = await account(t)
    await book.change({ action: 'settings', key: 'daily', value: daily })
    await book.consume([20, 20.5, 20, 20.5].map((p, i) => tick(i, p)))
    if (!daily) await book.change({ action: 'target', code, direction: 1, price: 20.6 }, tick(3, 0).at)
    await book.consume([tick(4, 20.6), tick(5, 20), tick(6, 20.6)])
    const state = await full(book)
    const independent = state.events.find(e => e.id === 4)!
    assert.equal(independent.episode, undefined)
    assert.equal(independent.silent, undefined)
    assert.equal(independent.daily, daily ? 3 : undefined)
    assert.deepEqual(independent.targets, daily ? undefined : [20.6])
    assert.equal(state.events[0]?.silent, true)
    assert.equal(state.events[0]?.episode?.start, tick(1, 0).at)
    assert.deepEqual(state.signal, { id: 4, at: tick(4, 0).at })
  }
})

test('a silent update cannot suppress a different security or its next rapid move', async t => {
  const { book, list } = await account(t)
  const other = 'SZ000001'
  await list.replaceGroups([{ name: 'group', id: 'one', codes: [code, other] }])
  await book.change({ action: 'star', code: other, value: true }, start)
  await book.consume([20, 20.5, 20, 20.5].map((p, i) => tick(i, p)))
  await book.consume([{ ...tick(3, 20), code: other }, { ...tick(4, 20.4), code: other }, tick(5, 20)])
  const state = await full(book)
  assert.equal(state.events[0]?.silent, true)
  assert.equal(state.events[1]?.code, other)
  assert.deepEqual(state.events[1]?.episode, { kind: 'move', start: tick(4, 0).at })
  assert.deepEqual(state.signal, { id: 4, at: tick(4, 0).at })
})

test('range exits honor sensitivity and never create rapid signals when only reversals are enabled', () => {
  for (const sensitivity of ['low', 'normal', 'high'] as const) {
    for (const rapid of [true, false]) {
      const settings = { ...defaults, rapid, sensitivity }
      const track = newTrack(start)
      track.activity = { kind: 'range', start, last: start, low: 19, high: 20 }
      const exit = classifyActivity(track, tick(1, 20.16), settings)
      assert.equal(!!exit?.breakout, rapid && sensitivity !== 'low')
      assert.equal(!!track.activity && track.activity.kind === 'range', sensitivity === 'low')
    }
  }
})

test('band uses observed prices, including ticks with no record, then stays fixed until an exit on either side', async t => {
  for (const high of [true, false]) {
    const { book } = await account(t)
    await book.consume([20, 20.5, 20.55, 20, 20.5].map((p, i) => tick(i, p)))
    const state = await full(book)
    assert.equal(state.events[0]?.episode?.kind, 'range')
    await book.consume([tick(5, high ? 20.7 : 19.86)])
    const near = await full(book)
    assert.ok(near.events.every(e => !e.breakout))
    assert.equal(near.signal?.id, state.seq)
    await book.consume([tick(6, high ? 20.72 : 19.84)])
    const after = await full(book)
    const exit = after.events[0]!
    assert.equal(after.signal?.id, exit.id)
    assert.equal(exit.breakout?.from, high ? 20.55 : 20)
    assert.equal(exit.direction, high ? 1 : -1)
    assert.deepEqual(exit.episode, { kind: 'move', start: tick(6, 0).at })
    await book.consume([tick(7, exit.price)])
    assert.equal((await full(book)).events.filter(e => e.breakout).length, 1)
  }
})

test('gaps, rule changes, and a new star do not inherit a muted range', async t => {
  for (const reset of ['gap', 'session', 'config', 're-star']) {
    const { book } = await account(t)
    await book.consume([20, 20.5, 20, 20.5].map((p, i) => tick(i, p)))
    if (reset === 'config') await book.change({ action: 'settings', key: 'sensitivity', value: 'high' })
    if (reset === 're-star') {
      await book.change({ action: 'star', code, value: false })
      await book.change({ action: 'star', code, value: true }, tick(4, 0).at)
      await book.consume([tick(4, 20.5)])
    }
    const index = reset === 'gap' ? 14 : reset === 'session' ? 1260 : 5
    await book.consume([tick(index, 20)])
    const state = await full(book)
    assert.equal(state.seq, 4)
    assert.equal(state.signal?.id, 4)
    assert.deepEqual(state.events[0]?.episode, { kind: 'move', start: tick(index, 0).at })
  }
})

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
