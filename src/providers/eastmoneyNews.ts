import { setTimeout as delay } from 'node:timers/promises'

import { parseArticle, type NewsArticle } from './eastmoneyArticle.js'

export type NewsSection = 'headlines' | 'wire'
type Channel = 'focus' | 'live' | 'global'
type Source = Channel | { code: string }
// These are the site's own column IDs. They are not exclusive labels.
const topics = [
  [407, 'market'], [408, 'sectors'], [354, 'companies'],
  [350, 'domestic'], [351, 'international'], [355, 'industry'],
] as const
type Topic = typeof topics[number][1]
export interface FeedStory {
  id: string
  title: string
  summary: string
  source: string
  publishedAt: string
  codes: string[]
  topics?: Topic[]
}

interface Page {
  items: FeedStory[]
  next: string
}

export interface NewsEdition {
  items: FeedStory[]
  checkedAt: string
  status: 'ok' | 'partial' | 'stale'
  more: string
}

export interface NewsImage {
  mime: 'image/jpeg' | 'image/png' | 'image/webp'
  base64: string
}

// The desktop transport bounds the JSON response, not the original file.
// Every three input bytes take four Base64 characters, including final padding.
const imageEnvelopeBytes = Buffer.byteLength(JSON.stringify({ mime: 'image/webp', base64: '' }))
const inlineImageBytes = Math.floor((2 * 1024 * 1024 - imageEnvelopeBytes) / 4) * 3
const sourceImageBytes = 16 * 1024 * 1024

async function fitNewsImage(bytes: Buffer): Promise<NewsImage> {
  // Only load the native encoder for oversized images. Never decode an
  // unbounded bitmap or retain the full original in the 15-minute cache.
  const { default: sharp } = await import('sharp')
  const source = sharp(bytes, { limitInputPixels: 32_000_000 })
  const { width, height } = await source.metadata()
  const longest = Math.max(width, height)
  // Keep charts at their original resolution when possible. Bound encoder
  // memory by area (8 MP), and respect WebP's maximum side of 16383 pixels.
  let edge = Math.min(16_383, longest, Math.floor(longest * Math.sqrt(8_000_000 / (width * height))))
  while (edge > 0) {
    const encoded = await source.clone().autoOrient()
      .resize(edge, edge, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 92, effort: 2, smartSubsample: true }).toBuffer()
    if (encoded.length <= inlineImageBytes) return { mime: 'image/webp', base64: encoded.toString('base64') }
    // Dense images can still exceed the budget. Estimate the next area
    // from the measured size and always resample from the original.
    edge = Math.floor(edge * 0.9 * Math.sqrt(inlineImageBytes / encoded.length))
  }
  throw unavailable()
}

const minute = 60_000
const maxStaleAge = 24 * 60 * minute
const channels: Record<NewsSection, Channel[]> = { headlines: ['focus'], wire: ['live', 'global'] }
const ttl = { focus: 10 * minute, live: 2 * minute, global: 2 * minute, security: 2 * minute }
const maxItems = { focus: 120, live: 200, global: 200, security: 200 }
const size = { focus: 20, live: 50, global: 50, security: 20 }
const maxSecurities = 64
const listHost = 'https://np-listapi.eastmoney.com'
const wireHost = 'https://np-weblist.eastmoney.com'
const articleHost = 'https://finance.eastmoney.com'
const storyId = /^\d{18}$/

type RecordValue = Record<string, unknown>
function isRecord(value: unknown): value is RecordValue {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function clean(value: unknown) {
  return typeof value === 'string'
    ? value.replace(/<[^>]{1,1024}>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
    : ''
}
function toCodes(value: unknown) {
  const codes = new Set<string>()
  if (Array.isArray(value)) {
    for (const token of value) {
      if (typeof token !== 'string') continue
      const match = /^([01])\.(\d{6})$/.exec(token)
      if (match) codes.add((match[1] === '1' ? 'SH' : 'SZ') + match[2])
      if (codes.size === 40) break
    }
  }
  return [...codes]
}
function normalize(raw: unknown, channel: Channel | 'security'): FeedStory | undefined {
  if (!isRecord(raw) || typeof raw.code !== 'string' || !storyId.test(raw.code)) return
  const date = clean(raw.showTime)
  const publishedAt = date.replace(' ', 'T') + '+08:00'
  if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(date) || !Number.isFinite(Date.parse(publishedAt))) return
  let title = clean(raw.title)
  let summary = clean(raw.summary)
  // In the live channel a complete dispatch can be encoded as 【title】body.
  const dispatch = /^【([^】]{1,150})】(.+)$/.exec(title)
  if (dispatch) {
    title = dispatch[1]!.trim()
    if (!summary) summary = dispatch[2]!.trim()
  }
  if (!title || title.length > 500) return
  // Editors sometimes extend the headline but leave the shorter one in the lead.
  const prefix = /^【([^】]+)】/.exec(summary)?.[1]
  if (prefix && (prefix === title || (prefix.length >= 8 && title.startsWith(prefix)))) {
    summary = summary.slice(prefix.length + 2).trim()
  }
  const columns = channel === 'focus' && Array.isArray(raw.columns) ? new Set(raw.columns) : undefined
  const labels = topics.filter(([id]) => columns?.has(id)).map(([, key]) => key)
  const item = {
    id: raw.code, title, summary: summary === title ? '' : summary.slice(0, 600),
    source: clean(raw.mediaName).slice(0, 60) || '东方财富', publishedAt, codes: toCodes(raw.stockList),
    ...(labels.length ? { topics: labels } : {}),
  }
  // Leave room for merged tags in the native transport's 2 MiB response.
  if (Buffer.byteLength(JSON.stringify(item)) <= 4000) return item
}

function symbol(code: string) {
  return (code.startsWith('SH') ? '1.' : '0.') + code.slice(2)
}

function securityPage(code: string, data: RecordValue, cursor: string): Page {
  const page = Number(cursor || '1')
  const rows = data.list
  if (!Array.isArray(rows) || Number(data.page_index) !== page) throw new Error('Invalid security news page')
  const items: FeedStory[] = []
  for (const row of rows.slice(0, size.security)) {
    // The stock page also carries creator posts. Never fetch a URL from a row.
    if (!isRecord(row) || row.Np_dst !== 'CMS') continue
    const story = normalize({
      code: row.Art_Code, title: row.Art_Title, showTime: row.Art_ShowTime, stockList: [symbol(code)],
    }, 'security')
    if (story) items.push(story)
  }
  if (rows.length && !items.length) throw new Error('No usable security news rows')
  // "totle_hits" is the field spelling in the public stock feed.
  const total = Number(data.totle_hits)
  const full = rows.length >= size.security && (!Number.isFinite(total) || page * size.security < total)
  return { items, next: full ? String(page + 1) : '' }
}

export function decodePage(channel: Source, raw: unknown, cursor: string): Page {
  if (!isRecord(raw) || !isRecord(raw.data) || String(raw.code) !== '1') throw new Error('Invalid Eastmoney news response')
  const data = raw.data
  if (typeof channel !== 'string') return securityPage(channel.code, data, cursor)
  const rows = channel === 'focus' ? data.list : data.fastNewsList
  if (!Array.isArray(rows)) throw new Error('Missing Eastmoney list')
  const items = rows.slice(0, size[channel]).map(row => normalize(row, channel)).filter((s): s is FeedStory => !!s)
  if (!items.length && (!cursor || rows.length)) throw new Error('No usable news rows')
  let next = ''
  if (rows.length >= size[channel]) {
    if (channel === 'focus') next = String(Number(cursor || '1') + 1)
    else if (/^\d{10,20}$/.test(String(data.sortEnd)) && String(data.sortEnd) !== cursor) next = String(data.sortEnd)
  }
  return { items, next }
}

function combine(items: FeedStory[], sort: boolean, existing?: Set<string>) {
  const byId = new Map<string, FeedStory>()
  const byTitle = new Map<string, FeedStory>()
  const result: FeedStory[] = []
  // A second channel can reach a story already shown under a different ID
  // when paging back. Keep its existing identity (and therefore read state).
  if (existing) items.sort((a, b) => Number(existing.has(b.id)) - Number(existing.has(a.id)))
  for (const item of items) {
    const key = item.publishedAt.slice(0, 10) + item.title.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
    const found = byId.get(item.id) ?? byTitle.get(key)
    const story = found ?? { ...item }
    byId.set(item.id, story)
    byTitle.set(key, story)
    if (found) {
      if (item.summary.length > found.summary.length) found.summary = item.summary
      if (found.source === '东方财富') found.source = item.source
      found.codes = [...new Set([...found.codes, ...item.codes])].slice(0, 40)
      if (item.topics) found.topics = [...new Set([...(found.topics ?? []), ...item.topics])]
    } else result.push(story)
  }
  return sort ? result.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)) : result
}

function listUrl(channel: Source, cursor: string, now: number) {
  if (typeof channel !== 'string') {
    const params = new URLSearchParams({
      client: 'web', type: '1', cfh: '0', mTypeAndCode: symbol(channel.code),
      pageIndex: cursor || '1', pageSize: String(size.security), traceId: String(now),
    })
    return listHost + '/comm/web/getListInfo?' + params
  }
  const common = { client: 'web', req_trace: String(now) }
  if (channel === 'focus') {
    const params = new URLSearchParams({
      ...common, biz: 'web_news_col', column: '353', order: '1', needInteractData: '0',
      page_index: cursor || '1', page_size: String(size.focus), fields: 'code,showTime,title,mediaName,summary,columns',
    })
    return listHost + '/comm/web/getNewsByColumns?' + params
  }
  const params = new URLSearchParams({ ...common, biz: 'web_724', sortEnd: cursor, pageSize: String(size[channel]) })
  if (channel === 'global') params.set('fastColumn', '102')
  return wireHost + '/comm/web/' + (channel === 'global' ? 'getFastNewsList' : 'getFastNewsZhibo') + '?' + params
}

type Cache = {
  source: Source
  items: FeedStory[]
  next: string
  checked: number
  retry: number
  failed: boolean
  olderFailed: boolean
  nextPageAt: number
  pending?: Promise<void>
}
function empty(source: Source): Cache {
  return { source, items: [], next: '', checked: -Infinity, retry: 0, failed: false, olderFailed: false, nextPageAt: 0 }
}
function unavailable() {
  return Object.assign(new Error('资讯暂时不可用'), { statusCode: 503 })
}
function tooSoon() {
  return Object.assign(new Error('请稍后再试'), { statusCode: 429 })
}
async function readLimited(response: Response, limit: number) {
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw unavailable()
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > limit) throw unavailable()
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export interface NewsFeedProvider {
  feed(section: NewsSection, more?: string): Promise<NewsEdition>
  security(code: string, more?: string): Promise<NewsEdition>
  article(id: string): Promise<NewsArticle>
  image(id: string, index: number): Promise<NewsImage>
}

// Only public data lives in this cache. No watchlist, search term, credential or
// per-user notification state goes to Eastmoney or into the cache key.
export class EastmoneyNews implements NewsFeedProvider {
  private readonly feeds: Record<Channel, Cache> = { focus: empty('focus'), live: empty('live'), global: empty('global') }
  private readonly securities = new Map<string, Cache>()
  private readonly suspended = new Map<string, number>()
  private readonly articles = new Map<string, { until: number, value: Promise<NewsArticle> }>()
  private readonly images = new Map<string, { until: number, value: Promise<NewsImage> }>()
  private readonly visibleWire = new Set<string>()
  private readonly gates = {
    security: { interval: 500, next: 0, waiting: false },
    article: { interval: 600, next: 0, waiting: false },
    image: { interval: 500, next: 0, waiting: false },
  }

  constructor(
    private readonly timeout: number,
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  private async request(url: string, accept: string) {
    const origin = new URL(url).origin
    if ((this.suspended.get(origin) ?? 0) > this.now()) throw unavailable()
    const response = await this.fetcher(url, {
      headers: { 'User-Agent': 'BongoStock/1.4 (news reader)', Accept: accept },
      redirect: 'error',
      signal: AbortSignal.timeout(Math.min(6_000, this.timeout)),
    })
    if (!response.ok) {
      const retry = response.headers.get('retry-after')?.trim()
      const until = retry ? (/^\d+$/.test(retry) ? this.now() + Number(retry) * 1000 : Date.parse(retry)) : 0
      const pause = response.status === 403 ? 60 * minute : response.status === 429 ? 5 * minute : 0
      if (pause || until) {
        this.suspended.set(origin, Math.max(this.suspended.get(origin) ?? 0, this.now() + pause, until || 0))
      }
      await response.body?.cancel()
      throw unavailable()
    }
    return response
  }

  private async get(url: string) {
    const response = await this.request(url, 'application/json, text/html;q=0.9')
    const bytes = await readLimited(response, 1_500_000)
    const encoding = /charset\s*=\s*["']?gb(?:k|2312|18030)/i.test(response.headers.get('content-type') ?? '') ? 'gb18030' : 'utf-8'
    const text = new TextDecoder(encoding).decode(bytes)
    if (/^\s*访问过于频繁|<title>[^<]*(?:访问验证|验证码|安全验证|访问过于频繁)/i.test(text.slice(0, 2048))) {
      this.suspended.set(new URL(url).origin, this.now() + 60 * minute)
      throw unavailable()
    }
    return text
  }

  private load(feed: Cache, older: boolean) {
    if (feed.pending) return feed.pending
    const channel = typeof feed.source === 'string' ? feed.source : 'security'
    const now = this.now()
    if (feed.retry > now || (older ? !feed.next : feed.checked + ttl[channel] > now)) return
    const cursor = older ? feed.next : ''
    const read = () => this.get(listUrl(feed.source, cursor, now))
    feed.pending = (channel === 'security' ? this.paced('security', read) : read())
      .then((text) => {
        const page = decodePage(feed.source, JSON.parse(text), cursor)
        const latest = page.items.map(i => i.publishedAt).sort().at(-1)
        if (!older && channel !== 'focus' && feed.items[0] && (!latest || latest < feed.items[0].publishedAt)) {
          throw unavailable()
        }
        // Keep the existing tail only when the new head overlaps. Never
        // present old entries as a continuous timeline across a missing page.
        const overlap = feed.items.some(i => page.items.some(entry => entry.id === i.id))
        const previous = older || overlap ? feed.items : []
        const merged = combine(older ? [...previous, ...page.items] : [...page.items, ...previous], channel !== 'focus')
        feed.items = merged.slice(0, maxItems[channel])
        if (older || !overlap || !feed.next) feed.next = page.next
        if (feed.items.length >= maxItems[channel] || (older && merged.length === previous.length)) feed.next = ''
        if (older) {
          feed.olderFailed = false
          feed.nextPageAt = this.now() + 3_000
        } else {
          feed.checked = this.now()
          feed.failed = false
        }
        feed.retry = 0
      })
      .catch(() => {
        if (older) feed.olderFailed = true
        else feed.failed = true
        feed.retry = this.now() + minute
      })
      .finally(() => { delete feed.pending })
    return feed.pending
  }

  async feed(section: NewsSection, more = ''): Promise<NewsEdition> {
    return this.edition(channels[section].map(name => this.feeds[name]), more, section === 'wire')
  }

  async security(code: string, more = ''): Promise<NewsEdition> {
    if (!/^(SH|SZ)\d{6}$/.test(code)) throw Object.assign(new Error('证券代码格式不受支持'), { statusCode: 400 })
    const view = this.securities.get(code) ?? empty({ code })
    this.securities.delete(code)
    if (this.securities.size >= maxSecurities) this.securities.delete(this.securities.keys().next().value!)
    this.securities.set(code, view)
    return this.edition([view], more, false)
  }

  private async edition(views: Cache[], more: string, wire: boolean): Promise<NewsEdition> {
    // A cursor only names an existing, shared page boundary. It is never
    // interpolated into a request or used to create a new cache key.
    const usable = (f: Cache) => this.now() - f.checked < maxStaleAge
    const marker = () => {
      const cursors = views.map(f => usable(f) ? f.next : '')
      return cursors.some(Boolean) ? cursors.join('_') : ''
    }
    const older = !!more && more === marker()
    if (older && views.some(f => usable(f) && f.next && f.nextPageAt > this.now())) throw tooSoon()
    // A missing or expired peer must not prevent paging the healthy channel.
    // Only its first page is eligible for recovery.
    await Promise.all(views.map(view => this.load(view, older && usable(view))))
    const available = views.filter(usable)
    if (!available.length) throw unavailable()
    const issues = views.filter(f => f.failed || !available.includes(f) || (older && f.olderFailed)).length
    const items = wire ? combine(available.flatMap(f => f.items), true, this.visibleWire) : available[0]!.items
    if (wire) {
      this.visibleWire.clear()
      for (const item of items) this.visibleWire.add(item.id)
    }
    return {
      items,
      checkedAt: new Date(Math.min(...available.map(f => f.checked))).toISOString(),
      status: !issues ? 'ok' : issues === views.length ? 'stale' : 'partial',
      more: marker(),
    }
  }

  // Switching stories quickly must not turn a perfectly readable dispatch
  // into a summary. Hold at most one cache miss per kind until its next slot.
  // Reject excess work before caching, and check upstream backoff at dispatch.
  private paced<T>(kind: keyof EastmoneyNews['gates'], read: () => Promise<T>): Promise<T> {
    const gate = this.gates[kind]
    if (gate.waiting) throw tooSoon()
    const start = () => {
      gate.waiting = false
      gate.next = this.now() + gate.interval
      return read()
    }
    const wait = gate.next - this.now()
    if (wait <= 0) return start()
    gate.waiting = true
    return delay(Math.min(wait, gate.interval)).then(start)
  }

  async article(id: string): Promise<NewsArticle> {
    const now = this.now()
    const contains = (f: Cache) => now - f.checked < maxStaleAge && f.items.some(item => item.id === id)
    if (!storyId.test(id) || ![...Object.values(this.feeds), ...this.securities.values()].some(contains)) {
      throw Object.assign(new Error('请先刷新资讯列表'), { statusCode: 404 })
    }
    const cached = this.articles.get(id)
    if (cached && cached.until > now) return cached.value
    const response = this.paced('article', () => this.get(articleHost + '/a/' + id + '.html'))
    if (this.articles.size >= 64) this.articles.delete(this.articles.keys().next().value!)
    const entry = {
      until: now + 15 * minute,
      value: response.then((html) => {
        const article = parseArticle(html)
        if (!article) throw unavailable()
        return article
      }).catch(() => {
        entry.until = this.now() + minute
        throw unavailable()
      }),
    }
    this.articles.set(id, entry)
    return entry.value
  }

  // The client supplies a cached article + block index, never a remote URL.
  async image(id: string, index: number): Promise<NewsImage> {
    const article = this.articles.get(id)
    const block = article && article.until > this.now() && (await article.value).blocks[index]
    if (!block || block.kind !== 'image') throw Object.assign(new Error('图片不可用'), { statusCode: 404 })
    const now = this.now()
    const cached = this.images.get(block.src)
    if (cached && cached.until > now) return cached.value
    const response = this.paced('image', () => this.readImage(block.src))
    if (this.images.size >= 8) this.images.delete(this.images.keys().next().value!)
    const entry = {
      until: now + 15 * minute,
      value: response.catch(() => {
        entry.until = this.now() + minute
        throw unavailable()
      }),
    }
    this.images.set(block.src, entry)
    return entry.value
  }

  private async readImage(url: string): Promise<NewsImage> {
    const response = await this.request(url, 'image/png,image/jpeg,image/webp')
    const bytes = await readLimited(response, sourceImageBytes)
    const start = bytes.subarray(0, 12).toString('hex')
    const mime = start.startsWith('ffd8ff') ? 'image/jpeg'
      : start.startsWith('89504e470d0a1a0a') ? 'image/png'
        : /^52494646.{8}57454250$/.test(start) ? 'image/webp' : undefined
    if (!mime) throw unavailable()
    if (bytes.length > inlineImageBytes) return fitNewsImage(bytes)
    return { mime, base64: bytes.toString('base64') }
  }
}
