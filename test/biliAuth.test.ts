import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'

import { BiliAuthService } from '../src/providers/biliAuth.js'

function json(payload: unknown, headers?: HeadersInit) {
  return new Response(JSON.stringify(payload), headers ? { headers } : undefined)
}

async function login(auth: BiliAuthService) {
  await auth.generateQrcode()
  return auth.poll('unit-key')
}

function qrFetcher(fetcher: typeof fetch): typeof fetch {
  return async (input, init) => String(input).endsWith('/generate')
    ? json({ code: 0, data: { qrcode_key: 'unit-key', url: 'https://account.bilibili.com/unit-test' } })
    : fetcher(input, init)
}

async function fixture(t: TestContext, fetcher: typeof fetch, timeoutMs = 1000) {
  const dir = await mkdtemp(join(tmpdir(), 'bongostock-bili-auth-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'session.json')
  return { dir, file, auth: new BiliAuthService(file, { fetcher, timeoutMs }) }
}

test('QR polling distinguishes waiting, scanned and expired states', async t => {
  let code = 86101
  const { auth } = await fixture(t, async input => {
    if (String(input).endsWith('/generate')) return json({ code: 0, data: { qrcode_key: 'unit-key', url: 'https://account.bilibili.com/unit-test' } })
    return json({ code: 0, data: { code } })
  })
  assert.equal((await auth.generateQrcode()).key, 'unit-key')
  assert.equal((await auth.poll('unit-key')).status, 'waiting')
  code = 86090
  assert.equal((await auth.poll('unit-key')).status, 'scanned')
  code = 86038
  assert.equal((await auth.poll('unit-key')).status, 'expired')
  code = 12345
  await assert.rejects(auth.poll('unit-key'), /12345/u)
})

test('successful login persists only allowlisted cookies with private permissions and survives reload', async t => {
  const fetcher: typeof fetch = async (input, init) => {
    if (String(input).includes('/qrcode/poll')) {
      return json({ code: 0, data: { code: 0 } }, [
        ['Set-Cookie', 'SESSDATA=unit%2Csession; Path=/; HttpOnly'],
        ['Set-Cookie', 'DedeUserID=123; Path=/'],
        ['Set-Cookie', 'unrelated=discard-me; Path=/'],
      ])
    }
    assert.match(new Headers(init?.headers).get('cookie') ?? '', /SESSDATA=unit%2Csession/u)
    return json({ code: 0, data: { isLogin: true, uname: '测试账号', mid: 123 } })
  }
  const { auth, file, dir } = await fixture(t, qrFetcher(fetcher))
  assert.equal((await login(auth)).status, 'success')
  // NTFS 不保留 POSIX 权限位（stat 恒为 0o666），权限断言只在 POSIX 平台有意义。
  if (process.platform !== 'win32')
    assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.deepEqual(await readdir(dir), ['session.json'])
  assert.doesNotMatch(await auth.cookieHeader() ?? '', /unrelated/u)
  const original = await auth.status()
  const reloaded = new BiliAuthService(file, { fetcher })
  const status = await reloaded.status()
  assert.equal(status.logged, true)
  assert.equal(status.nickname, '测试账号')
  assert.equal(status.mid, '123')
  assert.notEqual(status.revision, original.revision)
  assert.equal((await reloaded.status()).revision, status.revision)
  await reloaded.clear()
  assert.equal(await reloaded.cookieHeader(), null)
  assert.deepEqual(await reloaded.status(), { logged: false })
})

test('redirect URL fallback preserves cookie percent encoding', async t => {
  const { auth } = await fixture(t, qrFetcher(async () => json({
    code: 0, data: { code: 0, url: 'https://passport.bilibili.com/callback?SESSDATA=unit%2Csession&DedeUserID=123' },
  })))
  await login(auth)
  assert.equal(await auth.cookieHeader(), 'SESSDATA=unit%2Csession; DedeUserID=123')
})

test('login is not reported successful when the upstream omitted credentials', async t => {
  const { auth } = await fixture(t, qrFetcher(async () => json({ code: 0, data: { code: 0 } })))
  await assert.rejects(login(auth), /没有拿到登录凭据/u)
  assert.equal(await auth.cookieHeader(), null)
})

test('temporary status failures do not pretend the account is logged out or discard cookies', async t => {
  let offline = false
  const { auth } = await fixture(t, qrFetcher(async input => {
    if (String(input).includes('/qrcode/poll')) return json({ code: 0, data: { code: 0 } }, { 'Set-Cookie': 'SESSDATA=unit-session; Path=/' })
    if (offline) throw new Error('offline')
    return json({ code: -101 })
  }))
  await login(auth)
  assert.deepEqual(await auth.status(), { logged: false })
  offline = true
  await assert.rejects(auth.status(), /B站连接失败/u)
  assert.equal(await auth.cookieHeader(), 'SESSDATA=unit-session')
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

for (const action of ['clear', 'generate'] as const) {
  test(`late successful QR poll cannot override ${action}`, async t => {
    const pending = deferred<Response>()
    const { auth } = await fixture(t, qrFetcher(async () => pending.promise))
    await auth.generateQrcode()
    const poll = auth.poll('unit-key')
    if (action === 'clear') await auth.clear()
    else await auth.generateQrcode()
    pending.resolve(json({ code: 0, data: { code: 0 } }, { 'Set-Cookie': 'SESSDATA=stale-unit; Path=/' }))
    await assert.rejects(poll, { statusCode: 409 })
    assert.equal(await auth.cookieHeader(), null)
  })
}

test('unissued and consumed QR keys cannot log in', async t => {
  const { auth } = await fixture(t, qrFetcher(async () => json({ code: 0, data: { code: 0 } }, { 'Set-Cookie': 'SESSDATA=unit; Path=/' })))
  await assert.rejects(auth.poll('unit-key'), { statusCode: 409 })
  await login(auth)
  await assert.rejects(auth.poll('unit-key'), { statusCode: 409 })
})

test('nav racing logout never returns a stale logged-in identity', async t => {
  const pending = deferred<Response>()
  const started = deferred<void>()
  const { auth } = await fixture(t, qrFetcher(async input => {
    if (String(input).includes('/qrcode/poll')) return json({ code: 0, data: { code: 0 } }, { 'Set-Cookie': 'SESSDATA=unit; Path=/' })
    started.resolve()
    return pending.promise
  }))
  await login(auth)
  const status = auth.status()
  await started.promise
  await auth.clear()
  pending.resolve(json({ code: 0, data: { isLogin: true, mid: 123 } }))
  await assert.rejects(status, { statusCode: 409 })
})

test('same-account login and external credential replacement invalidate revisions', async t => {
  const { auth, file } = await fixture(t, qrFetcher(async input => String(input).includes('/qrcode/poll')
    ? json({ code: 0, data: { code: 0 } }, [['Set-Cookie', 'SESSDATA=unit; Path=/'], ['Set-Cookie', 'bili_jct=unit-csrf; Path=/']])
    : json({ code: 0, data: { isLogin: true, mid: 123 } })))
  await login(auth)
  const first = await auth.status()
  const snapshot = await auth.capture(first.mid!, first.revision!)
  assert.equal(Object.isFrozen(snapshot), true)
  assert.equal(snapshot.csrf, 'unit-csrf')
  await login(auth)
  const second = await auth.status()
  assert.equal(second.mid, first.mid)
  assert.notEqual(second.revision, first.revision)
  await assert.rejects(auth.capture(first.mid!, first.revision!), { statusCode: 409 })
  await writeFile(file, JSON.stringify({ cookies: { SESSDATA: 'replacement-unit' } }))
  const third = await auth.status()
  assert.notEqual(third.revision, second.revision)
  await assert.rejects(auth.assertCurrent(snapshot), { statusCode: 409 })
  assert.match(snapshot.cookie, /SESSDATA=unit/u)
})

test('nav must verify mid rather than trusting cookie identity', async t => {
  let mid: unknown = undefined
  const { auth } = await fixture(t, qrFetcher(async input => String(input).includes('/qrcode/poll')
    ? json({ code: 0, data: { code: 0 } }, [['Set-Cookie', 'SESSDATA=unit; Path=/'], ['Set-Cookie', 'DedeUserID=999; Path=/']])
    : json({ code: 0, data: { isLogin: true, mid } })))
  await login(auth)
  for (const value of [undefined, 0, -1, 1.1, '01', Number.MAX_SAFE_INTEGER + 1]) {
    mid = value
    await assert.rejects(auth.status(), { statusCode: 502 })
  }
  mid = 123
  assert.equal((await auth.status()).mid, '123')
})

test('auth deadline includes response.json and prevents late QR activation', async t => {
  const body = deferred<unknown>()
  const response = json({})
  response.json = () => body.promise
  const { auth } = await fixture(t, async () => response, 25)
  await assert.rejects(auth.generateQrcode(), /超时/u)
  body.resolve({ code: 0, data: { qrcode_key: 'unit-key', url: 'https://account.bilibili.com/unit-test' } })
  await assert.rejects(auth.poll('unit-key'), { statusCode: 409 })
})

test('non-JSON and unsuccessful HTTP responses produce actionable errors', async t => {
  let httpError = false
  const { auth } = await fixture(t, async () => new Response('upstream unavailable', { status: httpError ? 503 : 200 }))
  await assert.rejects(auth.generateQrcode(), /不是有效 JSON/u)
  httpError = true
  await assert.rejects(auth.generateQrcode(), /HTTP 503/u)
})
