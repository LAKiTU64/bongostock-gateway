import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'

import type { GatewayConfig } from '../src/config.js'
import { BiliAuthService } from '../src/providers/biliAuth.js'
import { HttpFeedProvider } from '../src/providers/feeds.js'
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
  const server = createGatewayServer(config, provider, undefined, undefined, extra?.feeds, extra?.media, extra?.biliAuth)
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
  assert.notEqual(second.items[0]?.id, first.items[0]?.id)
  assert.equal(listCalls, 1)
})

test('refreshing a weekly collection invalidates previously cached later pages', async () => {
  let revision = 0
  const feeds = new HttpFeedProvider(2_000, 600_000, async input => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/nav')) return jsonResponse(WBI_NAV)
    if (url.pathname.endsWith('/series/list')) return jsonResponse({ code: 0, data: { list: [{ number: 400 + revision }] } })
    return jsonResponse({ code: 0, data: { list: Array.from({ length: 25 }, (_, i) => video(i + revision * 100)) } })
  })
  await feeds.list('weekly', 1, 20)
  const oldSecond = await feeds.list('weekly', 2, 20)
  revision = 1
  await feeds.list('weekly', 1, 20, { refresh: true })
  const second = await feeds.list('weekly', 2, 20)
  assert.equal(second.cached, false)
  assert.notEqual(second.items[0]?.id, oldSecond.items[0]?.id)
  assert.equal(second.items[0]?.bvid, video(120).bvid)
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
