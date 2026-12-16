import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { loadConfig } from '../src/config.js'
import { BiliAuthService } from '../src/providers/biliAuth.js'
import { BiliWatchLaterService } from '../src/providers/biliWatchLater.js'
import { createGatewayServer } from '../src/server.js'
import type { MarketProvider } from '../src/types.js'

const token = 'test-only-watch-later'
const bvid = 'BV1xx411c7mD'
const video = { aid: 2024, cid: 12, bvid, title: '示例视频', pic: 'https://i0.hdslb.com/test.jpg', duration: 600, progress: 20, owner: { name: '作者' } }

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'watch-later-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'session.json')
  await writeFile(file, JSON.stringify({ cookies: { SESSDATA: 'test-private-session', bili_jct: 'test-private-csrf' } }))
  const calls: Request[] = []
  const covers: string[] = []
  let reply = async () => Response.json({ code: 0, data: { count: 23, list: [
    video, video, { aid: -1 }, { aid: 0 }, { ...video, bvid: 'BV1xx411c7mX', state: -404 },
    { ...video, aid: 2030, bvid: 'BV1xx411c7mY', progress: -1 },
  ] } })
  const fetcher: typeof fetch = async (input, init) => {
    if (String(input).endsWith('/nav')) return Response.json({ code: 0, data: { isLogin: true, mid: 123 } })
    calls.push(new Request(input, init))
    return reply()
  }
  const auth = new BiliAuthService(file, { fetcher })
  const service = new BiliWatchLaterService(auth, { fetcher, rememberCover: (_, url) => covers.push(url) })
  const config = loadConfig({ BONGOSTOCK_TOKEN: token })
  const server = createGatewayServer(config, {} as MarketProvider, undefined, () => ({ biliAuth: auth, biliWatchLater: service }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  const address = server.address()
  assert(address && typeof address !== 'string')
  const url = 'http://127.0.0.1:' + address.port + '/v1/bili/watch-later'
  const { mid, revision } = await auth.status()
  const identity = { mid: mid!, revision: revision! }
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
  const endpoint = url + '?' + new URLSearchParams(identity)
  const get = (suffix = '') => fetch(endpoint + suffix, { headers })
  const post = (change: object) => fetch(url, { method: 'POST', headers, body: JSON.stringify({ ...identity, ...change }) })
  return { calls, covers, auth, endpoint, get, post, identity, setReply: (fn: typeof reply) => { reply = fn } }
}

test('account queue: fixed upstream, pagination, progress, separators, unavailable rows and empty lists', async t => {
  const { calls, covers, get, setReply, identity } = await fixture(t)
  const response = await get()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const data = await response.json()
  assert.deepEqual({ ...data, items: [] }, { ...identity, items: [], page: 1, hasMore: true })
  assert.equal(data.items.length, 2)
  assert.deepEqual(data.items[0], { id: 'watchLater:' + bvid, source: 'watchLater', aid: '2024', cid: 12, bvid,
    title: video.title, author: video.owner.name, url: 'https://www.bilibili.com/video/' + bvid,
    cover: '/v1/media/cover?bvid=' + bvid, durationSec: 600, progressSec: 20 })
  assert.equal(data.items[1].progressSec, -1)
  assert.doesNotMatch(JSON.stringify(data), /test-private|hdslb/)
  assert.deepEqual(covers, [video.pic, video.pic])
  assert.equal(calls[0]!.url, 'https://api.bilibili.com/x/v2/history/toview/web?pn=1&ps=20&asc=0&need_split=1')
  assert.match(calls[0]!.headers.get('cookie')!, /SESSDATA=test-private-session/)
  assert.equal((await (await get('&page=2')).json()).hasMore, false)
  setReply(async () => Response.json({ code: 0, data: { count: 0, list: null } }))
  assert.deepEqual(await (await get()).json(), { ...identity, items: [], page: 1, hasMore: false })
  assert.ok(calls.every(req => req.method === 'GET'))
})

test('only authenticated, explicit single-video changes reach Bilibili; CSRF stays on gateway', async t => {
  const { get, post, endpoint, calls, identity } = await fixture(t)
  assert.equal((await fetch(endpoint + '&token=' + token)).status, 401)
  for (const bad of ['&page=0', '&page=1.5', '&page=2&page=3', '&mid=123', '&csrf=0']) assert.equal((await get(bad)).status, 400)
  for (const bad of [{ action: 'clear' }, { action: 'remove', aid: '0' }, { action: 'add', bvid, csrf: 'a' },
    { action: 'add', bvid: 'not a video' }, { action: 'remove', aid: '1,2' }]) assert.equal((await post(bad)).status, 400)
  assert.equal((await post({ action: 'add', bvid, revision: 'other' })).status, 409)
  assert.equal(calls.length, 0)
  for (const change of [{ action: 'add', bvid }, { action: 'remove', aid: '2024' }]) {
    assert.deepEqual(await (await post(change)).json(), { ...identity, ok: true })
  }
  assert.ok(calls.every(req => req.method === 'POST'))
  assert.ok(calls[0]!.url.endsWith('/toview/add'))
  assert.deepEqual(Object.fromEntries(new URLSearchParams(await calls[0]!.text())), { bvid, csrf: 'test-private-csrf' })
  assert.ok(calls[1]!.url.endsWith('/toview/del'))
  assert.deepEqual(Object.fromEntries(new URLSearchParams(await calls[1]!.text())), { aid: '2024', csrf: 'test-private-csrf' })
})

test('logout revokes in-flight list and failures cannot leak upstream details', async t => {
  const { auth, get, setReply, covers } = await fixture(t)
  for (const [code, status] of [[-101, 403], [-400, 502], [0, 502]] as const) {
    setReply(async () => Response.json({ code, message: 'test-private-session', data: {} }))
    const response = await get()
    assert.equal(response.status, status)
    assert.doesNotMatch(await response.text(), /test-private/)
  }
  setReply(async () => {
    await auth.clear()
    return Response.json({ code: 0, data: { count: 1, list: [video] } })
  })
  assert.equal((await get()).status, 409)
  assert.equal(covers.length, 0)
})
