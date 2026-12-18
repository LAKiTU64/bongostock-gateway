import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'

import type { GatewayConfig } from '../src/config.js'
import { BiliAuthService } from '../src/providers/biliAuth.js'
import { FeedServiceError, HttpFeedProvider } from '../src/providers/feeds.js'
import { BiliMediaProvider } from '../src/providers/media.js'
import { createGatewayServer } from '../src/server.js'
import type { FeedProvider, MarketProvider, MediaProvider } from '../src/types.js'

const config: GatewayConfig = {
  host: '127.0.0.1',
  port: 0,
  token: 'test-token-that-is-long-enough',
  requestTimeoutMs: 2_000,
  trustProxy: false,
  maxBodyBytes: 64 * 1024,
  maxCodes: 300,
  rateLimitPerMinute: 20,
  quoteCacheMs: 5_000,
  trendCacheMs: 30_000,
  klineCacheMs: 300_000,
  searchCacheMs: 3_600_000,
  mxApiKey: '',
  newsTimeoutMs: 15_000,
  newsCacheMs: 300_000,
  feedTimeoutMs: 8_000,
  feedCacheMs: 600_000,
  mediaPlayurlCacheMs: 1_800_000,
  mediaCoverCacheMs: 1_800_000,
  watchlistFile: join(tmpdir(), 'bongostock-feeds-test.json'),
  biliSessionFile: join(tmpdir(), 'feeds.test-bili.json'),
}

const BVID = 'BV1rg1FzvEiP'
const CID = 43_881_663_690

const provider: MarketProvider = {
  async getQuotes(codes) {
    return codes.map(code => ({ code, name: '测试证券', now: 100, low: 99, high: 101, percent: 0.01, yesterday: 99.99 }))
  },
  async getStock(code) {
    return (await this.getQuotes([code]))[0]!
  },
  async getStocks(codes) {
    return this.getQuotes(codes)
  },
  async search() {
    return []
  },
  async inspect(code) {
    return { code }
  },
  async getTrends(code) {
    return { code, name: '测试证券', preClose: 99, source: 'eastmoney' as const, points: [] }
  },
  async getKlines() {
    return []
  },
}

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** Readable.toWeb 返回的是 node:stream/web 类型，与全局 BodyInit 不同源，需要显式转换。 */
function bodyOf(...chunks: Buffer[]) {
  return Readable.toWeb(Readable.from(chunks)) as unknown as BodyInit
}

function auth() {
  return { Authorization: `Bearer ${config.token}` }
}

async function withServer(
  run: (baseUrl: string) => Promise<void>,
  extra?: { feeds?: FeedProvider, media?: MediaProvider, biliAuth?: BiliAuthService },
) {
  const server = createGatewayServer(config, provider, undefined, () => ({
    feedProvider: extra?.feeds, mediaProvider: extra?.media, biliAuth: extra?.biliAuth,
  }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  try {
    await run(`http://127.0.0.1:${address.port}`)
  } finally {
    server.close()
    await once(server, 'close')
  }
}

test('normalizes the bilibili popular feed and remembers covers', async () => {
  const fetcher: typeof fetch = async input => {
    assert.match(String(input), /api\.bilibili\.com\/x\/web-interface\/popular/u)
    return jsonResponse({
      code: 0,
      data: {
        no_more: false,
        list: [
          {
            bvid: BVID,
            cid: CID,
            title: '测试标题',
            pic: 'http://i2.hdslb.com/bfs/archive/example.jpg',
            duration: 622,
            pubdate: 1_795_510_073,
            owner: { name: 'UP主' },
            stat: { view: 715_242 },
          },
          // 缺 cid 的条目不再丢弃（关注动态天生没有 cid），保留但 cid 为空。
          { bvid: 'BV1aaaaaaaaa', title: '没有 cid' },
        ],
      },
    })
  }

  const covers: Array<[string, string]> = []
  const feeds = new HttpFeedProvider(2_000, 600_000, fetcher)
  feeds.onCover((bvid, coverUrl) => covers.push([bvid, coverUrl]))

  const page = await feeds.list('bili', 1, 20)
  assert.equal(page.items.length, 2)
  const item = page.items[0]!
  assert.equal(item.bvid, BVID)
  assert.equal(page.items[1]!.cid, undefined)
  assert.equal(item.cid, CID)
  assert.equal(item.title, '测试标题')
  assert.equal(item.cover, `/v1/media/cover?bvid=${BVID}`)
  assert.equal(item.author, 'UP主')
  assert.equal(item.stat, '71.5万播放')
  assert.equal(item.durationSec, 622)
  assert.equal(item.publishedAt, new Date(1_795_510_073 * 1000).toISOString())
  assert.deepEqual(covers, [[BVID, 'http://i2.hdslb.com/bfs/archive/example.jpg']])
})

test('normalizes the v2ex hot feed', async () => {
  const fetcher: typeof fetch = async () => jsonResponse([
    { id: 1_259_458, title: '测试主题', url: 'https://www.v2ex.com/t/1259458', replies: 198, created: 1_795_504_383, member: { username: 'someone' }, node: { title: '宠物' } },
  ])

  const feeds = new HttpFeedProvider(2_000, 600_000, fetcher)
  const page = await feeds.list('v2ex', 1, 20)
  assert.equal(page.items.length, 1)
  const item = page.items[0]!
  assert.equal(item.id, 'v2ex:1259458')
  assert.equal(item.stat, '198 回复 · 宠物')
  assert.equal(item.author, 'someone')
  // V2EX 没有翻页概念，hasMore 必须为 false，否则客户端会无限请求。
  assert.equal(page.hasMore, false)
})

test('resolves playurl then passes the byte range through', async () => {
  const calls: string[] = []
  const fetcher: typeof fetch = async input => {
    const url = String(input)
    calls.push(url)
    if (url.includes('/x/player/playurl')) {
      return jsonResponse({ code: 0, data: { durl: [{ url: 'https://cdn.example.com/a.mp4' }] } })
    }
    return new Response(bodyOf(Buffer.alloc(1024)), {
      status: 206,
      headers: {
        'Content-Type': 'video/mp4',
        'Content-Length': '1024',
        'Content-Range': 'bytes 0-1023/78812340',
        'Accept-Ranges': 'bytes',
      },
    })
  }

  const media = new BiliMediaProvider(2_000, 1_800_000, 1_800_000, fetcher)
  const upstream = await media.openStream(BVID, CID, 16, 'bytes=0-1023')

  assert.equal(upstream.status, 206)
  assert.equal(upstream.headers['content-type'], 'video/mp4')
  assert.equal(upstream.headers['content-range'], 'bytes 0-1023/78812340')

  const chunks: Buffer[] = []
  for await (const chunk of upstream.body!) chunks.push(chunk as Buffer)
  assert.equal(Buffer.concat(chunks).length, 1024)

  // 第二次播放同一个视频应该直接命中直链缓存，不再请求 playurl。
  await media.openStream(BVID, CID, 16)
  assert.equal(calls.filter(url => url.includes('/x/player/playurl')).length, 1)
})

test('refetches the direct url once when the cached one has expired', async () => {
  let playurlCalls = 0
  let streamCalls = 0
  const fetcher: typeof fetch = async input => {
    const url = String(input)
    if (url.includes('/x/player/playurl')) {
      playurlCalls += 1
      return jsonResponse({ code: 0, data: { durl: [{ url: `https://cdn.example.com/v${playurlCalls}.mp4` }] } })
    }
    streamCalls += 1
    if (streamCalls === 1) return new Response('expired', { status: 403 })
    return new Response(bodyOf(Buffer.from('ok')), {
      status: 200,
      headers: { 'Content-Type': 'video/mp4' },
    })
  }

  const media = new BiliMediaProvider(2_000, 1_800_000, 1_800_000, fetcher)
  const upstream = await media.openStream(BVID, CID, 16)

  assert.equal(upstream.status, 200)
  assert.equal(playurlCalls, 2)
})

test('serves feeds and media over http with range passthrough', async () => {
  const feeds: FeedProvider = {
    enabled: true,
    async list(source, page, size) {
      return {
        items: [{ id: 'bili:x', source, title: '标题', url: 'https://example.com', bvid: BVID, cid: CID }],
        source,
        page,
        size,
        hasMore: false,
        cached: false,
        retrievedAt: new Date(0).toISOString(),
      }
    },
  }

  const media: MediaProvider = {
    enabled: true,
    rememberCover() {},
    async getParts(bvid) {
      return { bvid, parts: [{ cid: CID, page: 1, title: '第一 P', durationSec: 120 }] }
    },
    async openStream() {
      return {
        status: 206,
        headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-3/8' },
        body: Readable.from([Buffer.from('abcd')]),
      }
    },
    async openCover() {
      return { status: 200, headers: { 'content-type': 'image/webp' }, body: Readable.from([Buffer.from('img')]) }
    },
  }

  await withServer(async baseUrl => {
    const feed = await fetch(`${baseUrl}/v1/feeds?source=bili`, { headers: auth() })
    assert.equal(feed.status, 200)
    const page = await feed.json() as { items: Array<{ title: string }>, hasMore: boolean }
    assert.equal(page.items.length, 1)
    assert.equal(page.hasMore, false)

    const stream = await fetch(`${baseUrl}/v1/media/stream?bvid=${BVID}&cid=${CID}&qn=16`, {
      headers: { ...auth(), Range: 'bytes=0-3' },
    })
    assert.equal(stream.status, 206)
    assert.equal(stream.headers.get('content-range'), 'bytes 0-3/8')
    assert.equal(await stream.text(), 'abcd')

    const cover = await fetch(`${baseUrl}/v1/media/cover?bvid=${BVID}`, { headers: auth() })
    assert.equal(cover.status, 200)
    assert.equal(await cover.text(), 'img')
  }, { feeds, media })
})

const WBI_NAV = {
  code: -101,
  data: { wbi_img: { img_url: `https://i0.hdslb.com/bfs/wbi/${'a'.repeat(32)}.png`, sub_url: `https://i0.hdslb.com/bfs/wbi/${'b'.repeat(32)}.png` } },
}

function video(index: number) {
  return { bvid: `BV${String(index).padStart(10, '0')}`, cid: index + 100, title: `视频 ${index}` }
}

test('recommendations can load another page even when upstream returns fewer than requested', async () => {
  let calls = 0
  const feeds = new HttpFeedProvider(2_000, 600_000, async input => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/nav')) return jsonResponse(WBI_NAV)
    calls += 1
    assert.match(url.searchParams.get('w_rid') ?? '', /^[a-f0-9]{32}$/u)
    return jsonResponse({ code: 0, data: { item: [video(calls)] } })
  })
  const first = await feeds.list('rcmd', 1, 20)
  assert.equal(first.hasMore, true)
  await feeds.list('rcmd', 1, 20)
  assert.equal(calls, 1)
  await feeds.list('rcmd', 1, 20, { refresh: true })
  assert.equal(calls, 2)
})

test('recommendation cache is separated when login changes or is cleared', async () => {
  let cookie: string | null = null
  let calls = 0
  const feeds = new HttpFeedProvider(2_000, 600_000, async (input, init) => {
    if (String(input).includes('/nav')) return jsonResponse(WBI_NAV)
    assert.equal(new Headers(init?.headers).get('cookie'), cookie)
    calls += 1
    return jsonResponse({ code: 0, data: { item: [video(calls)] } })
  }, async () => cookie)
  const guest = await feeds.list('rcmd', 1, 20)
  cookie = 'SESSDATA=unit-account'
  const logged = await feeds.list('rcmd', 1, 20)
  assert.notEqual(guest.items[0]?.id, logged.items[0]?.id)
  cookie = null
  const loggedOut = await feeds.list('rcmd', 1, 20)
  assert.equal(loggedOut.items[0]?.id, guest.items[0]?.id)
  assert.equal(calls, 2)
})

test('weekly videos are signed and all entries can be paged without repeating upstream calls', async () => {
  let listCalls = 0
  const feeds = new HttpFeedProvider(2_000, 600_000, async input => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/nav')) return jsonResponse(WBI_NAV)
    if (url.pathname.endsWith('/series/list')) return jsonResponse({ code: 0, data: { list: [{ number: 400 }] } })
    assert.equal(url.searchParams.get('number'), '400')
    assert.match(url.searchParams.get('w_rid') ?? '', /^[a-f0-9]{32}$/u)
    listCalls += 1
    return jsonResponse({ code: 0, data: { list: Array.from({ length: 25 }, (_, i) => video(i)) } })
  })
  const first = await feeds.list('weekly', 1, 20)
  const second = await feeds.list('weekly', 2, 20)
  assert.equal(first.items.length, 20)
  assert.equal(first.hasMore, true)
  assert.equal(second.items.length, 5)
  assert.equal(second.hasMore, false)
  assert.equal(first.weeklyNumber, 400)
  assert.equal(second.weeklyNumber, 400)
  assert.notEqual(second.items[0]?.id, first.items[0]?.id)
  const cached = await feeds.list('weekly', 2, 20)
  assert.equal(cached.cached, true)
  assert.equal(cached.weeklyNumber, 400)
  assert.deepEqual(cached.items, second.items)
  assert.equal(listCalls, 1)
})

test('refreshing a weekly collection invalidates previously cached later pages', async () => {
  let revision = 0
  const feeds = new HttpFeedProvider(2_000, 600_000, async input => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/nav')) return jsonResponse(WBI_NAV)
    if (url.pathname.endsWith('/series/list')) return jsonResponse({ code: 0, data: { list: [{ number: 400 + revision }] } })
    assert.equal(url.searchParams.get('number'), String(400 + revision))
    return jsonResponse({ code: 0, data: { list: Array.from({ length: 25 }, (_, i) => video(i + revision * 100)) } })
  })
  const oldFirst = await feeds.list('weekly', 1, 20)
  const oldSecond = await feeds.list('weekly', 2, 20)
  revision = 1
  const first = await feeds.list('weekly', 1, 20, { refresh: true })
  const second = await feeds.list('weekly', 2, 20)
  assert.equal(oldFirst.weeklyNumber, 400)
  assert.equal(oldSecond.weeklyNumber, 400)
  assert.equal(first.weeklyNumber, 401)
  assert.equal(second.weeklyNumber, 401)
  assert.equal(second.cached, false)
  assert.notEqual(second.items[0]?.id, oldSecond.items[0]?.id)
  assert.equal(second.items[0]?.bvid, video(120).bvid)
})

test('old weekly pages and collections retain their issue when another cache scope refreshes', async () => {
  let cookie: string | null = null
  let latestNumber = 400
  const requestedIssues: number[] = []
  const feeds = new HttpFeedProvider(2_000, 600_000, async input => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/nav')) return jsonResponse(WBI_NAV)
    if (url.pathname.endsWith('/series/list')) return jsonResponse({ code: 0, data: { list: [{ number: latestNumber }] } })
    assert.equal(url.pathname, '/x/web-interface/popular/series/one')
    const number = Number(url.searchParams.get('number'))
    requestedIssues.push(number)
    return jsonResponse({ code: 0, data: { list: Array.from({ length: 25 }, (_, i) => video(number * 100 + i)) } })
  }, async () => cookie)

  const oldFirst = await feeds.list('weekly', 1, 20)
  latestNumber = 401
  cookie = 'SESSDATA=unit-account'
  const refreshed = await feeds.list('weekly', 1, 20, { refresh: true })
  assert.equal(refreshed.weeklyNumber, 401)
  assert.equal(refreshed.items[0]?.bvid, video(40100).bvid)

  cookie = null
  const cachedFirst = await feeds.list('weekly', 1, 20)
  assert.equal(cachedFirst.cached, true)
  assert.equal(cachedFirst.weeklyNumber, 400)
  assert.equal(cachedFirst.items[0]?.bvid, video(40000).bvid)
  assert.deepEqual(cachedFirst.items, oldFirst.items)

  // A not-yet-requested page is sliced from the old collection, not the latest issue.
  const second = await feeds.list('weekly', 2, 20)
  assert.equal(second.cached, false)
  assert.equal(second.weeklyNumber, 400)
  assert.equal(second.items[0]?.bvid, video(40020).bvid)
  assert.deepEqual(requestedIssues, [400, 401])
})

test('weekly issue directory uses upstream names, sorts and deduplicates real issues, and bounds labels', async () => {
  let calls = 0
  const feeds = new HttpFeedProvider(2_000, 600_000, async (input, init) => {
    assert.equal(new URL(String(input)).pathname, '/x/web-interface/popular/series/list')
    assert.equal(new Headers(init?.headers).has('cookie'), false)
    calls += 1
    return jsonResponse({ code: 0, data: { list: [
      { number: 399, name: ' 第399期  11.13 - 11.19 ' },
      { number: 401, name: 'x'.repeat(200) },
      { number: 400 }, { number: 399, name: 'duplicate' },
    ] } })
  }, async () => 'SESSDATA=test-only')
  const first = await feeds.listWeeklyIssues()
  assert.deepEqual(first.issues, [
    { number: 401, name: 'x'.repeat(120) },
    { number: 400, name: '第 400 期' },
    { number: 399, name: '第399期 11.13 - 11.19' },
  ])
  first.issues[0]!.name = 'mutation'
  assert.equal((await feeds.listWeeklyIssues()).issues[0]?.name, 'x'.repeat(120))
  assert.equal(calls, 1)
  await feeds.listWeeklyIssues(true)
  assert.equal(calls, 2)
})

test('empty weekly issue directory is explicit and cannot silently select a fabricated issue', async () => {
  const feeds = new HttpFeedProvider(2_000, 600_000, async () => jsonResponse({ code: 0, data: { list: [] } }))
  assert.deepEqual(await feeds.listWeeklyIssues(), { issues: [] })
  await assert.rejects(feeds.list('weekly', 1, 20), /未返回.*期号/u)
})

test('weekly issue directory rejects invalid shapes, unsafe numbers, excessive lists and upstream failures', async () => {
  for (const payload of [null, {}, { code: 0 }, { code: 0, data: { list: {} } },
    ...[null, {}, { number: 0 }, { number: -1 }, { number: 1.2 }, { number: '400' }, { number: Number.MAX_SAFE_INTEGER + 1 }]
      .map(entry => ({ code: 0, data: { list: [entry] } })),
    { code: 0, data: { list: Array.from({ length: 2001 }, () => ({ number: 1 })) } },
    { code: -352 }, { code: -101 },
  ]) {
    const feeds = new HttpFeedProvider(2_000, 600_000, async () => jsonResponse(payload))
    await assert.rejects(feeds.listWeeklyIssues(), FeedServiceError)
  }
  for (const fetcher of [
    async () => { throw new Error('offline') },
    async () => new Response('down', { status: 503 }),
    async () => new Response('not JSON'),
  ]) {
    const feeds = new HttpFeedProvider(2_000, 600_000, fetcher)
    await assert.rejects(feeds.listWeeklyIssues(), FeedServiceError)
  }
  let calls = 0
  const retried = new HttpFeedProvider(2_000, 600_000, async () => {
    calls += 1
    return jsonResponse(calls === 1 ? { code: -352 } : { code: 0, data: { list: [{ number: 400 }] } })
  })
  await assert.rejects(retried.listWeeklyIssues())
  assert.equal((await retried.listWeeklyIssues()).issues[0]?.number, 400)
  assert.equal(calls, 2)
})

test('explicit weekly issues bypass directory discovery and isolate issue, page, size and latest caches', async () => {
  const calls: string[] = []
  let revision = 0
  let latest = 400
  const feeds = new HttpFeedProvider(2_000, 600_000, async input => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/nav')) return jsonResponse(WBI_NAV)
    if (url.pathname.endsWith('/series/list')) {
      calls.push('issues')
      return jsonResponse({ code: 0, data: { list: [{ number: latest }] } })
    }
    const number = Number(url.searchParams.get('number'))
    calls.push(String(number))
    return jsonResponse({ code: 0, data: { config: { number }, list: Array.from({ length: 25 }, (_, i) => video(number * 1000 + revision * 100 + i)) } })
  })
  const old = await feeds.list('weekly', 1, 20, { weeklyNumber: 399 })
  assert.equal(old.weeklyNumber, 399)
  assert.deepEqual(calls, ['399'])
  const second = await feeds.list('weekly', 2, 20, { weeklyNumber: 399 })
  assert.equal(second.items[0]?.bvid, video(399020).bvid)
  assert.equal((await feeds.list('weekly', 2, 5, { weeklyNumber: 399 })).items[0]?.bvid, video(399005).bvid)
  assert.deepEqual(calls, ['399'])
  const recent = await feeds.list('weekly', 1, 20)
  assert.equal(recent.weeklyNumber, 400)
  await feeds.list('weekly', 1, 20, { weeklyNumber: 400 })
  assert.deepEqual(calls, ['399', 'issues', '400', '400'])
  revision = 1
  const refreshed = await feeds.list('weekly', 1, 20, { weeklyNumber: 399, refresh: true })
  assert.equal(refreshed.items[0]?.bvid, video(399100).bvid)
  assert.equal((await feeds.list('weekly', 2, 20, { weeklyNumber: 399 })).items[0]?.bvid, video(399120).bvid)
  assert.equal((await feeds.list('weekly', 1, 20, { weeklyNumber: 400 })).cached, true)
  assert.deepEqual((await feeds.list('weekly', 1, 20)).items, recent.items)
  latest = 401
  assert.equal((await feeds.list('weekly', 1, 20, { refresh: true })).weeklyNumber, 401)
  assert.equal((await feeds.list('weekly', 1, 20, { weeklyNumber: 399 })).cached, true)
  assert.equal((await feeds.list('weekly', 1, 20, { weeklyNumber: 400 })).cached, true)
  assert.deepEqual(calls, ['399', 'issues', '400', '400', '399', 'issues', '401'])
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

test('refresh supersedes in-flight weekly pages without stale collection or page cache writes', async () => {
  const blocked = deferred<Response>()
  const entered = deferred<void>()
  let calls = 0
  const feeds = new HttpFeedProvider(2_000, 600_000, async input => {
    if (String(input).includes('/nav')) return jsonResponse(WBI_NAV)
    calls += 1
    if (calls === 1) { entered.resolve(); return blocked.promise }
    return jsonResponse({ code: 0, data: { config: { number: 399 }, list: Array.from({ length: 25 }, (_, i) => video(i + 100)) } })
  })
  const oldFirst = feeds.list('weekly', 1, 20, { weeklyNumber: 399 })
  const oldSecond = feeds.list('weekly', 2, 20, { weeklyNumber: 399 })
  await entered.promise
  const refreshed = await feeds.list('weekly', 1, 20, { weeklyNumber: 399, refresh: true })
  assert.equal(refreshed.items[0]?.bvid, video(100).bvid)
  blocked.resolve(jsonResponse({ code: 0, data: { list: Array.from({ length: 25 }, (_, i) => video(i)) } }))
  assert.equal((await oldFirst).items[0]?.bvid, video(0).bvid)
  assert.equal((await oldSecond).items[0]?.bvid, video(20).bvid)
  assert.equal((await feeds.list('weekly', 1, 20, { weeklyNumber: 399 })).items[0]?.bvid, video(100).bvid)
  assert.equal((await feeds.list('weekly', 2, 20, { weeklyNumber: 399 })).items[0]?.bvid, video(120).bvid)
  assert.equal(calls, 2)
})

test('latest issue discovery refresh cannot be overwritten by a late older directory response', async () => {
  const blocked = deferred<Response>()
  const entered = deferred<void>()
  let listCalls = 0
  const feeds = new HttpFeedProvider(2_000, 600_000, async input => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/nav')) return jsonResponse(WBI_NAV)
    if (url.pathname.endsWith('/series/list')) {
      listCalls += 1
      if (listCalls === 1) { entered.resolve(); return blocked.promise }
      return jsonResponse({ code: 0, data: { list: [{ number: 401 }] } })
    }
    const number = Number(url.searchParams.get('number'))
    return jsonResponse({ code: 0, data: { config: { number }, list: [video(number)] } })
  })
  const old = feeds.list('weekly', 1, 20)
  await entered.promise
  const directory = feeds.listWeeklyIssues()
  assert.equal((await feeds.list('weekly', 1, 20, { refresh: true })).weeklyNumber, 401)
  blocked.resolve(jsonResponse({ code: 0, data: { list: [{ number: 400 }] } }))
  assert.equal((await old).weeklyNumber, 400)
  assert.equal((await directory).issues[0]?.number, 400)
  assert.equal((await feeds.listWeeklyIssues()).issues[0]?.number, 401)
  assert.equal((await feeds.list('weekly', 1, 20)).weeklyNumber, 401)
  assert.equal(listCalls, 2)
})

test('explicit weekly in-flight requests isolate accounts and issue numbers', async () => {
  let cookie = 'SESSDATA=first'
  const entered = deferred<void>()
  const blocked = deferred<Response>()
  const calls: string[] = []
  const feeds = new HttpFeedProvider(2_000, 600_000, async (input, init) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/nav')) return jsonResponse(WBI_NAV)
    const identity = new Headers(init?.headers).get('cookie')
    const number = url.searchParams.get('number')
    calls.push(`${identity}:${number}`)
    if (identity === 'SESSDATA=first' && number === '399') { entered.resolve(); return blocked.promise }
    return jsonResponse({ code: 0, data: { list: [video(Number(number))] } })
  }, async () => cookie)
  const first = feeds.list('weekly', 1, 20, { weeklyNumber: 399 })
  await entered.promise
  await feeds.list('weekly', 1, 20, { weeklyNumber: 400 })
  cookie = 'SESSDATA=second'
  await feeds.list('weekly', 1, 20, { weeklyNumber: 399, refresh: true })
  blocked.resolve(jsonResponse({ code: 0, data: { list: [video(1)] } }))
  await first
  assert.equal((await feeds.list('weekly', 1, 20, { weeklyNumber: 399 })).items[0]?.bvid, video(399).bvid)
  cookie = 'SESSDATA=first'
  assert.equal((await feeds.list('weekly', 1, 20, { weeklyNumber: 399 })).items[0]?.bvid, video(1).bvid)
  assert.deepEqual(calls, ['SESSDATA=first:399', 'SESSDATA=first:400', 'SESSDATA=second:399'])
})

test('weekly issue mismatches and invalid collections fail and are not cached', async () => {
  for (const data of [{ config: { number: 400 }, list: [video(1)] }, { config: { number: '399' }, list: [] }, {}, { list: {} }]) {
    let calls = 0
    const feeds = new HttpFeedProvider(2_000, 600_000, async input => {
      if (String(input).includes('/nav')) return jsonResponse(WBI_NAV)
      calls += 1
      return jsonResponse({ code: 0, data: calls === 1 ? data : { config: { number: 399 }, list: [] } })
    })
    await assert.rejects(feeds.list('weekly', 1, 20, { weeklyNumber: 399 }), FeedServiceError)
    assert.equal((await feeds.list('weekly', 1, 20, { weeklyNumber: 399 })).weeklyNumber, 399)
    assert.equal(calls, 2)
  }
})

test('weekly HTTP contract uses Bearer auth and forwards selected issue and refresh', async () => {
  const feeds: FeedProvider = {
    enabled: true,
    async listWeeklyIssues(refresh) {
      return { issues: [{ number: refresh ? 401 : 400, name: '第400期 11.20 - 11.26' }] }
    },
    async list(source, page, size, options) {
      assert.equal(options?.weeklyNumber, 399)
      assert.equal(options?.refresh, true)
      return { source, page, size, weeklyNumber: 399, items: [], hasMore: false, cached: false, retrievedAt: '' }
    },
  }
  await withServer(async baseUrl => {
    const path = `${baseUrl}/v1/feeds/weekly/issues`
    assert.equal((await fetch(path)).status, 401)
    assert.equal((await fetch(`${path}?token=${config.token}`)).status, 401)
    const crypto = await import('node:crypto')
    const session = crypto.createHash('sha256').update(`bongostock-watchlist:${config.token}`).digest('hex')
    assert.equal((await fetch(path, { headers: { Cookie: `bs_session=${session}` } })).status, 401)
    const issues = await fetch(path, { headers: auth() })
    assert.equal(issues.status, 200)
    assert.equal(issues.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await issues.json(), { issues: [{ number: 400, name: '第400期 11.20 - 11.26' }] })
    assert.equal((await (await fetch(`${path}?refresh=1`, { headers: auth() })).json() as { issues: Array<{ number: number }> }).issues[0]?.number, 401)
    for (const query of ['refresh=bad', 'refresh=1&refresh=0', 'weeklyNumber=399']) {
      assert.equal((await fetch(`${path}?${query}`, { headers: auth() })).status, 400)
    }
    const page = await fetch(`${baseUrl}/v1/feeds?source=weekly&weeklyNumber=399&refresh=1`, { headers: auth() })
    assert.equal(page.status, 200)
    assert.equal((await page.json() as { weeklyNumber: number }).weeklyNumber, 399)
  }, { feeds })
  await withServer(async baseUrl => {
    assert.equal((await fetch(`${baseUrl}/v1/feeds/weekly/issues`, { headers: auth() })).status, 501)
  })
})

test('weekly HTTP rejects malformed, duplicate and non-weekly issue selectors before fetching', async () => {
  const feeds: FeedProvider = { enabled: true, async list() { throw new Error('must not fetch') } }
  await withServer(async baseUrl => {
    for (const value of ['', '0', '-1', '1.5', '1e2', '0x10', '01', ' 1', 'NaN', '9007199254740992', '99999999999999999']) {
      assert.equal((await fetch(`${baseUrl}/v1/feeds?source=weekly&weeklyNumber=${encodeURIComponent(value)}`, { headers: auth() })).status, 400, value)
    }
    for (const source of ['bili', 'v2ex', 'rank', 'rcmd', 'dynamic']) {
      assert.equal((await fetch(`${baseUrl}/v1/feeds?source=${source}&weeklyNumber=399`, { headers: auth() })).status, 400)
    }
    assert.equal((await fetch(`${baseUrl}/v1/feeds?source=weekly&weeklyNumber=399&weeklyNumber=400`, { headers: auth() })).status, 400)
  }, { feeds })
})

test('weekly HTTP surfaces upstream failures instead of a success-shaped empty directory', async () => {
  const feeds = new HttpFeedProvider(2_000, 600_000, async () => jsonResponse({ code: -352 }))
  await withServer(async baseUrl => {
    const response = await fetch(`${baseUrl}/v1/feeds/weekly/issues`, { headers: auth() })
    assert.equal(response.status, 502)
    assert.match((await response.json() as { error: string }).error, /-352/u)
  }, { feeds })
})

test('rank fallback is explicitly labelled instead of claiming popular videos are rankings', async () => {
  const feeds = new HttpFeedProvider(2_000, 600_000, async input => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/nav')) return jsonResponse(WBI_NAV)
    if (url.pathname.endsWith('/ranking/v2')) return jsonResponse({ code: -352, message: 'blocked' })
    return jsonResponse({ code: 0, data: { list: [video(1)] } })
  })
  const page = await feeds.list('rank', 1, 20)
  assert.equal(page.source, 'rank')
  assert.equal(page.fallbackSource, 'bili')
  assert.equal(page.weeklyNumber, undefined)
  assert.match(page.notice ?? '', /当前显示热门/u)
  assert.equal(page.items[0]?.source, 'bili')
})

test('followed videos use the upstream offset and do not fetch every video metadata eagerly', async () => {
  const offsets: Array<string | null> = []
  const feeds = new HttpFeedProvider(2_000, 600_000, async (input, init) => {
    const url = new URL(String(input))
    assert.equal(url.pathname, '/x/polymer/web-dynamic/v1/feed/all')
    assert.equal(url.searchParams.has('page'), false)
    assert.equal(new Headers(init?.headers).get('cookie'), 'SESSDATA=unit-account')
    offsets.push(url.searchParams.get('offset'))
    return jsonResponse({
      code: 0,
      data: {
        has_more: true, offset: 'next-page-1',
        items: [{ modules: {
          module_author: { name: 'UP主', pub_ts: 1_795_510_073 },
          module_dynamic: { major: { archive: { bvid: BVID, title: '关注视频', cover: 'https://i0.hdslb.com/cover.jpg', duration_text: '01:02', stat: { play: '1.2万' } } } },
        } }],
      },
    })
  }, async () => 'SESSDATA=unit-account')
  const first = await feeds.list('dynamic', 1, 20)
  assert.equal(first.nextCursor, 'next-page-1')
  assert.equal(first.hasMore, true)
  assert.equal(first.items[0]?.cid, undefined)
  assert.equal(first.items[0]?.durationSec, 62)
  assert.equal(first.items[0]?.stat, '1.2万播放')
  const second = await feeds.list('dynamic', 2, 20, { cursor: first.nextCursor })
  assert.equal(second.hasMore, false)
  assert.deepEqual(offsets, [null, 'next-page-1'])
})

test('followed videos report an actionable login error rather than an empty feed', async () => {
  const feeds = new HttpFeedProvider(2_000, 600_000)
  await assert.rejects(feeds.list('dynamic', 1, 20), /请先.*扫码登录/u)
})

test('stream resolves a missing cid on demand and never sends account cookies to the CDN', async () => {
  let viewCalls = 0
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    if (url.hostname === 'api.bilibili.com') {
      assert.equal(new Headers(init?.headers).get('cookie'), 'SESSDATA=unit-account')
      if (url.pathname.endsWith('/pagelist')) {
        viewCalls += 1
        return jsonResponse({ code: 0, data: [{ cid: CID }] })
      }
      assert.equal(url.searchParams.get('cid'), String(CID))
      assert.equal(url.searchParams.get('platform'), 'html5')
      return jsonResponse({ code: 0, data: { durl: [{ url: 'https://cdn.example.com/video.mp4' }] } })
    }
    assert.equal(new Headers(init?.headers).has('cookie'), false)
    return new Response(bodyOf(Buffer.from('video')), { headers: { 'Content-Type': 'video/mp4' } })
  }
  const media = new BiliMediaProvider(2_000, 1_800_000, 1_800_000, fetcher, async () => 'SESSDATA=unit-account')
  const first = await media.openStream(BVID, undefined, 16)
  for await (const _ of first.body!) { /* consume */ }
  const second = await media.openStream(BVID, undefined, 16)
  for await (const _ of second.body!) { /* consume */ }
  assert.equal(viewCalls, 1)
})

test('forwards cursor and refresh to the provider and rejects malformed cursors', async () => {
  const feeds: FeedProvider = {
    enabled: true,
    async list(source, page, size, options) {
      assert.equal(options?.cursor, 'next-1')
      assert.equal(options?.refresh, true)
      return { items: [], source, page, size, hasMore: false, cached: false, retrievedAt: '' }
    },
  }
  await withServer(async baseUrl => {
    const ok = await fetch(`${baseUrl}/v1/feeds?source=dynamic&cursor=next-1&refresh=1`, { headers: auth() })
    assert.equal(ok.status, 200)
    const bad = await fetch(`${baseUrl}/v1/feeds?source=dynamic&cursor=%0Ainvalid`, { headers: auth() })
    assert.equal(bad.status, 400)
  }, { feeds })
})

test('Bili account routes require Bearer auth and support generating, polling, status and logout', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bongostock-bili-routes-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const biliAuth = new BiliAuthService(join(dir, 'session.json'), {
    fetcher: async input => String(input).endsWith('/generate')
      ? jsonResponse({ code: 0, data: { qrcode_key: 'unit-key', url: 'https://account.bilibili.com/unit-test' } })
      : jsonResponse({ code: 0, data: { code: 86101 } }),
  })
  await withServer(async baseUrl => {
    assert.equal((await fetch(`${baseUrl}/v1/bili/qrcode`)).status, 401)
    assert.equal((await fetch(`${baseUrl}/v1/bili/qrcode?token=${config.token}`)).status, 401)
    const generated = await fetch(`${baseUrl}/v1/bili/qrcode`, { headers: auth() })
    assert.equal(generated.status, 200)
    assert.equal(((await generated.json()) as { key: string }).key, 'unit-key')
    const poll = await fetch(`${baseUrl}/v1/bili/qrcode/poll?key=unit-key`, { headers: auth() })
    assert.deepEqual(await poll.json(), { status: 'waiting' })
    assert.equal((await fetch(`${baseUrl}/v1/bili/qrcode/poll?key=%0Abad`, { headers: auth() })).status, 400)
    assert.deepEqual(await (await fetch(`${baseUrl}/v1/bili/status`, { headers: auth() })).json(), { logged: false })
    assert.deepEqual(await (await fetch(`${baseUrl}/v1/bili/session`, { method: 'DELETE', headers: auth() })).json(), { ok: true })
  }, { biliAuth })
})

test('video info requires Bearer, validates the video and returns display metadata only', async () => {
  const title = '完整标题'.repeat(40)
  let calls = 0
  const media = new BiliMediaProvider(2_000, 0, 0, async (input, init) => {
    calls++
    const url = new URL(String(input))
    assert.equal(url.pathname, '/x/web-interface/view')
    assert.equal(url.searchParams.get('bvid'), BVID)
    assert.equal(new Headers(init?.headers).get('cookie'), 'fixture=account')
    return jsonResponse({ code: 0, data: {
      bvid: BVID, title, desc: ' 第一行\n第二行 ', pubdate: 1_700_000_000,
      owner: { name: '作者', mid: 101 }, pic: 'https://example.org/cover.jpg', unrelated: 'private',
    } })
  }, async () => 'fixture=account')
  await withServer(async baseUrl => {
    const url = `${baseUrl}/v1/bili/info?bvid=${BVID}`
    assert.equal((await fetch(url)).status, 401)
    assert.equal((await fetch(`${url}&token=${config.token}`)).status, 401)
    assert.equal((await fetch(`${baseUrl}/v1/bili/info?bvid=wrong`, { headers: auth() })).status, 400)
    assert.equal(calls, 0)
    const response = await fetch(url, { headers: auth() })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      bvid: BVID, title, author: '作者', description: '第一行\n第二行', publishedAt: '2023-11-14T22:13:20.000Z',
    })
    assert.equal(calls, 1)
  }, { media })
})

test('video info omits missing fields and rejects mismatched or unavailable videos', async () => {
  const read = (data: unknown) => new BiliMediaProvider(2_000, 0, 0, async () => jsonResponse({ code: 0, data })).getVideoInfo(BVID)
  assert.deepEqual(await read({ bvid: BVID, title: '演示', desc: '-', pubdate: 0 }), {
    bvid: BVID, title: '演示', description: '',
  })
  await assert.rejects(read({ bvid: 'BV0000000001', title: '其他视频' }), /编号不匹配/u)
  await assert.rejects(read(null), /信息无效/u)
  await withServer(async baseUrl => {
    assert.equal((await fetch(`${baseUrl}/v1/bili/info?bvid=${BVID}`, { headers: auth() })).status, 501)
  })
})

test('lists and caches all video parts by account without leaking upstream fields', async () => {
  let calls = 0
  let cookie = 'SESSDATA=first'
  const media = new BiliMediaProvider(2_000, 1_800_000, 1_800_000, async (input, init) => {
    calls += 1
    assert.match(String(input), /\/x\/player\/pagelist/u)
    assert.equal(new Headers(init?.headers).get('cookie'), cookie)
    return jsonResponse({ code: 0, data: [
      { cid: CID + 1, page: 2, part: '第二 P', duration: 7200, url: 'must-not-leak' },
      { cid: CID, page: 1, part: '第一 P', duration: 300 },
    ] })
  }, async () => cookie)
  const first = await media.getParts(BVID)
  assert.deepEqual(first, { bvid: BVID, parts: [
    { cid: CID, page: 1, title: '第一 P', durationSec: 300 },
    { cid: CID + 1, page: 2, title: '第二 P', durationSec: 7200 },
  ] })
  first.parts[0]!.title = 'mutated'
  assert.equal((await media.getParts(BVID)).parts[0]!.title, '第一 P')
  assert.equal(calls, 1)
  cookie = 'SESSDATA=second'
  await media.getParts(BVID)
  assert.equal(calls, 2)
})

test('rejects invalid or missing part metadata', async () => {
  for (const data of [[], [{ cid: 0 }], [{ cid: CID, duration: -1 }], [{ cid: CID }, { cid: CID }]]) {
    const media = new BiliMediaProvider(2_000, 1_800_000, 1_800_000, async () => jsonResponse({ code: 0, data }))
    await assert.rejects(media.getParts(BVID), /选集/u)
  }
  const denied = new BiliMediaProvider(2_000, 1_800_000, 1_800_000, async () => jsonResponse({ code: -352, message: 'blocked' }))
  await assert.rejects(denied.getParts(BVID), /-352/u)
})

test('parts metadata accepts Bearer only, validates bvid, and reports unavailable upstream', async () => {
  const media: MediaProvider = {
    enabled: true,
    rememberCover() {},
    async getParts(bvid) { return { bvid, parts: [{ cid: CID, page: 1, title: 'P1', durationSec: 2 }] } },
    async openStream() { throw new Error('unused') },
    async openCover() { throw new Error('unused') },
  }
  await withServer(async baseUrl => {
    assert.equal((await fetch(`${baseUrl}/v1/bili/parts?bvid=${BVID}`)).status, 401)
    assert.equal((await fetch(`${baseUrl}/v1/bili/parts?bvid=${BVID}&token=${config.token}`)).status, 401)
    const crypto = await import('node:crypto')
    const session = crypto.createHash('sha256').update(`bongostock-watchlist:${config.token}`).digest('hex')
    assert.equal((await fetch(`${baseUrl}/v1/bili/parts?bvid=${BVID}`, { headers: { Cookie: `bs_session=${session}` } })).status, 401)
    assert.equal((await fetch(`${baseUrl}/v1/bili/parts?bvid=bad`, { headers: auth() })).status, 400)
    const response = await fetch(`${baseUrl}/v1/bili/parts?bvid=${BVID}`, { headers: auth() })
    assert.equal(response.status, 200)
    assert.equal((await response.json() as { parts: unknown[] }).parts.length, 1)
  }, { media })
  await withServer(async baseUrl => {
    assert.equal((await fetch(`${baseUrl}/v1/bili/parts?bvid=${BVID}`, { headers: auth() })).status, 501)
  })
})

test('different parts resolve different playback URLs and preserve Range requests', async () => {
  const resolved: number[] = []
  const ranges: string[] = []
  const media = new BiliMediaProvider(2_000, 1_800_000, 1_800_000, async (input, init) => {
    const url = new URL(String(input))
    if (url.pathname.includes('/playurl')) {
      const cid = Number(url.searchParams.get('cid'))
      resolved.push(cid)
      return jsonResponse({ code: 0, data: { durl: [{ url: `https://cdn.example.com/${cid}.mp4` }] } })
    }
    ranges.push(new Headers(init?.headers).get('range') ?? '')
    return new Response('part', { status: 206, headers: { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes 10-13/100' } })
  })
  for (const cid of [CID, CID + 1, CID]) {
    const stream = await media.openStream(BVID, cid, 16, 'bytes=10-13')
    for await (const _ of stream.body!) { /* consume */ }
  }
  assert.deepEqual(resolved, [CID, CID + 1])
  assert.deepEqual(ranges, ['bytes=10-13', 'bytes=10-13', 'bytes=10-13'])
})

test('does not silently truncate a part with multiple media segments', async () => {
  const media = new BiliMediaProvider(2_000, 1_800_000, 1_800_000, async () => jsonResponse({
    code: 0, data: { durl: [{ url: 'https://cdn.example.com/1.mp4' }, { url: 'https://cdn.example.com/2.mp4' }] },
  }))
  await assert.rejects(media.openStream(BVID, CID, 16), /多个媒体分段/u)
})

test('rejects malformed media parameters and unconfigured providers', async () => {
  await withServer(async baseUrl => {
    // 未注入 provider 时必须明确返回 501，而不是 404。
    const unavailable = await fetch(`${baseUrl}/v1/feeds`, { headers: auth() })
    assert.equal(unavailable.status, 501)

    const noMedia = await fetch(`${baseUrl}/v1/media/stream?bvid=${BVID}&cid=${CID}`, { headers: auth() })
    assert.equal(noMedia.status, 501)
  })

  const media: MediaProvider = {
    enabled: true,
    rememberCover() {},
    async getParts(bvid) {
      return { bvid, parts: [{ cid: CID, page: 1, title: '第一 P', durationSec: 120 }] }
    },
    async openStream() {
      throw new Error('上游地址必须由服务端自己拼，不能接受任意 URL')
    },
    async openCover() {
      throw new Error('不该走到这里')
    },
  }

  await withServer(async baseUrl => {
    const badBvid = await fetch(`${baseUrl}/v1/media/stream?bvid=../etc/passwd&cid=${CID}`, { headers: auth() })
    assert.equal(badBvid.status, 400)

    const badCid = await fetch(`${baseUrl}/v1/media/stream?bvid=${BVID}&cid=abc`, { headers: auth() })
    assert.equal(badCid.status, 400)

    const badQuality = await fetch(`${baseUrl}/v1/media/stream?bvid=${BVID}&cid=${CID}&qn=1080`, { headers: auth() })
    assert.equal(badQuality.status, 400)
  }, { media })
})
