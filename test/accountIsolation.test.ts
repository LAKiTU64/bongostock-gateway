import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'

import { createConfiguredGateway } from '../src/app.js'
import { loadConfig } from '../src/config.js'

const owner = 'synthetic-owner-token'
const guest = 'synthetic-guest-token'
const rotated = 'rotated-synthetic-guest'
const localFetch = globalThis.fetch
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` })

async function environment(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'bongostock-accounts-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return {
    BONGOSTOCK_TOKEN: owner,
    BONGOSTOCK_USER_TOKENS: JSON.stringify({ guest }),
    BONGOSTOCK_WATCHLIST_FILE: join(dir, 'stocks.json'),
    BONGOSTOCK_BILI_SESSION_FILE: join(dir, 'session.json'),
  }
}

async function serve(env: NodeJS.ProcessEnv, run: (base: string) => Promise<void>) {
  const server = createConfiguredGateway(loadConfig(env))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  try { await run(`http://127.0.0.1:${address.port}`) }
  finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) }
}

function get(base: string, path: string, headers: Record<string, string>) {
  return localFetch(base + path, { headers, redirect: 'manual' })
}

function post(base: string, path: string, headers: Record<string, string>, body: unknown) {
  return localFetch(base + path, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
}

async function webSession(base: string, token: string, id: string) {
  const response = await get(base, '/watchlist?t=' + token, {})
  assert.equal(response.status, 302)
  assert.equal(response.headers.get('location'), '/watchlist?account=' + id)
  const cookie = response.headers.getSetCookie()[0]
  assert.ok(cookie && /HttpOnly/iu.test(cookie))
  return { Cookie: cookie.split(';')[0]! }
}

test('configuration rejects duplicate credentials, reserved IDs and invalid paths before serving requests', () => {
  for (const users of ['{', '[]', 'null', '{"owner":"synthetic-guest-token"}', '{"../guest":"synthetic-guest-token"}',
    '{"guest":"short"}', JSON.stringify({ guest: owner }), JSON.stringify({ alice: guest, bob: guest })]) {
    assert.throws(() => loadConfig({ BONGOSTOCK_TOKEN: owner, BONGOSTOCK_USER_TOKENS: users }), error =>
      error instanceof Error && !error.message.includes(guest) && !error.message.includes(owner))
  }
  assert.deepEqual(loadConfig({ BONGOSTOCK_TOKEN: owner }).userTokens, {})
})

test('the original files belong only to the owner; other accounts persist across restart and token rotation', async t => {
  const env = await environment(t)
  const groups = [{ id: 'original', name: 'Owner only', codes: [] }]
  const saved = { version: 1, updatedAt: 101, groups, names: {} }
  const snapshot = { savedAt: 102, updatedAt: 101, groups, names: {} }
  await writeFile(env.BONGOSTOCK_WATCHLIST_FILE, JSON.stringify(saved))
  await writeFile(env.BONGOSTOCK_WATCHLIST_FILE.replace('.json', '.backup.json'), JSON.stringify({ snapshots: [snapshot] }))
  const ownerSession = JSON.stringify({ cookies: { SESSDATA: 'synthetic-owner-session' } })
  await writeFile(env.BONGOSTOCK_BILI_SESSION_FILE, ownerSession)
  let priorGuestCookie: Record<string, string>
  await serve(env, async base => {
    assert.deepEqual(await (await get(base, '/v1/watchlist', bearer(owner))).json(), saved)
    assert.deepEqual(await (await get(base, '/v1/watchlist/backups', bearer(owner))).json(), { snapshots: [snapshot] })
    assert.deepEqual(await (await get(base, '/v1/watchlist', bearer(guest))).json(), { version: 1, updatedAt: 0, groups: [], names: {} })
    assert.deepEqual(await (await get(base, '/v1/watchlist/backups', bearer(guest))).json(), { snapshots: [] })
    assert.deepEqual(await (await get(base, '/v1/bili/status', bearer(guest))).json(), { logged: false })
    assert.equal((await post(base, '/v1/watchlist/restore', bearer(guest), { updatedAt: 101 })).status, 404)
    assert.equal((await post(base, '/v1/watchlist/groups', bearer(guest), { name: 'Guest only' })).status, 200)
    priorGuestCookie = await webSession(base, guest, 'guest')
    assert.equal((await localFetch(base + '/v1/bili/session', { method: 'DELETE', headers: bearer(guest) })).status, 200)
    assert.equal(await readFile(env.BONGOSTOCK_BILI_SESSION_FILE, 'utf8'), ownerSession)
  })

  await serve({ ...env, BONGOSTOCK_USER_TOKENS: JSON.stringify({ guest: rotated }) }, async base => {
    assert.equal((await get(base, '/v1/watchlist', bearer(guest))).status, 401)
    assert.equal((await get(base, '/v1/watchlist', priorGuestCookie)).status, 401)
    assert.deepEqual(await (await get(base, '/v1/watchlist', bearer(owner))).json(), saved)
    const state = await (await get(base, '/v1/watchlist', bearer(rotated))).json()
    assert.equal(state.groups.length, 1)
    assert.equal(state.groups[0].name, 'Guest only')
    const backups = await (await get(base, '/v1/watchlist/backups', bearer(rotated))).json()
    assert.equal(backups.snapshots.length, 1)
    assert.deepEqual(backups.snapshots[0].groups, state.groups)
  })
})

test('legacy sync cannot discard groups beyond eight and current clients can explicitly remove them', async t => {
  await serve(await environment(t), async base => {
    const auth = bearer(owner)
    const groups = Array.from({ length: 12 }, (_, i) => ({ id: String(i), name: `Group ${i + 1}`, codes: [] }))
    const seeded = await post(base, '/v1/watchlist/replace-all', auth, { groups })
    assert.equal(seeded.status, 200)
    const ordered = [...groups].reverse()
    const reorder = await post(base, '/v1/watchlist/replace', auth, { groups: ordered, baseUpdatedAt: (await seeded.json()).updatedAt })
    assert.equal(reorder.status, 200)
    const saved = await reorder.json()
    assert.deepEqual(saved.groups, ordered)
    const smaller = { groups: ordered.slice(0, 8), baseUpdatedAt: saved.updatedAt }

    const legacy = await post(base, '/v1/watchlist/replace', auth, smaller)
    assert.equal(legacy.status, 422)
    assert.match((await legacy.json()).error, /升级客户端/)
    assert.deepEqual(await (await get(base, '/v1/watchlist', auth)).json(), saved)

    const updated = await post(base, '/v1/watchlist/replace-all', auth, smaller)
    assert.equal(updated.status, 200)
    assert.deepEqual((await updated.json()).groups, smaller.groups)
  })
})

test('concurrent creation admits the fiftieth group once; both full-sync routes reject excess without saving', async t => {
  const env = await environment(t)
  const auth = bearer(owner)
  const groups = Array.from({ length: 49 }, (_, i) => ({ id: String(i), name: `组${i + 1}`, codes: [] }))
  await serve(env, async base => {
    assert.equal((await post(base, '/v1/watchlist/replace-all', auth, { groups })).status, 200)
    const responses = await Promise.all(['甲', '乙'].map(name => post(base, '/v1/watchlist/groups', auth, { name })))
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 422])
    assert.equal((await responses.find(r => r.status === 422)!.json()).code, 'watchlist_group_limit')
    const fifty = await responses.find(r => r.status === 200)!.json()
    assert.equal(fifty.groups.length, 50)
    const extra = { id: '51', name: '第51组', codes: [] }
    const backups = await (await get(base, '/v1/watchlist/backups', auth)).json()
    for (const path of ['replace-all', 'replace']) {
      const refused = await post(base, '/v1/watchlist/' + path, auth, { groups: [...fifty.groups, extra], baseUpdatedAt: fifty.updatedAt })
      assert.equal(refused.status, 422)
      assert.equal((await refused.json()).code, 'watchlist_group_limit')
    }
    assert.deepEqual(await (await get(base, '/v1/watchlist', auth)).json(), fifty)
    assert.deepEqual(await (await get(base, '/v1/watchlist/backups', auth)).json(), backups)
  })
  await serve(env, async base => {
    assert.equal((await (await get(base, '/v1/watchlist', auth)).json()).groups.length, 50)
  })
})

test('the browser tab stays bound to its original account when another handoff replaces the cookie', async t => {
  await serve(await environment(t), async base => {
    const ownerCookie = await webSession(base, owner, 'owner')
    const newCookie = await webSession(base, guest, 'guest')
    assert.notEqual(ownerCookie.Cookie, newCookie.Cookie)
    const stale = { ...newCookie, 'X-BongoStock-Account': 'owner' }
    const current = { ...newCookie, 'X-BongoStock-Account': 'guest' }
    assert.equal((await get(base, '/watchlist?account=owner', newCookie)).status, 401)
    assert.equal((await get(base, '/watchlist?account=guest', newCookie)).status, 200)
    assert.equal((await get(base, '/watchlist?t=unknown', ownerCookie)).status, 401)
    assert.equal((await get(base, '/v1/watchlist', stale)).status, 401)
    assert.equal((await post(base, '/v1/watchlist/groups', stale, { name: 'Stale tab' })).status, 401)
    assert.equal((await post(base, '/v1/watchlist/groups', newCookie, { name: 'Unbound' })).status, 401)
    assert.equal((await post(base, '/v1/watchlist/groups', current, { name: 'Guest only' })).status, 200)
    assert.equal((await get(base, '/v1/watchlist', { ...newCookie, ...bearer('invalid') })).status, 401)
    assert.equal((await get(base, '/v1/bili/status', current)).status, 401)
    assert.deepEqual((await (await get(base, '/v1/watchlist', ownerCookie)).json()).groups, [])
  })
})

test('two active QR logins, private Bili endpoints, media and logout use the requesting account', async t => {
  const env = await environment(t)
  const bvid = 'BV1rg1FzvEiP'
  let nextKey = 0
  const upstream: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    const cookie = new Headers(init?.headers).get('Cookie')
    const mid = /SESSDATA=session-(\d+)/u.exec(cookie ?? '')?.[1]
    if (url.pathname.endsWith('/qrcode/generate')) {
      const id = String(++nextKey)
      return Response.json({ code: 0, data: { qrcode_key: id, url: 'https://bilibili.example/qr/' + id } })
    }
    if (url.pathname.endsWith('/qrcode/poll')) {
      const id = url.searchParams.get('qrcode_key')
      return Response.json({ code: 0, data: { code: 0 } }, { headers: { 'Set-Cookie': `SESSDATA=session-${id}; Path=/` } })
    }
    if (url.pathname.endsWith('/nav')) return Response.json({ code: 0, data: { isLogin: true, mid } })
    if (url.pathname.endsWith('/playurl')) return Response.json({ code: 0, data: { durl: [{ url: 'https://video.example/' + mid }] } })
    if (url.host === 'video.example') {
      assert.equal(cookie, null)
      return new Response(url.pathname.slice(1), { headers: { 'Content-Type': 'video/mp4' } })
    }
    throw Error('Unexpected upstream ' + url.pathname)
  }
  t.mock.method(globalThis, 'fetch', upstream)
  await serve(env, async base => {
    const first = await (await get(base, '/v1/bili/qrcode', bearer(owner))).json()
    const second = await (await get(base, '/v1/bili/qrcode', bearer(guest))).json()
    const poll = (key: string, token: string) => get(base, '/v1/bili/qrcode/poll?key=' + key, bearer(token))
    assert.equal((await poll(first.key, guest)).status, 409)
    assert.equal((await poll(second.key, owner)).status, 409)
    const logins = await Promise.all([poll(first.key, owner), poll(second.key, guest)])
    for (const login of logins) assert.deepEqual(await login.json(), { status: 'success' })
    const firstStatus = await (await get(base, '/v1/bili/status', bearer(owner))).json()
    const secondStatus = await (await get(base, '/v1/bili/status', bearer(guest))).json()
    assert.equal(firstStatus.mid, first.key)
    assert.equal(secondStatus.mid, second.key)
    assert.notEqual(firstStatus.revision, secondStatus.revision)
    const firstIdentity = new URLSearchParams({ mid: firstStatus.mid, revision: firstStatus.revision })
    for (const path of ['/v1/bili/history', '/v1/bili/favorites/folders', '/v1/bili/watch-later']) {
      assert.equal((await get(base, path + '?' + firstIdentity, bearer(guest))).status, 409)
    }

    assert.equal((await post(base, '/v1/bili/watch-later', bearer(guest), {
      mid: firstStatus.mid, revision: firstStatus.revision, action: 'add', bvid,
    })).status, 409)

    const stream = '/v1/media/stream?bvid=' + bvid + '&cid=1'
    assert.equal(await (await get(base, stream, bearer(owner))).text(), first.key)
    assert.equal(await (await get(base, stream + '&token=' + guest, {})).text(), second.key)
    assert.equal((await get(base, stream + '&token=' + guest, bearer(owner))).status, 401)
    assert.equal((await get(base, stream + '&token=invalid', bearer(owner))).status, 401)

    assert.equal((await localFetch(base + '/v1/bili/session', { method: 'DELETE', headers: bearer(guest) })).status, 200)
    assert.deepEqual(await (await get(base, '/v1/bili/status', bearer(guest))).json(), { logged: false })
    assert.deepEqual(await (await get(base, '/v1/bili/status', bearer(owner))).json(), firstStatus)
    assert.equal(await (await get(base, stream + '&token=' + owner, {})).text(), first.key)
  })
})

test('monitor follows the authenticated account, never the code or a stale web tab', async t => {
  const env = await environment(t)
  const path = '/v1/watchlist/monitor'
  const code = 'SH600703'
  await serve(env, async base => {
    const headers = bearer(guest)
    assert.equal((await get(base, path, {})).status, 401)
    for (const token of [owner, guest]) {
      const res = await post(base, '/v1/watchlist/replace-all', bearer(token), { groups: [{ id: 'one', name: 'one', codes: [code] }] })
      assert.equal(res.status, 200)
    }
    const session = await webSession(base, guest, 'guest')
    const star = { action: 'star', code, value: true }
    assert.notEqual((await post(base, path, { ...session, 'x-bongostock-account': 'owner' }, star)).status, 200)
    assert.equal((await post(base, path, { ...session, 'x-bongostock-account': 'guest' }, star)).status, 200)
    assert.equal((await post(base, path, headers, { action: 'settings', key: 'quiet', value: true })).status, 200)
    assert.deepEqual((await (await get(base, '/v1/watchlist', headers)).json()).stars, [code])
    const brief = await (await get(base, path + '?brief=1', headers)).json()
    assert.deepEqual(brief, { count: 1, seq: 0, read: 0, quiet: true, latest: 0, signal: null })
    const other = await (await get(base, path, bearer(owner))).json()
    assert.deepEqual(other.stars, [])
    assert.equal(other.quiet, false)
    assert.equal((await localFetch(base + '/v1/watchlist/groups/one/codes/' + code, { method: 'DELETE', headers })).status, 200)
    assert.deepEqual((await (await get(base, path, headers)).json()).stars, [])
  })
})
