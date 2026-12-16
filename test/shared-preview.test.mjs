// npm run build && node --test test/shared-preview.test.mjs
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createSharedPreview } from '../deploy/shared-preview.mjs'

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
  for (const token of [owner, guest, '']) assert.equal((await call('bili/status', null, token)).status, 401)
  assert.deepEqual(calls, [])
  assert.equal((await (await call('watchlist')).json()).updatedAt, 1)
  revision++
  assert.equal((await (await call('watchlist')).json()).updatedAt, 2)
  const update = (n, baseUpdatedAt) => call('watchlist/replace-all', { groups: Array(n).fill(list().groups[0]), baseUpdatedAt })
  assert.equal((await update(1, 1)).status, 409)
  assert.equal((await update(9, 2)).status, 422)
  assert.equal(writes, 0)
  assert.equal((await update(1, 2)).status, 200)
  assert.equal(writes, 1)
  assert.equal((await call('watchlist/monitor', { action: 'star', code: 'SZ159552', value: true })).status, 200)
  assert.deepEqual((await (await call('watchlist')).json()).stars, ['SZ159552'])
  assert.equal((await (await call('bili/status')).json()).loggedIn, true)
  assert.deepEqual(await (await call('bili/watch-later?mid=123&revision=test&page=1')).json(), { page: 1, items: [], hasMore: false })
  assert.equal((await (await call('bili/watch-later', { mid: '123', revision: 'test', action: 'remove', aid: '234' })).json()).ok, true)
  const media = await fetch(base + 'media/stream?cid=123&token=' + preview, { headers: { range: 'bytes=2-4', cookie: 'other=ignored' } })
  assert.equal(media.status, 206)
  assert.equal(media.headers.get('content-range'), 'bytes 2-4/10')
  assert.equal(await media.text(), 'abc')
})
