import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { GatewayConfig } from '../src/config.js'
import { BiliAuthService } from '../src/providers/biliAuth.js'
import { BiliHistoryService } from '../src/providers/biliHistory.js'
import { createGatewayServer } from '../src/server.js'
import type { MarketProvider } from '../src/types.js'

const TOKEN = 'test-only-history-bearer'
const headers = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }
const BVID = 'BV1xx411c7mD'
async function fixture(t: TestContext, enabled = true) {
  const dir = await mkdtemp(join(tmpdir(), 'bili-history-http-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'session.json')
  await writeFile(file, JSON.stringify({ cookies: { SESSDATA: 'fake-http-session', bili_jct: 'fake-http-csrf' } }))
  let code = 0
  let httpStatus = 200
  let calls = 0
  const fetcher: typeof fetch = async input => {
    const url = String(input)
    if (url.endsWith('/nav')) return new Response(JSON.stringify({ code: 0, data: { isLogin: true, mid: 123 } }))
    calls++
    const payload = url.includes('/history/cursor') ? { code, data: { list: [], cursor: {} } } : { code }
    return new Response(JSON.stringify(payload), { status: httpStatus })
  }
  const auth = new BiliAuthService(file, { fetcher })
  const service = new BiliHistoryService(auth, { fetcher })
  const config: GatewayConfig = {
    host: '127.0.0.1', port: 0, token: TOKEN, requestTimeoutMs: 2000, trustProxy: false,
    maxBodyBytes: 65536, maxCodes: 300, rateLimitPerMinute: 1000,
    quoteCacheMs: 5000, trendCacheMs: 30000, klineCacheMs: 300000, searchCacheMs: 3600000,
    mxApiKey: '', newsTimeoutMs: 15000, newsCacheMs: 300000, feedTimeoutMs: 8000,
    feedCacheMs: 600000, mediaPlayurlCacheMs: 1800000, mediaCoverCacheMs: 1800000,
    watchlistFile: join(dir, 'watchlist.json'), biliSessionFile: file,
  }
  const server = createGatewayServer(config, {} as MarketProvider, undefined, () => ({ biliAuth: auth, biliHistory: enabled ? service : undefined }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => { server.close(); await once(server, 'close') })
  const address = server.address()
  assert(address && typeof address !== 'string')
  const base = `http://127.0.0.1:${address.port}`
  const statusResponse = await fetch(`${base}/v1/bili/status`, { headers })
  assert.equal(statusResponse.status, 200)
  const status = await statusResponse.json() as { mid: string, revision: string }
  const query = new URLSearchParams({ mid: status.mid, revision: status.revision }).toString()
  const report = { mid: status.mid, revision: status.revision, bvid: BVID, cid: 12, positionSec: 25, realtimeSec: 15, completed: false, startTs: Math.floor(Date.now() / 1000) - 15 }
  return { base, query, report, auth, calls: () => calls, setUpstream: (businessCode: number, statusCode = 200) => { code = businessCode; httpStatus = statusCode } }
}

test('history and progress require Bearer, never media query tokens or watchlist cookies', async t => {
  const { base, query, report, calls } = await fixture(t)
  const cookie = `bs_session=${createHash('sha256').update(`bongostock-watchlist:${TOKEN}`).digest('hex')}`
  for (const route of ['history', 'progress']) {
    for (const supplied of [{}, { Cookie: cookie }, { Authorization: 'Bearer wrong' }]) {
      const response = await fetch(`${base}/v1/bili/${route}?token=${TOKEN}&${query}`, {
        method: route === 'progress' ? 'POST' : 'GET', headers: { ...supplied, 'Content-Type': 'application/json' },
        ...(route === 'progress' ? { body: JSON.stringify(report) } : {}),
      })
      assert.equal(response.status, 401)
      assert.deepEqual(await response.json(), { error: 'unauthorized' })
    }
  }
  assert.equal(calls(), 0)
})

test('HTTP history/status/report use the fixed public contract without exposing credentials', async t => {
  const { base, query, report } = await fixture(t)
  const response = await fetch(`${base}/v1/bili/history?${query}`, { headers })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), { mid: report.mid, revision: report.revision, items: [], hasMore: false })
  const progress = await fetch(`${base}/v1/bili/progress`, { method: 'POST', headers, body: JSON.stringify(report) })
  assert.equal(progress.status, 200)
  assert.deepEqual(await progress.json(), { ok: true })
  const status = await fetch(`${base}/v1/bili/status`, { headers })
  assert.deepEqual(await status.json(), { logged: true, mid: report.mid, revision: report.revision })
})

test('HTTP validation rejects malformed or oversized bodies and bounded/duplicate history parameters', async t => {
  const { base, query, report, calls } = await fixture(t)
  for (const suffix of ['', '?mid=123', `?${query}&mid=123`, `?${query}&cursor=${'x'.repeat(1025)}`, `?${query}&url=https://example.test`]) {
    const response = await fetch(`${base}/v1/bili/history${suffix}`, { headers })
    assert.equal(response.status, 400)
    await response.text()
  }
  for (const body of ['{', 'null', '[]', '{}', JSON.stringify({ ...report, csrf: 'fake' }), JSON.stringify({ ...report, positionSec: -1 })]) {
    const response = await fetch(`${base}/v1/bili/progress`, { method: 'POST', headers, body })
    assert.equal(response.status, 400)
    await response.text()
  }
  const big = await fetch(`${base}/v1/bili/progress`, { method: 'POST', headers, body: JSON.stringify({ ...report, padding: 'x'.repeat(4096) }) })
  assert.equal(big.status, 413)
  await big.text()
  const notJson = await fetch(`${base}/v1/bili/progress`, { method: 'POST', headers: { Authorization: headers.Authorization }, body: JSON.stringify(report) })
  assert.equal(notJson.status, 400)
  await notJson.text()
  assert.equal(calls(), 0)
})

test('HTTP errors distinguish Bili logout, identity conflict, upstream faults and disabled service', async t => {
  const { base, query, report, auth, setUpstream } = await fixture(t)
  const send = () => fetch(`${base}/v1/bili/progress`, { method: 'POST', headers, body: JSON.stringify(report) })
  for (const [code, upstreamStatus, expected] of [[-101, 200, 403], [-111, 200, 403], [-400, 200, 502], [-101, 401, 502]] as const) {
    setUpstream(code, upstreamStatus)
    const response = await send()
    assert.equal(response.status, expected)
    const body = await response.json() as { error: string }
    assert.equal(typeof body.error, 'string')
    assert.doesNotMatch(JSON.stringify(body), /fake-http/u)
  }
  const mismatch = await fetch(`${base}/v1/bili/history?${query.replace('mid=123', 'mid=456')}`, { headers })
  assert.equal(mismatch.status, 409)
  await mismatch.text()
  await auth.clear()
  const loggedOut = await send()
  assert.equal(loggedOut.status, 403)
  await loggedOut.text()
  const disabled = await fixture(t, false)
  const history = await fetch(`${disabled.base}/v1/bili/history?${disabled.query}`, { headers })
  assert.equal(history.status, 501)
  await history.text()
  const progress = await fetch(`${disabled.base}/v1/bili/progress`, { method: 'POST', headers, body: JSON.stringify(disabled.report) })
  assert.equal(progress.status, 501)
  await progress.text()
})
