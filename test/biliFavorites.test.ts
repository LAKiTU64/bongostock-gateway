import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { BiliAuthService } from '../src/providers/biliAuth.js'
import { BiliFavoritesService } from '../src/providers/biliFavorites.js'
import { parseBiliFavoritesQuery } from '../src/validation.js'

const BVID = 'BV1xx411c7mD'
const FOLDER = '987123'
function json(value: unknown, status = 200) { return new Response(JSON.stringify(value), { status }) }
function folder(extra: Record<string, unknown> = {}) { return { id: Number(FOLDER), fid: 9871, mid: 123, title: '收藏夹', media_count: 2, attr: 3, ...extra } }
function folders(list: unknown[] | null = [folder()], count = list?.length ?? 0) { return json({ code: 0, data: { count, list } }) }
function video(extra: Record<string, unknown> = {}) {
  return { type: 2, attr: 0, bvid: BVID, title: '视频', cover: 'https://i0.hdslb.com/bfs/archive/test.jpg', upper: { name: '作者' }, cnt_info: { play: 12345 }, duration: 200, ...extra }
}
function videos(medias: unknown = [video()], extra: Record<string, unknown> = {}) {
  return json({ code: 0, data: { info: { id: Number(FOLDER), mid: 123, media_count: 2 }, has_more: true, medias, ...extra } })
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
async function fixture(t: TestContext, handler: typeof fetch, timeoutMs = 1000) {
  const dir = await mkdtemp(join(tmpdir(), 'bili-favorites-unit-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'session.json')
  await writeFile(file, JSON.stringify({ cookies: { SESSDATA: 'fake-favorites-session' } }))
  const fetcher: typeof fetch = async (input, init) => String(input).endsWith('/nav')
    ? json({ code: 0, data: { isLogin: true, mid: 123 } }) : handler(input, init)
  const auth = new BiliAuthService(file, { fetcher })
  const covers: Array<[string, string]> = []
  const service = new BiliFavoritesService(auth, { fetcher, timeoutMs, rememberCover: (bvid, url) => covers.push([bvid, url]) })
  const status = await auth.status()
  const identity = { mid: status.mid!, revision: status.revision! }
  return { auth, service, identity, file, covers, list: (page = 1, id = FOLDER) => service.listVideos(identity.mid, identity.revision, id, page) }
}

test('favorites use full folder id, privacy bit and fixed read-only requests with captured cookies', async t => {
  const paths: string[] = []
  const { service, identity, covers, list } = await fixture(t, async (input, init) => {
    const url = new URL(String(input))
    assert.equal(url.origin, 'https://api.bilibili.com')
    assert.equal(init?.method ?? 'GET', 'GET')
    assert.equal(init?.redirect, 'error')
    assert.equal(new Headers(init?.headers).get('cookie'), 'SESSDATA=fake-favorites-session')
    paths.push(url.pathname)
    if (url.pathname.endsWith('/list-all')) {
      assert.deepEqual(Object.fromEntries(url.searchParams), { up_mid: '123', type: '2' })
      return folders([folder(), folder({ id: '888123', attr: 2, title: '公开夹' })])
    }
    assert.deepEqual(Object.fromEntries(url.searchParams), { media_id: FOLDER, pn: '2', ps: '20', order: 'mtime', type: '0' })
    return videos()
  })
  const result = await service.listFolders(identity.mid, identity.revision)
  assert.deepEqual(result, { ...identity, folders: [
    { id: FOLDER, title: '收藏夹', mediaCount: 2, isPrivate: true },
    { id: '888123', title: '公开夹', mediaCount: 2, isPrivate: false },
  ] })
  const page = await list(2)
  assert.deepEqual(page, { ...identity, folderId: FOLDER, page: 2, hasMore: true, items: [{
    id: `favorites:${BVID}`, source: 'favorites', bvid: BVID, title: '视频', url: `https://www.bilibili.com/video/${BVID}`,
    cover: `/v1/media/cover?bvid=${BVID}`, author: '作者', stat: '1.2万播放', durationSec: 200,
  }] })
  assert.deepEqual(covers, [[BVID, 'https://i0.hdslb.com/bfs/archive/test.jpg']])
  assert.equal(paths.length, 3, 'does not query cid/view for each video')
  assert.doesNotMatch(JSON.stringify(page), /fake-favorites|hdslb|SESSDATA/u)
})

test('invalid and non-video resources are skipped with notice; bv_id fallback and zero plays work', async t => {
  const { list, covers } = await fixture(t, async input => String(input).includes('/list-all') ? folders() : videos([
    video({ bvid: '', bv_id: BVID, cid: 12, cnt_info: { play: 0 } }),
    video({ attr: 9 }), video({ attr: 1 }), video({ type: 12 }), video({ type: 21 }),
    video({ bvid: 'bad' }), video({ title: '' }), video({ attr: null }), video(),
  ]))
  const result = await list()
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0]?.stat, '0播放')
  assert.equal(result.items[0]?.cid, 12)
  assert.match(result.notice!, /跳过 8 条/u)
  assert.equal(result.hasMore, true)
  assert.equal(covers.length, 1)
})

test('filtered-empty page keeps upstream has_more and page 50 explicitly caps at 1000 resources', async t => {
  let more = true
  const { list } = await fixture(t, async input => String(input).includes('/list-all') ? folders() : videos([video({ type: 12 })], { has_more: more }))
  const first = await list()
  assert.deepEqual(first.items, [])
  assert.equal(first.hasMore, true)
  const capped = await list(50)
  assert.equal(capped.hasMore, false)
  assert.match(capped.notice!, /前 1000 条.*尚有更多/u)
  more = false
  assert.doesNotMatch((await list(50)).notice!, /1000/u)
})

test('every resource request revalidates folder ownership; deleted/foreign folders never reach resources', async t => {
  let own = true
  let resourceCalls = 0
  let folderCalls = 0
  const { list } = await fixture(t, async input => {
    if (String(input).includes('/list-all')) { folderCalls++; return own ? folders() : folders([]) }
    resourceCalls++
    return videos()
  })
  await list()
  own = false
  await assert.rejects(list(2), { statusCode: 403 })
  own = true
  await assert.rejects(list(1, '999'), { statusCode: 403 })
  assert.equal(folderCalls, 3)
  assert.equal(resourceCalls, 1)
})

test('folder null only represents count=0 and malformed/foreign folders fail closed', async t => {
  let response = folders(null)
  const { service, identity } = await fixture(t, async () => response)
  const call = () => service.listFolders(identity.mid, identity.revision)
  assert.deepEqual((await call()).folders, [])
  for (const invalid of [
    folders(null, 1), folders([], 1), json({ code: 0, data: null }), json({ code: 0, data: {} }),
    folders([folder({ mid: 456 })]), folders([folder({ id: 0 })]), folders([folder({ id: Number.MAX_SAFE_INTEGER + 1 })]),
    folders([folder({ id: undefined })]), folders([folder({ media_count: -1 })]), folders([folder({ attr: undefined })]),
    folders([folder(), folder()]),
  ]) {
    response = invalid
    await assert.rejects(call(), { statusCode: 502 })
  }
})

test('null medias require zero resource count and has_more=false; malformed resource metadata is 502', async t => {
  let response = videos(null, { info: { id: Number(FOLDER), mid: 123, media_count: 0 }, has_more: false })
  const { list } = await fixture(t, async input => String(input).includes('/list-all') ? folders() : response)
  assert.deepEqual((await list()).items, [])
  for (const invalid of [
    videos(null), videos(null, { has_more: false }), videos([], { medias: undefined }), videos({}, { has_more: false }),
    videos([], { info: null }), videos([], { info: { id: Number(FOLDER), mid: 456, media_count: 0 } }),
    videos([], { info: { id: 999, mid: 123, media_count: 0 } }), videos([], { has_more: 1 }),
  ]) {
    response = invalid
    await assert.rejects(list(), { statusCode: 502 })
  }
})

test('bad identity and invalid provider arguments fail before favorite requests', async t => {
  let calls = 0
  const { service, identity, auth, list } = await fixture(t, async () => { calls++; return folders() })
  await assert.rejects(service.listFolders('456', identity.revision), { statusCode: 409 })
  await assert.rejects(service.listFolders(identity.mid, 'old-revision'), { statusCode: 409 })
  for (const page of [0, 51, 1.5, NaN, Infinity]) await assert.rejects(list(page), { statusCode: 400 })
  await assert.rejects(list(1, '0'), { statusCode: 400 })
  await auth.clear()
  await assert.rejects(list(), { statusCode: 403 })
  assert.equal(calls, 0)
})

for (const stage of ['folders', 'videos'] as const) {
  for (const outcome of ['success', 'failure'] as const) {
    test(`${stage} late ${outcome} after account replacement returns 409, never replacement cookies`, async t => {
      const started = deferred<void>()
      const pending = deferred<Response>()
      let calls = 0
      const { file, list, covers } = await fixture(t, async (input, init) => {
        calls++
        assert.equal(new Headers(init?.headers).get('cookie'), 'SESSDATA=fake-favorites-session')
        if (stage === 'videos' && String(input).includes('/list-all')) return folders()
        started.resolve()
        return pending.promise
      })
      const result = list()
      await started.promise
      await writeFile(file, JSON.stringify({ cookies: { SESSDATA: 'fake-replacement' } }))
      if (outcome === 'failure') pending.reject(new Error('fake-favorites-session must not leak'))
      else pending.resolve(stage === 'folders' ? folders() : videos())
      await assert.rejects(result, { statusCode: 409 })
      assert.equal(calls, stage === 'folders' ? 1 : 2)
      assert.deepEqual(covers, [])
    })
  }
  for (const stall of ['fetch', 'body'] as const) {
    test(`${stage} timeout includes ${stall} decoding and aborts with 502`, async t => {
      let signal: AbortSignal | null | undefined
      const { list } = await fixture(t, async (input, init) => {
        if (stage === 'videos' && String(input).includes('/list-all')) return folders()
        signal = init?.signal
        if (stall === 'fetch') return new Promise<Response>(() => {})
        const response = json({})
        response.json = () => new Promise(() => {})
        return response
      }, 25)
      await assert.rejects(list(), { statusCode: 502, message: 'B站请求超时，请稍后重试。' })
      assert.equal(signal?.aborted, true)
    })
  }
  test(`${stage} business, HTTP and JSON failures are not successful empty lists or leaked upstream text`, async t => {
    let response = json({ code: -101 })
    const { list } = await fixture(t, async input => stage === 'videos' && String(input).includes('/list-all') ? folders() : response)
    for (const [payload, status, expected] of [
      [{ code: -101 }, 200, 403], [{ code: -111 }, 200, 403], [{ code: -400 }, 200, 502],
      [{ code: -101 }, 401, 502], [{ code: 'fake-favorites-session', message: 'fake-favorites-session' }, 200, 502],
    ] as const) {
      response = json(payload, status)
      await assert.rejects(list(), (error: unknown) => {
        assert.equal((error as { statusCode: number }).statusCode, expected)
        assert.doesNotMatch(String(error), /fake-favorites-session/u)
        return true
      })
    }
    response = new Response('not-json fake-favorites-session')
    await assert.rejects(list(), { statusCode: 502 })
  })
}

test('query validation rejects unknown, duplicate, missing, coerced and unbounded values', () => {
  const base = 'mid=123&revision=unit-revision'
  assert.deepEqual(parseBiliFavoritesQuery(new URLSearchParams(base)), { mid: '123', revision: 'unit-revision' })
  assert.deepEqual(parseBiliFavoritesQuery(new URLSearchParams(`${base}&folderId=${FOLDER}`), true), { mid: '123', revision: 'unit-revision', folderId: FOLDER, page: 1 })
  for (const suffix of ['&mid=123', '&revision=other', '&cookie=fake', '&page=1', '&folderId=1', '&url=https://example.test']) {
    assert.throws(() => parseBiliFavoritesQuery(new URLSearchParams(base + suffix)), { statusCode: 400 })
  }
  for (const query of ['', 'mid=123', `${base}&folderId=1&folderId=2`, `${base}&folderId=1&page=1&page=2`, `${base}&folderId=1&size=20`]) {
    assert.throws(() => parseBiliFavoritesQuery(new URLSearchParams(query), true), { statusCode: 400 })
  }
  for (const id of ['', '0', '-1', '01', '1.1', '1e2', ' 1', '1'.repeat(21), 'https://example.test']) {
    assert.throws(() => parseBiliFavoritesQuery(new URLSearchParams({ mid: '123', revision: 'unit', folderId: id }), true), { statusCode: 400 })
  }
  for (const page of ['', '0', '51', '01', '1.0', '1e1', '+1', ' 1', 'NaN']) {
    assert.throws(() => parseBiliFavoritesQuery(new URLSearchParams({ mid: '123', revision: 'unit', folderId: FOLDER, page }), true), { statusCode: 400 })
  }
})
