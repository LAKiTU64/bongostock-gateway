import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'

import sharp from 'sharp'

import { loadConfig } from '../src/config.js'
import { parseArticle } from '../src/providers/eastmoneyArticle.js'
import { decodePage, EastmoneyNews } from '../src/providers/eastmoneyNews.js'
import { createGatewayServer } from '../src/server.js'
import type { MarketProvider } from '../src/types.js'

const start = Date.parse('2026-01-05T09:40:00+08:00')
const item = (n: number, title = `测试消息${n}`) => ({
  code: `20260105${String(n).padStart(10, '0')}`, title, showTime: '2026-01-05 09:30:00', summary: null,
})
const focus = (list: unknown[]) => ({ code: '1', data: { list } })
const flash = (fastNewsList: unknown[], sortEnd = '1234567890123456') => ({ code: 1, data: { fastNewsList, sortEnd } })
const stockStory = (n: number) => ({
  Np_dst: 'CMS', Art_Code: item(n).code, Art_Title: item(n).title, Art_ShowTime: item(n).showTime,
})
const securityList = (list: unknown[], page = 1, total = list.length) =>
  ({ code: 1, data: { list, page_index: page, page_size: 20, totle_hits: total } })
const mockFetch = (handler: (url: URL) => Response): typeof fetch => async (url, options) => {
  assert.equal(options?.redirect, 'error')
  assert.equal(new Headers(options?.headers).has('Authorization'), false)
  return handler(new URL(String(url)))
}
const status = (expected: number) => (error: unknown) =>
  !!error && typeof error === 'object' && 'statusCode' in error && error.statusCode === expected

test('headlines keep editorial order, source and original text, not duplicated summary titles', () => {
  const first = { ...item(1, '<b>头条</b>'), summary: '【头条】甲&amp;乙　上市', mediaName: ' 测试报 ' }
  const second = { ...item(2), showTime: '2026-01-05 09:35:22' }
  const { items, next } = decodePage('focus', focus([first, second, null, { ...first, code: 'http://invalid' }]), '')
  assert.equal(next, '')
  assert.deepEqual(items.map(s => s.id), [first.code, second.code])
  assert.deepEqual(items[0], {
    id: first.code, title: '头条', source: '测试报', summary: '甲&乙 上市', codes: [], publishedAt: '2026-01-05T09:30:00+08:00',
  })
  const leads = decodePage('focus', focus([
    { ...item(3, '某公司公布年度报告及股东分红方案'), summary: '【某公司公布年度报告】本周发布。' },
    { ...item(4, '某公司公布年度报告'), summary: '【交易所消息】本周发布。' },
  ]), '')
  assert.deepEqual(leads.items.map(s => s.summary), ['本周发布。', '【交易所消息】本周发布。'])
  assert.throws(() => decodePage('focus', focus([]), ''))
  assert.throws(() => decodePage('live', { code: '0', data: flash([first]).data }, ''))
  assert.throws(() => decodePage('global', flash([{ ...first, showTime: '昨天' }]), ''))
  assert.deepEqual(decodePage('global', flash([]), '1234567890123456'), { items: [], next: '' })
})

test('headlines use multiple editorial columns in one request; uncategorised rows stay in the feed', async () => {
  let queries = 0
  const news = new EastmoneyNews(3000, mockFetch(url => {
    queries++
    assert.equal(url.searchParams.get('column'), '353')
    assert.ok(url.searchParams.get('fields')?.split(',').includes('columns'))
    return Response.json(focus([
      { ...item(1), columns: [353, 351, 354, 351, 440] },
      { ...item(2), columns: [353, 77777] },
      { ...item(3), columns: [350, 355, 407, 408] },
      { ...item(4), columns: '351' },
      { ...item(1), columns: [353, 355] },
    ]))
  }))
  const rows = (await news.feed('headlines')).items
  assert.equal(queries, 1)
  assert.equal(rows.length, 4)
  assert.deepEqual(rows.map(row => row.topics), [
    ['companies', 'international', 'industry'], undefined,
    ['market', 'sectors', 'domestic', 'industry'], undefined,
  ])
  assert.equal(decodePage('live', flash([{ ...item(1), columns: [354] }]), '').items[0]?.topics, undefined)
})

test('stock pages accept only dated CMS rows, without following publisher-provided URLs', () => {
  const source = { code: 'SZ002428' }
  const row = { ...stockStory(1), Art_Title: '<b>新材料</b>公司成立', Art_Url: 'http://example.test/wrong' }
  const payload = securityList([
    row, { ...stockStory(2), Np_dst: 'CFH' }, null,
    { ...stockStory(3), Art_ShowTime: '上午' }, { ...stockStory(4), Art_Code: 123 },
  ])
  assert.deepEqual(decodePage(source, payload, ''), {
    items: [{ id: row.Art_Code, title: '新材料公司成立', codes: [source.code], source: '东方财富',
      publishedAt: '2026-01-05T09:30:00+08:00', summary: '' }],
    next: '',
  })
  assert.throws(() => decodePage(source, payload, '2'))
  assert.throws(() => decodePage(source, securityList([{}]), ''))
  assert.throws(() => decodePage(source, { code: 0, data: payload.data }, ''))
  assert.deepEqual(decodePage(source, securityList([]), ''), { items: [], next: '' })
})

test('stock feed pages independently per exchange and code, deduplicates overlaps and admits only known articles', async () => {
  let now = start
  const calls: string[] = []
  const news = new EastmoneyNews(3000, mockFetch(url => {
    if (url.hostname === 'finance.eastmoney.com') {
      assert.equal(url.pathname, `/a/${item(23).code}.html`)
      return new Response(html)
    }
    assert.equal(url.origin + url.pathname, 'https://np-listapi.eastmoney.com/comm/web/getListInfo')
    const params = url.searchParams
    assert.equal(params.get('cfh'), '0')
    assert.equal(params.get('type'), '1')
    assert.equal(params.get('pageSize'), '20')
    const code = params.get('mTypeAndCode')
    const page = Number(params.get('pageIndex'))
    calls.push(`${code}:${page}`)
    if (code === '1.000001') return Response.json(securityList([stockStory(91)]))
    if (page === 1) return Response.json(securityList(Array.from({ length: 20 }, (_, i) => stockStory(i)), 1, 40))
    return Response.json(securityList(Array.from({ length: 20 }, (_, i) =>
      ({ ...stockStory(i + 19), Art_ShowTime: i ? '2025-12-20 10:10:00' : item(19).showTime })), page, 40))
  }), () => now)
  await assert.rejects(news.security('ZZ000001'), status(400))
  const [a, b] = await Promise.all([news.security('SZ000001'), news.security('SZ000001')])
  assert.deepEqual(a, b)
  assert.equal(a.items.length, 20)
  assert.equal(a.more, '2')
  assert.equal(a.items[0]?.codes[0], 'SZ000001')
  await assert.rejects(news.article(item(23).code), status(404))
  now += 500
  const sh = await news.security('SH000001', a.more)
  assert.equal(sh.items[0]?.codes[0], 'SH000001')
  assert.equal(sh.more, '')
  now += 500
  assert.deepEqual(await news.security('SZ000001', '999'), a)
  const next = await news.security('SZ000001', a.more)
  assert.equal(next.items.length, 39)
  assert.equal(next.more, '')
  assert.deepEqual(next.items.slice(0, 20), a.items)
  assert.deepEqual(await news.security('SH000001'), sh)
  assert.equal((await news.article(item(23).code)).source, '测试报')
  assert.deepEqual(calls, ['0.000001:1', '1.000001:1', '0.000001:2'])
})

test('empty security pages are cached; failures preserve a recent edition but do not claim there are no stories', async () => {
  let now = start
  let calls = 0
  const news = new EastmoneyNews(3000, mockFetch(() => {
    calls++
    if (calls === 1) return Response.json(securityList([]))
    if (calls === 2) return Response.json(securityList([stockStory(1)]))
    return new Response('busy', { status: 429 })
  }), () => now)
  const empty = await news.security('SZ159593')
  assert.deepEqual(empty.items, [])
  assert.equal(empty.status, 'ok')
  now += 119_999
  assert.deepEqual(await news.security('SZ159593'), empty)
  now++
  const fresh = await news.security('SZ159593')
  assert.equal(fresh.items.length, 1)
  now += 120_000
  assert.deepEqual(await news.security('SZ159593'), { ...fresh, status: 'stale' })
  now += 500
  await assert.rejects(news.security('SH000001'), status(503))
  await assert.rejects(news.feed('headlines'), status(503))
  assert.equal(calls, 3)
  now += 86_400_000
  await assert.rejects(news.security('SZ159593'), status(503))
})

test('wire merges IDs and same-day headlines, unions explicit tags and sorts by time', async () => {
  let calls = 0
  const news = new EastmoneyNews(3000, mockFetch((url) => {
    calls++
    if (url.pathname.endsWith('getFastNewsZhibo')) {
      assert.equal(url.searchParams.has('fastColumn'), false)
      return Response.json(flash([
        { ...item(1, '公司 A 上市'), stockList: ['0.301047', '90.BK1234', '116.123456'] },
        item(2, '【盘面】新消息'),
      ]))
    }
    assert.equal(url.searchParams.get('fastColumn'), '102')
    return Response.json(flash([
      { ...item(1, '公司A上市'), summary: '完整摘要', stockList: ['1.605255', '0.301047'] },
      { ...item(4, '公司Ａ上市'), stockList: ['0.002045'] },
      { ...item(3, '公司Ａ上市'), showTime: '2026-01-04 15:00:00' },
      { ...item(5), showTime: '2026-01-05 09:31:00' },
    ]))
  }))
  const [a, b] = await Promise.all([news.feed('wire'), news.feed('wire')])
  assert.deepEqual(a, b)
  assert.equal(calls, 2)
  assert.equal(a.status, 'ok')
  assert.deepEqual(a.items.map(row => row.id), [5, 1, 2, 3].map(i => item(i).code))
  assert.equal(a.items[1]?.summary, '完整摘要')
  assert.deepEqual(a.items[1]?.codes, ['SZ301047', 'SH605255', 'SZ002045'])
  assert.equal(a.items[2]?.title, '盘面')
  assert.equal(a.items[2]?.summary, '新消息')
  await news.feed('wire')
  assert.equal(calls, 2)
})

test('cache refreshes once at TTL, backs off on 429 and expires stale entries', async () => {
  let now = start
  let calls = 0
  const news = new EastmoneyNews(3000, mockFetch(url => {
    assert.equal(url.searchParams.get('column'), '353')
    calls++
    if (calls === 1) return Response.json(focus([item(1)]))
    if (calls === 2) return new Response(null, { status: 429, headers: { 'Retry-After': '900' } })
    return new Response('<title>安全验证</title>')
  }), () => now)
  const initial = await news.feed('headlines')
  now += 599_999
  assert.deepEqual(await news.feed('headlines'), initial)
  assert.equal(calls, 1)
  now++
  const failed = await news.feed('headlines')
  assert.deepEqual(failed, { ...initial, status: 'stale' })
  now += 600_000
  assert.deepEqual(await news.feed('headlines'), failed)
  assert.equal(calls, 2)
  now += 300_000
  assert.equal((await news.feed('headlines')).status, 'stale')
  now += 100_000
  await news.feed('headlines')
  assert.equal(calls, 3)
  now = start + 86_400_000
  await assert.rejects(news.feed('headlines'), status(503))
})

test('one unavailable wire channel keeps its peer; malformed refresh never erases a good snapshot', async () => {
  let now = start
  const news = new EastmoneyNews(3000, mockFetch(url => {
    if (url.pathname.endsWith('Zhibo') && now === start) return Response.json(flash([item(1)]))
    if (now === start + 120_000) return Response.json(flash([]))
    if (now >= start + 240_000) return Response.json(flash([item(2)]))
    return new Response('broken')
  }), () => now)
  const first = await news.feed('wire')
  assert.equal(first.status, 'partial')
  assert.equal(first.items.length, 1)
  now += 120_000
  assert.deepEqual(await news.feed('wire'), { ...first, status: 'stale' })
  now += 120_000
  const fresh = await news.feed('wire')
  assert.equal(fresh.status, 'ok')
  assert.deepEqual(fresh.items.map(x => x.id), [item(2).code])
})

test('an expired wire channel cannot keep its cursor or block pagination on the other channel', async () => {
  let now = start
  const pages: string[] = []
  const news = new EastmoneyNews(3000, mockFetch(url => {
    const live = url.pathname.endsWith('Zhibo')
    const cursor = url.searchParams.get('sortEnd')
    if (live && now > start) return new Response(null, { status: 503 })
    if (cursor) {
      pages.push(cursor)
      return Response.json(flash([item(200)]))
    }
    return Response.json(flash(Array.from({ length: 50 }, (_, i) => item(i + (live ? 0 : 100))),
      live ? '1111111111111111' : '2222222222222222'))
  }), () => now)
  const initial = await news.feed('wire')
  assert.equal(initial.items.length, 100)
  now += 86_400_000
  const surviving = await news.feed('wire')
  assert.equal(surviving.status, 'partial')
  assert.equal(surviving.items.length, 50)
  assert.equal(surviving.more, '_2222222222222222')
  await assert.rejects(news.article(item(0).code), status(404))
  const next = await news.feed('wire', surviving.more)
  assert.equal(next.items.length, 51)
  assert.equal(next.status, 'partial')
  assert.equal(next.more, '')
  assert.deepEqual(pages, ['2222222222222222'])
})

test('403 pauses both wire routes on the same host but not headlines', async () => {
  let now = start
  let wireCalls = 0
  const news = new EastmoneyNews(3000, mockFetch(url => {
    if (url.pathname.endsWith('getNewsByColumns')) return Response.json(focus([item(10)]))
    wireCalls++
    if (url.pathname.endsWith('Zhibo') && now === start) return new Response(null, { status: 403 })
    return Response.json(flash([item(1)]))
  }), () => now)
  assert.equal((await news.feed('wire')).status, 'partial')
  now += 120_000
  assert.equal((await news.feed('wire')).status, 'stale')
  assert.equal(wireCalls, 2)
  assert.equal((await news.feed('headlines')).status, 'ok')
  now += 3_480_000
  assert.equal((await news.feed('wire')).status, 'ok')
  assert.equal(wireCalls, 4)
})

test('a failed page does not discard the first page or bypass the upstream cooldown', async () => {
  let now = start
  let calls = 0
  const news = new EastmoneyNews(3000, mockFetch(url => {
    calls++
    if (url.searchParams.get('page_index') === '1') return Response.json(focus(Array.from({ length: 20 }, (_, i) => item(i))))
    if (calls === 2) return new Response(null, { status: 429 })
    return Response.json(focus([item(30)]))
  }), () => now)
  const first = await news.feed('headlines')
  const failed = await news.feed('headlines', first.more)
  assert.deepEqual(failed, { ...first, status: 'stale' })
  now += 60_000
  assert.deepEqual(await news.feed('headlines', first.more), failed)
  assert.equal(calls, 2)
  now += 240_000
  const recovered = await news.feed('headlines', first.more)
  assert.equal(recovered.status, 'ok')
  assert.equal(recovered.items.length, 21)
  assert.equal(recovered.checkedAt, first.checkedAt)
})

test('cursor is tied to the shared page boundary, not a user-selected upstream page', async () => {
  const pages: string[] = []
  let now = start
  const news = new EastmoneyNews(3000, mockFetch(url => {
    const page = url.searchParams.get('page_index')!
    pages.push(page)
    return Response.json(focus(Array.from({ length: 20 }, (_, i) => item(20 * Number(page) + i))))
  }), () => now)
  const first = await news.feed('headlines')
  assert.equal(first.more, '2')
  assert.deepEqual(await news.feed('headlines', '9999'), first)
  const [second, other] = await Promise.all([news.feed('headlines', '2'), news.feed('headlines', '2')])
  assert.equal(second.items.length, 40)
  assert.deepEqual(other, second)
  assert.deepEqual(await news.feed('headlines', '2'), second)
  await assert.rejects(news.feed('headlines', second.more), status(429))
  now += 3000
  assert.equal((await news.feed('headlines', second.more)).items.length, 60)
  assert.deepEqual(pages, ['1', '2', '3'])
})

test('loading earlier dispatches preserves visible IDs and augments existing stories', async () => {
  const news = new EastmoneyNews(3000, mockFetch(url => {
    const live = url.pathname.endsWith('Zhibo')
    if (url.searchParams.get('sortEnd')) return Response.json(flash(live
      ? [{ ...item(900, '已有的消息'), stockList: ['1.600000'] }, item(901)]
      : []))
    return Response.json(flash(Array.from({ length: 50 }, (_, i) => {
      if (!live && !i) return { ...item(800, '已有的消息'), summary: '有用的信息' }
      return item(i + (live ? 0 : 100))
    })))
  }))
  const initial = await news.feed('wire')
  const next = await news.feed('wire', initial.more)
  assert.equal(next.items.length, 101)
  assert.ok(initial.items.every(item => next.items.some(x => x.id === item.id)))
  const linked = next.items.find(x => x.id === item(800).code)
  assert.equal(linked?.summary, '有用的信息')
  assert.deepEqual(linked?.codes, ['SH600000'])
  assert.equal(next.more, '')
})

const picture = 'https://np-newspic.dfcfw.com/download/D123456_w500h400.jpg'
const html = `<div id="ContentBody"><p> 开盘 <strong>涨幅</strong>达</p><p>0.43%。</p>
  <h3>小标题</h3><p><a href="javascript:alert(1)">市场</a> &amp; 公司<br>另一段</p>
  <script>bad()</script><style>bad</style><p hidden>bad</p><p style="display:none">bad</p>
  <center><img src="${picture}" alt="文档图片" /></center>
  <img src="http://127.0.0.1/" /><img src="https://np-newspic.dfcfw.com/download/../bad.png" />
  <a href="/wapad/x"><img src="${picture}"></a>
  <p class="em_media">（文章来源：<span>测试报</span>）</p><p>不属于正文</p></div>`

test('article returns structured text, correct attribution and only allowlisted editorial images', () => {
  assert.deepEqual(parseArticle(html), {
    source: '测试报',
    blocks: [
      { kind: 'paragraph', text: '开盘 涨幅达0.43%。', emphasis: [[3, 5]] },
      { kind: 'heading', text: '小标题' },
      { kind: 'paragraph', text: '市场 & 公司' },
      { kind: 'paragraph', text: '另一段' },
      { kind: 'image', src: picture, alt: '' },
    ],
  })
  assert.equal(parseArticle('<div class="infos"><div>来源： 证券报 </div></div><div id="ContentBody"><p>文本</p></div>')?.source, '证券报')
  assert.equal(parseArticle('<div>正文结构已变更</div>'), undefined)
  assert.equal(parseArticle('<div id="ContentBody"><script>alert(1)</script></div>'), undefined)
})

test('article and image caches reject unknown IDs, coalesce fetches and restrict size and type', async () => {
  const paths: string[] = []
  let now = start
  const news = new EastmoneyNews(3000, mockFetch(url => {
    paths.push(url.pathname)
    if (url.hostname === 'finance.eastmoney.com') return new Response(html)
    if (url.href === picture) {
      if (now === start) return new Response(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9))
      if (now === start + 1_000_000) return new Response('<svg onload="bad()"/>')
      return new Response(Uint8Array.of(0xff, 0xd8, 0xff), { headers: { 'Content-Length': String(16 * 1024 * 1024 + 1) } })
    }
    return Response.json(focus([item(1), item(2)]))
  }), () => now)
  const id = item(1).code
  await assert.rejects(news.article(id), status(404))
  await assert.rejects(news.article('../../test'), status(404))
  await assert.rejects(news.image(id, 0), status(404))
  assert.equal(paths.length, 0)
  await news.feed('headlines')
  const [a, b] = await Promise.all([news.article(id), news.article(id)])
  assert.equal(a.source, '测试报')
  assert.deepEqual(a, b)
  await assert.rejects(news.image(id, 0), status(404))
  const img = await news.image(id, 4)
  assert.deepEqual(img, { mime: 'image/jpeg', base64: '/9j/2Q==' })
  assert.deepEqual(await news.image(id, 4), img)
  assert.equal(paths.length, 3)
  now += 1_000_000
  await news.article(id)
  await assert.rejects(news.image(id, 4), status(503))
  now += 65_000
  await assert.rejects(news.image(id, 4), status(503))
})

async function requestPicture(png: Uint8Array) {
  let downloads = 0
  const news = new EastmoneyNews(3000, mockFetch(url => {
    if (url.hostname === 'finance.eastmoney.com') return new Response(html)
    if (url.href === picture) {
      downloads++
      return new Response(new Uint8Array(png), { headers: { 'Content-Length': String(png.length) } })
    }
    return Response.json(focus([item(1)]))
  }))
  const id = item(1).code
  await news.feed('headlines')
  await news.article(id)
  const [image, concurrent] = await Promise.all([news.image(id, 4), news.image(id, 4)])
  assert.ok(Buffer.byteLength(JSON.stringify(image)) <= 2 * 1024 * 1024)
  assert.equal(concurrent, image)
  assert.equal(await news.image(id, 4), image)
  assert.equal(downloads, 1)
  return image
}

test('article images that still fit the JSON budget keep their original bytes', async () => {
  const png = await sharp({ create: { width: 580, height: 620, channels: 4, background: '#ff800080' } })
    .png({ compressionLevel: 0 }).toBuffer()
  assert.ok(png.length > 1_400_000)
  const image = await requestPicture(png)
  assert.equal(image.mime, 'image/png')
  assert.ok(Buffer.from(image.base64, 'base64').equals(png))
})

test('large article graphics keep their resolution and transparency when WebP alone is enough', async () => {
  const png = await sharp({ create: { width: 800, height: 1200, channels: 4, background: '#ff800080' } })
    .png({ compressionLevel: 0 }).toBuffer()
  assert.ok(png.length > 3_500_000)
  const image = await requestPicture(png)
  assert.equal(image.mime, 'image/webp')
  const { width, height, hasAlpha } = await sharp(Buffer.from(image.base64, 'base64')).metadata()
  assert.deepEqual([width, height, hasAlpha], [800, 1200, true])
})

test('dense graphics scale proportionally if full-resolution WebP is still too large', async () => {
  // Fixed noise makes this case reproducible without checking in a large fixture.
  const pixels = Buffer.alloc(800 * 1200 * 4)
  let seed = 811
  for (let i = 0; i < pixels.length; i++) {
    seed = Math.imul(seed, 1664525) + 1013904223
    pixels[i] = seed >>> 24
  }
  const png = await sharp(pixels, { raw: { width: 800, height: 1200, channels: 4 } }).png({ compressionLevel: 0 }).toBuffer()
  const image = await requestPicture(png)
  assert.equal(image.mime, 'image/webp')
  const { width, height } = await sharp(Buffer.from(image.base64, 'base64')).metadata()
  assert.ok(width > 0 && width < 800 && Math.abs(height - width * 1.5) <= 1)
})

test('one quick switch waits for the next article slot; duplicate reads coalesce and bursts stay bounded', async () => {
  const reads: string[] = []
  const news = new EastmoneyNews(3000, mockFetch(url => {
    if (url.hostname !== 'finance.eastmoney.com') return Response.json(focus([item(1), item(2), item(3)]))
    reads.push(url.pathname)
    return new Response(html)
  }), () => start)
  await news.feed('headlines')
  await news.article(item(1).code)
  const waiting = news.article(item(2).code)
  const same = news.article(item(2).code)
  await assert.rejects(news.article(item(3).code), status(429))
  await news.article(item(1).code)
  assert.equal(reads.length, 1)
  const [a, b] = await Promise.all([waiting, same])
  assert.equal(a.source, '测试报')
  assert.deepEqual(a, b)
  assert.deepEqual(reads, [`/a/${item(1).code}.html`, `/a/${item(2).code}.html`])
})

test('authenticated GETs work without a paid key and old clients retain their original capability flag', async () => {
  const config = loadConfig({ BONGOSTOCK_TOKEN: 'local-news-test-token' })
  const news = new EastmoneyNews(3000, mockFetch((url) => {
    if (url.href === picture) return new Response(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9))
    if (url.hostname === 'finance.eastmoney.com') return new Response(html)
    if (url.pathname.endsWith('getListInfo')) return Response.json(securityList([stockStory(2)]))
    return Response.json(focus([item(1)]))
  }))
  const server = createGatewayServer(config, {} as MarketProvider, undefined, undefined, news)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const base = `http://127.0.0.1:${address.port}/v1/`
    const get = (path: string) => fetch(base + path, { headers: { Authorization: `Bearer ${config.token}` } })
    const id = item(1).code
    for (const path of ['news/feed?section=headlines', 'news/security?code=SZ002428', `news/article?id=${id}`, `news/image?id=${id}&index=4`]) {
      assert.equal((await fetch(base + path)).status, 401)
    }
    for (const path of ['news/feed', 'news/feed?section=watchlist', 'news/feed?section=wire&section=wire',
      'news/feed?section=wire&url=https://example.com', 'news/feed?section=headlines&more=bad',
      'news/security', 'news/security?code=HK000001', 'news/security?code=SH600000&code=SZ000001',
      'news/security?code=SZ002428&more=0', 'news/security?code=SZ002428&more=2&more=3',
      'news/security?code=SZ002428&url=http://example.com', 'news/security?code=0.002428',
      'news/article?id=xyz', `news/article?id=${id}&url=bad`, `news/image?id=${id}&index=-1`]) {
      assert.equal((await get(path)).status, 400)
    }
    const caps = await (await get('capabilities')).json() as { news: { enabled: boolean }, newsFeed: { sections: string[], security: boolean } }
    assert.equal(caps.news.enabled, false)
    assert.deepEqual(caps.newsFeed.sections, ['headlines', 'wire'])
    assert.equal(caps.newsFeed.security, true)
    const stock = await get('news/security?code=SZ002428')
    assert.equal(stock.status, 200)
    assert.deepEqual((await stock.json() as { items: { codes: string[] }[] }).items[0]?.codes, ['SZ002428'])
    assert.equal((await get(`news/article?id=${id}`)).status, 404)
    assert.equal((await get('news/feed?section=headlines')).status, 200)
    const article = await get(`news/article?id=${id}`)
    assert.equal(article.status, 200)
    assert.doesNotMatch(await article.text(), /https:|javascript:|onload|<script>/)
    assert.equal((await get(`news/image?id=${id}&index=4`)).status, 200)
  } finally {
    server.close()
    await once(server, 'close')
  }
})
