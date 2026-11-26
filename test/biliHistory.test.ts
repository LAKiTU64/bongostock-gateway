import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { BiliAuthService } from '../src/providers/biliAuth.js'
import { BiliHistoryService, type BiliProgressReport } from '../src/providers/biliHistory.js'
import { parseBiliProgress } from '../src/validation.js'

const NOW = 1_790_000_000_000
const BVID = 'BV1xx411c7mD'
function json(value: unknown, status = 200) { return new Response(JSON.stringify(value), { status }) }
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
function row(extra: Record<string, unknown> = {}) {
  return { title: '视频', author_name: '作者', history: { business: 'archive', bvid: BVID, cid: 12, page: 2, part: '第二集' },
    progress: 25, view_at: 1_789_999_999, duration: 200, cover: 'https://untrusted.example/cover', ...extra }
}
function page(list: unknown[], cursor = { max: 99, business: 'archive', view_at: 1_789_999_999 }) {
  return json({ code: 0, data: { list, cursor } })
}
async function fixture(t: TestContext, handler: typeof fetch, options: { csrf?: boolean, timeoutMs?: number } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'bili-history-unit-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'session.json')
  await writeFile(file, JSON.stringify({ cookies: { SESSDATA: 'fake-session', ...(options.csrf === false ? {} : { bili_jct: 'fake-csrf' }) } }))
  const fetcher: typeof fetch = async (input, init) => String(input).endsWith('/nav')
    ? json({ code: 0, data: { isLogin: true, mid: 123 } }) : handler(input, init)
  const auth = new BiliAuthService(file, { fetcher, timeoutMs: 1000, clock: () => NOW })
  const service = new BiliHistoryService(auth, { fetcher, timeoutMs: options.timeoutMs ?? 1000, clock: () => NOW })
  const status = await auth.status()
  const identity = { mid: status.mid!, revision: status.revision! }
  const report: BiliProgressReport = { ...identity, bvid: BVID, cid: 12, positionSec: 25.9, realtimeSec: 13.7, completed: false, startTs: NOW / 1000 - 30 }
  return { auth, service, identity, report, file }
}

test('history normalizes archive parts, completion sentinel and local cover without inferring completion', async t => {
  const { service, identity } = await fixture(t, async (input, init) => {
    const url = new URL(String(input))
    assert.equal(url.origin + url.pathname, 'https://api.bilibili.com/x/web-interface/history/cursor')
    assert.equal(url.searchParams.get('type'), 'archive')
    assert.equal(url.searchParams.get('ps'), '20')
    assert.equal(new Headers(init?.headers).get('cookie'), 'SESSDATA=fake-session; bili_jct=fake-csrf')
    return page([row(), row({ progress: -1 }), row({ progress: 200 }), row({ progress: -2 }), row({ history: { business: 'pgc' } }), row({ view_at: 'bad' }), row({ history: { business: 'archive', bvid: BVID, cid: 0, page: 1, part: '' } })])
  })
  const result = await service.list(identity.mid, identity.revision)
  assert.equal(result.items.length, 3)
  assert.deepEqual(result.items[0], { bvid: BVID, cid: 12, title: '视频', author: '作者', page: 2, partTitle: '第二集', positionSec: 25, completed: false, watchedAtMs: 1_789_999_999_000, durationSec: 200, cover: `/v1/media/cover?bvid=${BVID}` })
  assert.equal(result.items[1]?.completed, true)
  assert.equal(result.items[1]?.positionSec, 0)
  assert.equal(result.items[2]?.completed, false)
  assert.equal(result.hasMore, true)
  assert.doesNotMatch(JSON.stringify(result), /fake-session|fake-csrf|untrusted/u)
})

test('full signed cursor survives filtered-empty pages and stops on unchanged cursor or empty raw list', async t => {
  let count = 0
  const { service, identity } = await fixture(t, async input => {
    count++
    if (count === 1) return page([row({ history: { business: 'live' } })])
    const url = new URL(String(input))
    assert.equal(url.searchParams.get('max'), '99')
    assert.equal(url.searchParams.get('business'), 'archive')
    assert.equal(url.searchParams.get('view_at'), '1789999999')
    return count === 2 ? page([row()]) : page([])
  })
  const first = await service.list(identity.mid, identity.revision)
  assert.deepEqual(first.items, [])
  assert.equal(first.hasMore, true)
  const second = await service.list(identity.mid, identity.revision, first.nextCursor)
  assert.equal(second.items.length, 1)
  assert.equal(second.hasMore, false)
  assert.equal(second.nextCursor, undefined)
  assert.equal((await service.list(identity.mid, identity.revision, first.nextCursor)).hasMore, false)
})

test('cursor rejects tampering, length overflow and different account/session binding before upstream work', async t => {
  let calls = 0
  const { service, identity } = await fixture(t, async () => { calls++; return page([row()]) })
  const first = await service.list(identity.mid, identity.revision)
  for (const cursor of ['', 'x'.repeat(1025), first.nextCursor!.replace(/^./u, 'x')]) {
    await assert.rejects(service.list(identity.mid, identity.revision, cursor), { statusCode: 400 })
  }
  await assert.rejects(service.list('456', identity.revision, first.nextCursor), { statusCode: 409 })
  await assert.rejects(service.list(identity.mid, 'different-revision', first.nextCursor), { statusCode: 409 })
  assert.equal(calls, 1)
})

test('heartbeat posts one form with captured CSRF, actual realtime and completion sentinel', async t => {
  const forms: URLSearchParams[] = []
  const { service, report } = await fixture(t, async (input, init) => {
    assert.equal(String(input), 'https://api.bilibili.com/x/click-interface/web/heartbeat')
    assert.equal(init?.method, 'POST')
    assert.equal(init?.redirect, 'error')
    assert.equal(new Headers(init?.headers).get('cookie'), 'SESSDATA=fake-session; bili_jct=fake-csrf')
    assert.equal(new Headers(init?.headers).get('content-type'), 'application/x-www-form-urlencoded')
    forms.push(new URLSearchParams(String(init?.body)))
    return json({ code: 0 })
  })
  assert.deepEqual(await service.report(report), { ok: true })
  await service.report({ ...report, completed: true })
  assert.deepEqual(Object.fromEntries(forms[0]!), { bvid: BVID, cid: '12', type: '3', played_time: '25', realtime: '13', start_ts: String(report.startTs), csrf: 'fake-csrf' })
  assert.equal(forms[1]?.get('played_time'), '-1')
  assert.equal(forms.length, 2)
})

test('missing CSRF, account mismatch, old revision and logout do not send heartbeats', async t => {
  let calls = 0
  const { service, auth, identity, report } = await fixture(t, async () => { calls++; return json({ code: 0 }) }, { csrf: false })
  await assert.rejects(service.report(report), { statusCode: 403 })
  await assert.rejects(service.report({ ...report, mid: '456' }), { statusCode: 409 })
  await assert.rejects(service.list(identity.mid, 'old'), { statusCode: 409 })
  await auth.clear()
  await assert.rejects(service.report(report), { statusCode: 403 })
  assert.equal(calls, 0)
})

for (const operation of ['history', 'progress'] as const) {
  test(`${operation} in flight rejects changed session without using replacement cookies`, async t => {
    const pending = deferred<Response>()
    const started = deferred<void>()
    let calls = 0
    const { service, identity, report, file } = await fixture(t, async (_input, init) => {
      calls++
      assert.match(new Headers(init?.headers).get('cookie')!, /fake-session/u)
      started.resolve()
      return pending.promise
    })
    const result = operation === 'history' ? service.list(identity.mid, identity.revision) : service.report(report)
    await started.promise
    await writeFile(file, JSON.stringify({ cookies: { SESSDATA: 'replacement-account', bili_jct: 'replacement-csrf' } }))
    pending.resolve(operation === 'history' ? page([row()]) : json({ code: 0 }))
    await assert.rejects(result, { statusCode: 409 })
    assert.equal(calls, 1)
  })
}

test('HTTP 401 is an upstream fault, business login failure is 403, other codes are 502 and never retried', async t => {
  let response = json({ code: -101 })
  let calls = 0
  const { service, report, identity } = await fixture(t, async () => { calls++; return response })
  await assert.rejects(service.report(report), { statusCode: 403 })
  response = json({ code: -111 })
  await assert.rejects(service.report(report), { statusCode: 403 })
  response = json({ code: -400 })
  await assert.rejects(service.report(report), { statusCode: 502 })
  response = json({ code: -101 }, 401)
  await assert.rejects(service.report(report), { statusCode: 502 })
  response = json({ code: -101 })
  await assert.rejects(service.list(identity.mid, identity.revision), { statusCode: 403 })
  response = new Response('bad json')
  await assert.rejects(service.report(report), { statusCode: 502 })
  assert.equal(calls, 6)
})

for (const stage of ['fetch', 'body'] as const) {
  test(`heartbeat timeout bounds ${stage} without retrying side effects`, async t => {
    let calls = 0
    let signal: AbortSignal | null | undefined
    const { service, report } = await fixture(t, async (_input, init) => {
      calls++
      signal = init?.signal
      if (stage === 'fetch') return new Promise<Response>(() => {})
      const response = json({})
      response.json = () => new Promise(() => {})
      return response
    }, { timeoutMs: 25 })
    await assert.rejects(service.report(report), /超时/u)
    assert.equal(signal?.aborted, true)
    assert.equal(calls, 1)
  })
}

test('progress validation rejects coercions, unknown credentials, unsafe numbers and invalid timestamps', () => {
  const report: BiliProgressReport = { mid: '123', revision: 'unit-revision', bvid: BVID, cid: 12, positionSec: 0, realtimeSec: 0, completed: false, startTs: NOW / 1000 }
  for (const patch of [
    { mid: 123 }, { mid: '001' }, { revision: '' }, { revision: 'a'.repeat(129) }, { bvid: 'https://example.test' },
    { cid: '12' }, { cid: 1.5 }, { cid: Number.MAX_SAFE_INTEGER + 1 }, { positionSec: -1 }, { positionSec: Infinity },
    { positionSec: null }, { realtimeSec: NaN }, { realtimeSec: '1' }, { completed: 'false' },
    { startTs: 0 }, { startTs: NOW }, { startTs: 1.5 }, { csrf: 'client-supplied' }, { cookie: 'client-supplied' },
  ]) assert.throws(() => parseBiliProgress({ ...report, ...patch }, NOW), { statusCode: 400 })
  assert.deepEqual(parseBiliProgress(report, NOW), report)
})

test('malformed upstream history shapes fail instead of pretending an empty successful history', async t => {
  let response = json({ code: 0, data: {} })
  const { service, identity } = await fixture(t, async () => response)
  await assert.rejects(service.list(identity.mid, identity.revision), { statusCode: 502 })
  response = json({ code: 0, data: { list: [row()], cursor: { max: '99' } } })
  await assert.rejects(service.list(identity.mid, identity.revision), { statusCode: 502 })
  response = json({ code: -500 })
  await assert.rejects(service.list(identity.mid, identity.revision), { statusCode: 502 })
})
