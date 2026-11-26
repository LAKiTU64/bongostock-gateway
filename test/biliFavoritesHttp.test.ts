import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { GatewayConfig } from '../src/config.js'
import { BiliAuthService } from '../src/providers/biliAuth.js'
import { BiliFavoritesService } from '../src/providers/biliFavorites.js'
import { createGatewayServer } from '../src/server.js'
import type { MarketProvider } from '../src/types.js'

const TOKEN = 'test-only-favorites-bearer'
const headers = { Authorization: `Bearer ${TOKEN}` }
const BVID = 'BV1xx411c7mD'
async function fixture(t: TestContext, enabled = true) {
  const dir = await mkdtemp(join(tmpdir(), 'bili-favorites-http-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'session.json')
  await writeFile(file, JSON.stringify({ cookies: { SESSDATA: 'fake-http-favorites' } }))
  let fault: (() => Promise<Response>) | undefined
  let calls = 0
  const fetcher: typeof fetch = async input => {
    const url = String(input)
    if (url.endsWith('/nav')) return Response.json({ code: 0, data: { isLogin: true, mid: 123 } })
    calls++
    if (fault) return fault()
    return Response.json({ code: 0, data: url.includes('/list-all')
      ? { count: 1, list: [{ id: 987123, fid: 9871, mid: 123, title: '私密收藏', media_count: 1, attr: 3 }] }
      : { info: { id: 987123, mid: 123, media_count: 1 }, has_more: false, medias: [
          { type: 2, attr: 0, bvid: BVID, title: '收藏视频', upper: { name: '作者' }, cnt_info: { play: 42 }, duration: 60, cover: 'https://i0.hdslb.com/test.jpg' },
        ] },
    })
  }
  const auth = new BiliAuthService(file, { fetcher })
  const service = new BiliFavoritesService(auth, { fetcher, timeoutMs: 25 })
  const config: GatewayConfig = {
    host: '127.0.0.1', port: 0, token: TOKEN, requestTimeoutMs: 2000, trustProxy: false,
    maxBodyBytes: 65536, maxCodes: 300, rateLimitPerMinute: 1000,
    quoteCacheMs: 5000, trendCacheMs: 30000, klineCacheMs: 300000, searchCacheMs: 3600000,
    mxApiKey: '', newsTimeoutMs: 15000, newsCacheMs: 300000, feedTimeoutMs: 8000,
    feedCacheMs: 600000, mediaPlayurlCacheMs: 1800000, mediaCoverCacheMs: 1800000,
    watchlistFile: join(dir, 'watchlist.json'), biliSessionFile: file,
  }
  const server = createGatewayServer(config, {} as MarketProvider, undefined, undefined, undefined, undefined, auth, undefined, enabled ? service : undefined)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => { server.close(); await once(server, 'close') })
  const address = server.address()
  assert(address && typeof address !== 'string')
  const base = `http://127.0.0.1:${address.port}`
  const statusResponse = await fetch(`${base}/v1/bili/status`, { headers })
  assert.equal(statusResponse.status, 200)
  const status = await statusResponse.json() as { mid: string, revision: string }
  const identity = { mid: status.mid, revision: status.revision }
  const query = new URLSearchParams(identity).toString()
  return { base, query, identity, auth, file, calls: () => calls, setFault: (handler?: () => Promise<Response>) => { fault = handler } }
}

test('favorites are Bearer-only; neither media token nor valid watchlist cookie authorizes them', async t => {
  const { base, query, calls } = await fixture(t)
  const cookie = `bs_session=${createHash('sha256').update(`bongostock-watchlist:${TOKEN}`).digest('hex')}`
  for (const route of ['folders', 'videos']) {
    for (const supplied of [{}, { Cookie: cookie }, { Authorization: 'Bearer wrong' }]) {
      const response = await fetch(`${base}/v1/bili/favorites/${route}?token=${TOKEN}&${query}&folderId=987123`, { headers: supplied })
      assert.equal(response.status, 401)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.deepEqual(await response.json(), { error: 'unauthorized' })
    }
  }
  assert.equal(calls(), 0)
})

test('HTTP favorites expose fixed identities, folder/video contracts, default page and no credentials', async t => {
  const { base, query, identity } = await fixture(t)
  const folders = await fetch(`${base}/v1/bili/favorites/folders?${query}`, { headers })
  assert.equal(folders.status, 200)
  assert.equal(folders.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await folders.json(), { ...identity, folders: [{ id: '987123', title: '私密收藏', mediaCount: 1, isPrivate: true }] })
  const videos = await fetch(`${base}/v1/bili/favorites/videos?${query}&folderId=987123`, { headers })
  assert.equal(videos.status, 200)
  assert.equal(videos.headers.get('cache-control'), 'no-store')
  const body = await videos.json()
  assert.deepEqual(body, { ...identity, folderId: '987123', page: 1, hasMore: false, items: [{
    id: `favorites:${BVID}`, source: 'favorites', bvid: BVID, title: '收藏视频', url: `https://www.bilibili.com/video/${BVID}`,
    cover: `/v1/media/cover?bvid=${BVID}`, author: '作者', stat: '42播放', durationSec: 60,
  }] })
  assert.doesNotMatch(JSON.stringify(body), /fake-http|SESSDATA|hdslb|csrf/u)
})

test('HTTP favorites reject unknown/duplicate queries, invalid folders/pages and write methods', async t => {
  const { base, query, calls } = await fixture(t)
  for (const route of ['folders', 'videos']) {
    const good = route === 'folders' ? query : `${query}&folderId=987123`
    for (const suffix of ['', '?mid=123', `?${good}&mid=123`, `?${good}&revision=other`, `?${good}&token=${TOKEN}`, `?${good}&url=https://example.test`]) {
      const response = await fetch(`${base}/v1/bili/favorites/${route}${suffix}`, { headers })
      assert.equal(response.status, 400)
      await response.text()
    }
    for (const method of ['POST', 'DELETE', 'PUT']) {
      const response = await fetch(`${base}/v1/bili/favorites/${route}?${good}`, { method, headers })
      assert.notEqual(response.status, 200)
      await response.text()
    }
  }
  for (const suffix of ['&folderId=0', '&folderId=987123&page=51', '&folderId=987123&page=1&page=2', '&folderId=987123&folderId=1', '&folderId=987123&page=1e1']) {
    const response = await fetch(`${base}/v1/bili/favorites/videos?${query}${suffix}`, { headers })
    assert.equal(response.status, 400)
    await response.text()
  }
  assert.equal(calls(), 0)
})

test('HTTP favorites distinguish identity/ownership 403/409, upstream 502 and missing provider 501', async t => {
  const { base, query, auth, setFault } = await fixture(t)
  for (const route of ['folders', 'videos']) {
    const endpoint = `${base}/v1/bili/favorites/${route}?${query}${route === 'videos' ? '&folderId=987123' : ''}`
    for (const [code, status, expected] of [[-101, 200, 403], [-111, 200, 403], [-400, 200, 502], [-101, 401, 502]] as const) {
      setFault(async () => Response.json({ code, message: 'fake-http-favorites' }, { status }))
      const response = await fetch(endpoint, { headers })
      assert.equal(response.status, expected)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.doesNotMatch(await response.text(), /fake-http-favorites/u)
    }
    setFault(() => new Promise(() => {}))
    const timeout = await fetch(endpoint, { headers })
    assert.equal(timeout.status, 502)
    assert.match(await timeout.text(), /超时/u)
    setFault()
    const mismatch = await fetch(endpoint.replace('mid=123', 'mid=456'), { headers })
    assert.equal(mismatch.status, 409)
    await mismatch.text()
  }
  const forbidden = await fetch(`${base}/v1/bili/favorites/videos?${query}&folderId=999`, { headers })
  assert.equal(forbidden.status, 403)
  await forbidden.text()
  await auth.clear()
  for (const route of ['folders', 'videos']) {
    const response = await fetch(`${base}/v1/bili/favorites/${route}?${query}&${route === 'videos' ? 'folderId=987123' : ''}`, { headers })
    assert.equal(response.status, 403)
    await response.text()
  }
  const disabled = await fixture(t, false)
  for (const route of ['folders', 'videos']) {
    const response = await fetch(`${disabled.base}/v1/bili/favorites/${route}?${disabled.query}`, { headers })
    assert.equal(response.status, 501)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    await response.text()
  }
})

test('HTTP rejects late upstream success or failure after logout with 409', async t => {
  for (const fail of [false, true]) {
    const { base, query, auth, setFault } = await fixture(t)
    let started!: () => void
    const ready = new Promise<void>(resolve => { started = resolve })
    let finish!: () => void
    const hold = new Promise<void>(resolve => { finish = resolve })
    setFault(async () => {
      started()
      await hold
      if (fail) throw new Error('fake-http-favorites')
      return Response.json({ code: 0, data: { count: 0, list: null } })
    })
    const pending = fetch(`${base}/v1/bili/favorites/folders?${query}`, { headers })
    await ready
    await auth.clear()
    finish()
    const response = await pending
    assert.equal(response.status, 409)
    assert.doesNotMatch(await response.text(), /fake-http-favorites/u)
  }
})
