// npm run build && node --test test/shared-preview.test.mjs
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createSharedPreview } from '../deploy/shared-preview.mjs'
import { loadConfig } from '../dist/src/config.js'
import { Monitor } from '../dist/src/monitor.js'
import { createGatewayServer } from '../dist/src/server.js'
import { WatchlistStore } from '../dist/src/watchlist.js'

test('preview shares the live list and video identity without exposing other accounts or losing groups', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'shared-preview-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const owner = 'synthetic-production-owner'
  const preview = 'synthetic-preview-token-for-this-test'
  const guest = 'synthetic-other-account'
  let revision = 1
  let writes = 0
  const list = () => ({ version: 1, updatedAt: revision, groups: [{ id: 'a', name: 'A', codes: ['SZ159552'] }], names: {} })
  const calls = []
  const primary = createServer(async (req, res) => {
    calls.push(req.url)
    assert.equal(req.headers.authorization, 'Bearer ' + owner)
    assert.equal(req.headers.cookie, undefined)
    if (req.url === '/v1/media/stream?cid=123') {
      assert.equal(req.headers.range, 'bytes=2-4')
      res.writeHead(206, { 'content-range': 'bytes 2-4/10' })
      res.end('abc')
      return
    }
    if (req.url === '/v1/bili/status') { res.end('{"loggedIn":true}'); return }
    if (req.url === '/v1/bili/watch-later?mid=123&revision=test&page=1') {
      assert.equal(req.method, 'GET')
      res.end('{"page":1,"items":[],"hasMore":false}')
      return
    }
    if (req.url === '/v1/bili/watch-later') {
      assert.equal(req.method, 'POST')
      let body = ''
      for await (const chunk of req) body += chunk
      assert.deepEqual(JSON.parse(body), { mid: '123', revision: 'test', action: 'remove', aid: '234' })
      res.end('{"ok":true}')
      return
    }
    if (req.url === '/v1/watchlist/replace-all') { res.writeHead(404); res.end('{}'); return }
    if (req.url === '/v1/watchlist/replace') {
      let text = ''
      for await (const chunk of req) text += chunk
      if (JSON.parse(text).baseUpdatedAt !== revision) { res.writeHead(409); res.end('{}'); return }
      writes++
      revision++
    } else assert.equal(req.url, '/v1/watchlist')
    res.end(JSON.stringify(list()))
  })
  primary.listen(0, '127.0.0.1')
  await once(primary, 'listening')
  t.after(() => primary.close())
  const env = {
    STATE_DIRECTORY: dir, BONGOSTOCK_PORT: String(primary.address().port), BONGOSTOCK_TOKEN: owner,
    BONGOSTOCK_USER_TOKENS: JSON.stringify({ guest }), BONGOSTOCK_PREVIEW_TOKEN: preview,
  }
  assert.throws(() => createSharedPreview({ ...env, BONGOSTOCK_PREVIEW_TOKEN: owner }))
  const server = createSharedPreview(env)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port + '/v1/'
  const call = (path, body, token = preview) => fetch(base + path, {
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
  })
  for (const token of [owner, guest, '']) {
    assert.equal((await call('bili/status', null, token)).status, 401)
    assert.equal((await call('watchlist/monitor', { action: 'star', code: 'SZ159552', value: true }, token)).status, 401)
  }
  // The sampler can already have checked the owner's star membership at startup.
  assert.ok(calls.every(path => path === '/v1/watchlist'))
  assert.equal((await (await call('watchlist')).json()).updatedAt, 1)
  revision++
  assert.equal((await (await call('watchlist')).json()).updatedAt, 2)
  const update = (n, baseUpdatedAt) => call('watchlist/replace-all', { groups: Array(n).fill(list().groups[0]), baseUpdatedAt })
  assert.equal((await update(1, 1)).status, 409)
  assert.equal((await update(9, 2)).status, 422)
  assert.equal(writes, 0)
  assert.equal((await update(1, 2)).status, 200)
  assert.equal(writes, 1)
  assert.equal((await (await call('bili/status')).json()).loggedIn, true)
  assert.deepEqual(await (await call('bili/watch-later?mid=123&revision=test&page=1')).json(), { page: 1, items: [], hasMore: false })
  assert.equal((await (await call('bili/watch-later', { mid: '123', revision: 'test', action: 'remove', aid: '234' })).json()).ok, true)
  const media = await fetch(base + 'media/stream?cid=123&token=' + preview, { headers: { range: 'bytes=2-4', cookie: 'other=ignored' } })
  assert.equal(media.status, 206)
  assert.equal(media.headers.get('content-range'), 'bytes 2-4/10')
  assert.equal(await media.text(), 'abc')
})

test('only star membership and order follow the owner, not targets, settings, history or read state', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'shared-stars-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const env = {
    STATE_DIRECTORY: dir,
    BONGOSTOCK_TOKEN: 'synthetic-production-owner',
    BONGOSTOCK_PREVIEW_TOKEN: 'synthetic-preview-token-for-this-test',
  }
  const a = 'SH600703', b = 'SZ159552'
  const watchlist = new WatchlistStore(join(dir, 'list.json'), async () => '测试')
  await watchlist.replaceGroups([{ id: 'g', name: '默认', codes: [a, b] }])
  const monitor = new Monitor(join(dir, 'owner.json'), watchlist)
  const primary = createGatewayServer(loadConfig(env), {}, undefined, () => ({ watchlist, monitor }))
  const listen = async (server, token) => {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => new Promise(resolve => server.close(resolve)))
    const base = 'http://127.0.0.1:' + server.address().port + '/v1/watchlist'
    return async (body, path = '/monitor', status = 200) => {
      const res = await fetch(base + path, {
        method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      })
      const result = await res.json()
      assert.equal(res.status, status, JSON.stringify(result))
      return result
    }
  }
  const owner = await listen(primary, env.BONGOSTOCK_TOKEN)
  env.BONGOSTOCK_PORT = String(primary.address().port)
  const preview = await listen(createSharedPreview(env), env.BONGOSTOCK_PREVIEW_TOKEN)
  const star = (code, value = true) => ({ action: 'star', code, value })
  const target = price => ({ action: 'target', code: a, price, direction: 1 })
  const codes = state => state.stars.map(item => item.code)
  const revision = (await owner(null, '')).updatedAt
  assert.deepEqual(codes(await preview()), [])
  // Seed an actual owner event; preview must never return it, even after a write.
  const at = Date.parse('2026-12-15T09:30:00+08:00')
  await monitor.change(star(a), at)
  await monitor.consume([20, 21].map((price, i) => ({ code: a, name: '测试', price, prev: 20, at: at + i * 10_000 })))
  assert.equal((await owner()).seq, 1)
  await owner(target(25))
  assert.equal((await preview(null, '/monitor?brief=1')).count, 1)
  assert.deepEqual((await preview(null, '/monitor?since=0')).stars[0].targets, [])
  await preview(target(26))
  await preview({ action: 'settings', key: 'quiet', value: true })
  const result = await preview(star(b))
  assert.deepEqual(codes(result), [a, b])
  assert.deepEqual(result.events, [])
  assert.equal(result.seq, 0)
  assert.equal(result.quiet, true)
  assert.deepEqual(result.stars[0].targets.map(t => t.price), [26])
  assert.deepEqual((await owner(null, '')).stars, [a, b])
  assert.equal((await preview(null, '')).updatedAt, revision)
  await owner({ action: 'read', through: 1 })
  await preview(star(a, false), '/monitor', 409)
  await owner({ ...star(a, false), protectTargets: true }, '/monitor', 409)
  const saved = await owner()
  assert.equal(saved.quiet, false)
  assert.deepEqual(saved.stars[0].targets.map(t => t.price), [25])
  assert.equal(saved.read, 1)
  assert.equal((await preview()).read, 0)
  await owner(star(b, false))
  assert.deepEqual(codes(await preview(null, '/monitor?since=0')), [a])
  assert.deepEqual((await preview(null, '')).stars, [a])
  await preview(star(b))
  await preview(star(b, false))
  assert.deepEqual(codes(await owner()), [a])
  await preview(star('SZ000001'), '/monitor', 409)
  assert.deepEqual(codes(await preview()), [a])
  await owner(star(a, false))
  assert.deepEqual(codes(await preview()), [])
  assert.equal((await owner()).events.length, 1)
  await owner(star(b))
  await owner(star(a))
  assert.deepEqual(codes(await preview()), [b, a])
  await watchlist.removeCode('g', b)
  assert.deepEqual(codes(await preview()), [a])
})
