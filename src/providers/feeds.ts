import { createHash } from 'node:crypto'

import { TtlCache } from '../cache.js'
import type { FeedItem, FeedListOptions, FeedPage, FeedProvider, FeedSource, WeeklyIssue, WeeklyIssues } from '../types.js'
import { parseWeeklyNumber } from '../validation.js'

const BILI_POPULAR_URL = 'https://api.bilibili.com/x/web-interface/popular'
const BILI_NAV_URL = 'https://api.bilibili.com/x/web-interface/nav'
const BILI_RCMD_URL = 'https://api.bilibili.com/x/web-interface/wbi/index/top/feed/rcmd'
const BILI_WEEKLY_SERIES_URL = 'https://api.bilibili.com/x/web-interface/popular/series/list'
const BILI_WEEKLY_URL = 'https://api.bilibili.com/x/web-interface/popular/series/one'
const BILI_RANK_URL = 'https://api.bilibili.com/x/web-interface/ranking/v2'
const BILI_DYNAMIC_URL = 'https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/all'
const V2EX_HOT_URL = 'https://www.v2ex.com/api/topics/hot.json'
const BILI_REFERER = 'https://www.bilibili.com/'
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const BVID_PATTERN = /^BV[0-9A-Za-z]{10}$/
const WBI_MIXIN_TAB = [46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52]

export class FeedServiceError extends Error {
  constructor(message: string, readonly statusCode = 502) {
    super(message)
    this.name = 'FeedServiceError'
  }
}

interface BiliVideo {
  bvid?: unknown
  cid?: unknown
  title?: unknown
  pic?: unknown
  duration?: unknown
  pubdate?: unknown
  owner?: { name?: unknown }
  stat?: { view?: unknown }
}

interface BiliListPayload {
  code?: number
  message?: unknown
  data?: { list?: BiliVideo[], item?: BiliVideo[], no_more?: boolean }
}

interface BiliDynamicItem {
  modules?: {
    module_author?: { name?: unknown, pub_ts?: unknown }
    module_dynamic?: {
      major?: {
        archive?: {
          bvid?: unknown
          title?: unknown
          cover?: unknown
          duration_text?: unknown
          stat?: { play?: unknown }
        }
      }
    }
  }
}

interface V2exTopic {
  id?: unknown
  title?: unknown
  url?: unknown
  replies?: unknown
  created?: unknown
  member?: { username?: unknown }
  node?: { title?: unknown }
}

interface FeedChunk {
  items: FeedItem[]
  hasMore: boolean
  nextCursor?: string | undefined
  weeklyNumber?: number | undefined
  notice?: string | undefined
  fallbackSource?: FeedSource | undefined
}

type Collection = Omit<FeedChunk, 'hasMore' | 'nextCursor'>

function text(value: unknown, maxLength: number) {
  return String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, maxLength)
}

function isoFromSeconds(value: unknown) {
  const seconds = Number(value)
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined
  return new Date(seconds * 1000).toISOString()
}

function formatPlayCount(value: unknown) {
  const count = Number(value)
  if (!Number.isFinite(count) || count < 0) return typeof value === 'string' ? text(value, 20) || undefined : undefined
  if (count >= 100_000_000) return `${(count / 100_000_000).toFixed(1)}亿`
  if (count >= 10_000) return `${(count / 10_000).toFixed(1)}万`
  return String(Math.round(count))
}

function durationFromText(value: unknown) {
  const parts = String(value ?? '').split(':').map(Number)
  if (parts.length < 2 || parts.some(part => !Number.isFinite(part) || part < 0)) return undefined
  return parts.reduce((total, part) => total * 60 + part, 0)
}

export class HttpFeedProvider implements FeedProvider {
  readonly enabled = true
  private readonly cache = new TtlCache<FeedPage>()
  private readonly collections = new TtlCache<Collection>()
  private readonly coverListeners: Array<(bvid: string, coverUrl: string) => void> = []
  private wbiMixin: string | null = null
  private wbiMixinExpiresAt = 0
  private readonly weeklyIssues = new TtlCache<WeeklyIssues>()
  private weeklyIssuesInflight: Promise<WeeklyIssues> | undefined
  private readonly weeklyInflight = new Map<string, Promise<Collection>>()

  constructor(
    private readonly timeoutMs: number,
    private readonly cacheMs: number,
    private readonly fetcher: typeof fetch = fetch,
    private readonly cookieProvider: () => Promise<string | null> = async () => null,
  ) {}

  onCover(listener: (bvid: string, coverUrl: string) => void) {
    this.coverListeners.push(listener)
  }

  async list(source: FeedSource, page: number, size: number, options: FeedListOptions = {}): Promise<FeedPage> {
    // 登录、退出或换账号后不能复用上一种登录状态的推荐与关注缓存。
    const weeklyNumber = parseWeeklyNumber(options.weeklyNumber, source)
    const cookie = await this.cookieProvider()
    const scope = createHash('sha256').update(cookie ?? '').digest('hex').slice(0, 16)
    if (source === 'weekly') return this.listWeekly(page, size, { ...options, weeklyNumber }, cookie, scope)
    const collectionKey = `${scope}:${source}`
    const key = `${collectionKey}:${page}:${size}:${options.cursor ?? ''}`
    const cached = options.refresh ? undefined : this.cache.get(key)
    if (cached) return { ...cached, cached: true }
    if (options.refresh) {
      this.cache.deletePrefix(`${collectionKey}:`)
      this.collections.delete(collectionKey)
    }

    const chunk = await this.fetchItems(source, page, size, options, cookie, collectionKey)
    const result: FeedPage = {
      ...chunk,
      source,
      page,
      size,
      cached: false,
      retrievedAt: new Date().toISOString(),
    }
    this.cache.set(key, result, this.cacheMs)
    return result
  }

  private async fetchItems(source: Exclude<FeedSource, 'weekly'>, page: number, size: number, options: FeedListOptions, cookie: string | null, collectionKey: string): Promise<FeedChunk> {
    switch (source) {
      case 'bili': return this.fetchBili(page, size, cookie)
      case 'v2ex': return { items: await this.fetchV2ex(size), hasMore: false }
      case 'rcmd': return this.fetchRcmd(page, size, cookie)
      case 'dynamic': return this.fetchDynamic(options.cursor, cookie)
      case 'rank': {
        let collection = this.collections.get(collectionKey)
        if (!collection) {
          collection = await this.fetchRank(cookie)
          this.collections.set(collectionKey, collection, this.cacheMs)
        }
        const start = (page - 1) * size
        return { ...collection, items: collection.items.slice(start, start + size), hasMore: start + size < collection.items.length }
      }
    }
  }

  private async fetchBili(page: number, size: number, cookie: string | null): Promise<FeedChunk> {
    const url = new URL(BILI_POPULAR_URL)
    url.searchParams.set('ps', String(size))
    url.searchParams.set('pn', String(page))
    const payload = await this.requestJson(url, cookie) as BiliListPayload
    this.checkPayload(payload, 'B站热门')
    const list = payload.data?.list ?? []
    return { items: this.normalizeList(list, 'bili'), hasMore: payload.data?.no_more === false || (payload.data?.no_more !== true && list.length >= size) }
  }

  private normalizeList(list: BiliVideo[], source: FeedSource): FeedItem[] {
    const items: FeedItem[] = []
    for (const raw of list) {
      const bvid = text(raw.bvid, 12)
      if (!BVID_PATTERN.test(bvid)) continue
      const cid = Number(raw.cid)
      const duration = Number(raw.duration)
      const cover = text(raw.pic, 300)
      if (cover) this.coverListeners.forEach(listener => listener(bvid, cover))
      const playCount = formatPlayCount(raw.stat?.view)
      items.push({
        id: `bili:${bvid}`,
        source,
        title: text(raw.title, 120) || bvid,
        url: `https://www.bilibili.com/video/${bvid}`,
        cover: `/v1/media/cover?bvid=${bvid}`,
        author: text(raw.owner?.name, 40) || undefined,
        stat: playCount ? `${playCount}播放` : undefined,
        durationSec: Number.isFinite(duration) && duration > 0 ? Math.floor(duration) : undefined,
        publishedAt: isoFromSeconds(raw.pubdate),
        bvid,
        // 缺 cid 的视频仍可列出，播放时由媒体模块按 bvid 查询，避免整页逐条请求。
        cid: Number.isSafeInteger(cid) && cid > 0 ? cid : undefined,
      })
    }
    return items
  }

  private async fetchRcmd(page: number, size: number, cookie: string | null): Promise<FeedChunk> {
    const url = await this.signedBiliUrl(BILI_RCMD_URL, {
      ps: String(size), fresh_type: '4', fresh_idx: String(page), fresh_idx_1h: String(page),
    })
    const payload = await this.requestJson(url, cookie) as BiliListPayload
    this.checkPayload(payload, 'B站推荐')
    const list = payload.data?.item ?? []
    // 推荐接口一次可能只给 5～6 条，不用「不足 size」判断是否到底。
    return { items: this.normalizeList(list, 'rcmd'), hasMore: payload.data?.no_more !== true && list.length > 0 }
  }

  private async listWeekly(page: number, size: number, options: FeedListOptions, cookie: string | null, scope: string): Promise<FeedPage> {
    // 最新集合和指定期数独立缓存；刷新一期不会清掉其他期或其他账号。
    const collectionKey = `${scope}:weekly:${options.weeklyNumber ?? 'latest'}`
    const key = `${collectionKey}:${page}:${size}:${options.cursor ?? ''}`
    if (options.refresh) {
      this.cache.deletePrefix(`${collectionKey}:`)
      this.collections.delete(collectionKey)
    } else {
      const cached = this.cache.get(key)
      if (cached) return { ...cached, cached: true }
    }
    let collection = this.collections.get(collectionKey)
    if (!collection) {
      let pending = options.refresh ? undefined : this.weeklyInflight.get(collectionKey)
      if (!pending) {
        pending = this.fetchWeekly(cookie, options.weeklyNumber, options.refresh === true).then(value => {
          // refresh 可替换在途请求；旧结果仍返回原调用者，但不能覆盖新缓存。
          if (this.weeklyInflight.get(collectionKey) === pending) this.collections.set(collectionKey, value, this.cacheMs)
          return value
        }).finally(() => {
          if (this.weeklyInflight.get(collectionKey) === pending) this.weeklyInflight.delete(collectionKey)
        })
        this.weeklyInflight.set(collectionKey, pending)
      }
      collection = await pending
    }
    const start = (page - 1) * size
    const result: FeedPage = {
      ...collection,
      items: collection.items.slice(start, start + size),
      hasMore: start + size < collection.items.length,
      source: 'weekly', page, size, cached: false, retrievedAt: new Date().toISOString(),
    }
    if (this.collections.get(collectionKey) === collection) this.cache.set(key, result, this.cacheMs)
    return result
  }

  private async fetchWeekly(cookie: string | null, selectedNumber: number | undefined, refresh: boolean): Promise<Collection> {
    const number = selectedNumber ?? (await this.listWeeklyIssues(refresh)).issues[0]?.number
    if (!number) throw new FeedServiceError('B站未返回每周必看期号')
    const url = await this.signedBiliUrl(BILI_WEEKLY_URL, { number: String(number) })
    const payload = await this.requestJson(url, cookie) as BiliListPayload & { data?: { config?: { number?: unknown } } }
    if (!payload || typeof payload !== 'object') throw new FeedServiceError('B站每周必看返回格式不符合预期')
    this.checkPayload(payload, 'B站每周必看')
    if (!Array.isArray(payload.data?.list)) throw new FeedServiceError('B站每周必看返回格式不符合预期')
    const actualNumber = payload.data?.config?.number
    if (actualNumber !== undefined && actualNumber !== number) throw new FeedServiceError('B站每周必看返回的期号与请求不一致')
    return { items: this.normalizeList(payload.data.list, 'weekly'), weeklyNumber: number }
  }

  async listWeeklyIssues(refresh = false): Promise<WeeklyIssues> {
    if (refresh) this.weeklyIssues.delete('all')
    else {
      const cached = this.weeklyIssues.get('all')
      if (cached) return structuredClone(cached)
    }
    let pending = refresh ? undefined : this.weeklyIssuesInflight
    if (!pending) {
      pending = this.fetchWeeklyIssues().then(value => {
        if (this.weeklyIssuesInflight === pending) this.weeklyIssues.set('all', value, 12 * 3_600_000)
        return value
      }).finally(() => {
        if (this.weeklyIssuesInflight === pending) this.weeklyIssuesInflight = undefined
      })
      this.weeklyIssuesInflight = pending
    }
    return structuredClone(await pending)
  }

  private async fetchWeeklyIssues(): Promise<WeeklyIssues> {
    // 期数目录为公开元数据，不携带账号 Cookie，沿用原有最新期号的 12 小时缓存。
    const payload = await this.requestJson(new URL(BILI_WEEKLY_SERIES_URL)) as {
      code?: number, message?: unknown, data?: { list?: unknown }
    }
    if (!payload || typeof payload !== 'object') throw new FeedServiceError('B站每周必看期数返回格式不符合预期')
    this.checkPayload(payload, 'B站每周必看期数')
    const list = payload.data?.list
    if (!Array.isArray(list) || list.length > 2000) throw new FeedServiceError('B站每周必看期数列表格式或长度不符合预期')
    const issues = new Map<number, WeeklyIssue>()
    for (const entry of list) {
      if (!entry || typeof entry !== 'object' || !Number.isSafeInteger(entry.number) || entry.number <= 0) {
        throw new FeedServiceError('B站每周必看期数包含无效期号')
      }
      if (!issues.has(entry.number)) {
        const name = typeof entry.name === 'string' ? text(entry.name, 120) : ''
        issues.set(entry.number, { number: entry.number, name: name || `第 ${entry.number} 期` })
      }
    }
    return { issues: [...issues.values()].sort((a, b) => b.number - a.number) }
  }

  private async fetchRank(cookie: string | null): Promise<Collection> {
    try {
      const url = await this.signedBiliUrl(BILI_RANK_URL, { rid: '0', type: 'all' })
      const payload = await this.requestJson(url, cookie) as BiliListPayload
      this.checkPayload(payload, 'B站排行')
      return { items: this.normalizeList(payload.data?.list ?? [], 'rank') }
    } catch {
      const popular = await this.fetchBili(1, 50, cookie)
      return { items: popular.items, fallbackSource: 'bili', notice: '排行榜暂不可用，当前显示热门视频。' }
    }
  }

  private async fetchDynamic(cursor: string | undefined, cookie: string | null): Promise<FeedChunk> {
    if (!cookie) throw new FeedServiceError('请先在设置中扫码登录 B 站，再查看关注视频。', 409)
    const url = new URL(BILI_DYNAMIC_URL)
    url.searchParams.set('type', 'video')
    if (cursor) url.searchParams.set('offset', cursor)
    const payload = await this.requestJson(url, cookie) as {
      code?: number, message?: unknown,
      data?: { items?: BiliDynamicItem[], has_more?: boolean, offset?: unknown }
    }
    this.checkPayload(payload, 'B站关注')
    const list: BiliVideo[] = []
    for (const raw of payload.data?.items ?? []) {
      const archive = raw.modules?.module_dynamic?.major?.archive
      if (!archive?.bvid) continue
      list.push({
        bvid: archive.bvid,
        title: archive.title,
        pic: archive.cover,
        duration: durationFromText(archive.duration_text),
        pubdate: raw.modules?.module_author?.pub_ts,
        owner: { name: raw.modules?.module_author?.name },
        stat: { view: archive.stat?.play },
      })
    }
    const nextCursor = text(payload.data?.offset, 512)
    const hasMore = payload.data?.has_more === true && Boolean(nextCursor) && nextCursor !== cursor
    return { items: this.normalizeList(list, 'dynamic'), hasMore, ...(hasMore ? { nextCursor } : {}) }
  }

  private checkPayload(payload: { code?: number, message?: unknown }, label: string) {
    if (payload.code === -101) throw new FeedServiceError('B站登录已失效，请在设置中重新扫码登录。', 409)
    if (payload.code === -352) throw new FeedServiceError(`${label}暂不可用（上游返回 -352），请稍后重试。`)
    if (payload.code !== 0) throw new FeedServiceError(`${label}返回 ${payload.code ?? '未知'}：${text(payload.message, 60)}`)
  }

  private async signedBiliUrl(base: string, params: Record<string, string>): Promise<URL> {
    const mixin = await this.getWbiMixinKey()
    const pairs = Object.entries({ ...params, wts: String(Math.floor(Date.now() / 1000)) })
      .map(([key, value]) => [key, value.replace(/[!'()*]/gu, '')] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    const query = pairs.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&')
    const wRid = createHash('md5').update(query + mixin).digest('hex')
    return new URL(`${base}?${query}&w_rid=${wRid}`)
  }

  private async getWbiMixinKey(): Promise<string> {
    if (this.wbiMixin !== null && Date.now() < this.wbiMixinExpiresAt) return this.wbiMixin
    const payload = await this.requestJson(new URL(BILI_NAV_URL)) as {
      data?: { wbi_img?: { img_url?: unknown, sub_url?: unknown } }
    }
    const imgKey = String(payload.data?.wbi_img?.img_url ?? '').split('/').pop()?.split('.')[0] ?? ''
    const subKey = String(payload.data?.wbi_img?.sub_url ?? '').split('/').pop()?.split('.')[0] ?? ''
    const raw = imgKey + subKey
    if (!/^[a-zA-Z0-9]{64}$/u.test(raw)) throw new FeedServiceError('B站未返回有效的请求签名信息')
    this.wbiMixin = WBI_MIXIN_TAB.map(index => raw[index]).join('').slice(0, 32)
    this.wbiMixinExpiresAt = Date.now() + 12 * 3_600_000
    return this.wbiMixin
  }

  private async fetchV2ex(size: number): Promise<FeedItem[]> {
    const payload = await this.requestJson(new URL(V2EX_HOT_URL))
    if (!Array.isArray(payload)) throw new FeedServiceError('V2EX 热门接口返回格式不符合预期')
    const items: FeedItem[] = []
    for (const raw of (payload as V2exTopic[]).slice(0, size)) {
      const url = text(raw.url, 300)
      const title = text(raw.title, 120)
      if (!url || !title) continue
      const replies = Number(raw.replies)
      const node = text(raw.node?.title, 20)
      items.push({
        id: `v2ex:${text(raw.id, 20) || url}`, source: 'v2ex', title, url,
        author: text(raw.member?.username, 40) || undefined,
        stat: `${Number.isFinite(replies) ? replies : 0} 回复${node ? ` · ${node}` : ''}`,
        publishedAt: isoFromSeconds(raw.created),
      })
    }
    return items
  }

  private async requestJson(url: URL, cookie: string | null = null): Promise<unknown> {
    const headers: Record<string, string> = { 'User-Agent': BROWSER_UA, 'Accept': 'application/json, text/plain, */*' }
    if (url.hostname === 'api.bilibili.com') {
      headers.Referer = BILI_REFERER
      if (cookie) headers.Cookie = cookie
    }
    let response: Response
    try {
      response = await this.fetcher(url, { headers, signal: AbortSignal.timeout(this.timeoutMs) })
    } catch {
      throw new FeedServiceError('信息流上游连接失败，请稍后重试。')
    }
    if (!response.ok) throw new FeedServiceError(`信息流上游返回 HTTP ${response.status}`)
    try {
      return await response.json()
    } catch {
      throw new FeedServiceError('信息流上游返回的不是有效 JSON')
    }
  }
}
