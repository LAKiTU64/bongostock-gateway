import type { Readable } from 'node:stream'

export interface Quote {
  code: string
  name: string
  now: number
  low: number
  high: number
  percent: number
  yesterday: number
  source?: 'base' | 'tencent' | 'sina' | 'eastmoney'
}

export interface Candidate {
  code: string
  name: string
}

export interface Kline {
  date: string
  /** Actual adjustment when different from the requested adjustment. */
  adjust?: KlineAdjust
  open: number
  close: number
  high: number
  low: number
  volume?: number
  source?: 'tencent' | 'sina' | 'eastmoney' | 'fqkline'
}

export interface TrendPoint {
  timestamp: string
  date: string
  time: string
  open: number
  close: number
  high: number
  low: number
  volume: number | null
  amount: number | null
  sessionTotals?: { volume: number | null, amount: number | null }
  average: number
}

export interface TrendSeries {
  code: string
  name: string
  preClose: number
  points: TrendPoint[]
  volumeMode?: 'minute'
  source: 'eastmoney' | 'tencent'
}

export interface MarketProvider {
  getQuotes(codes: readonly string[]): Promise<Quote[]>
  getStock(code: string, source: ProviderSource): Promise<Quote>
  getStocks(codes: readonly string[], source: ProviderSource): Promise<Quote[]>
  search(query: string, source: ProviderSource): Promise<Candidate[]>
  inspect(code: string, source: ProviderSource): Promise<unknown>
  getKlines(code: string, count: number, period: KlinePeriod, adjust: KlineAdjust, source: ProviderSource): Promise<Kline[]>
  getTrends(code: string, days: 1 | 5): Promise<TrendSeries>
}

export type NewsScope = 'market' | 'briefing' | 'security'
export type NewsSort = 'default' | 'newest' | 'oldest'
export type NewsTimeRange = '1d' | '3d' | '7d' | 'all'
export type NewsDepth = 'compact' | 'standard' | 'extended'
export type NewsType = 'news' | 'announcement' | 'report' | 'external'

export interface NewsSecurityContext {
  code: string
  name: string
}

export interface NewsSearchRequest {
  scope: NewsScope
  preset: string
  query?: string
  security?: NewsSecurityContext
  timeRange: NewsTimeRange
  sort: NewsSort
  depth: NewsDepth
  types: NewsType[]
}

export interface NewsItem {
  id: string
  title: string
  summary: string
  publishedAt?: string
  source: string
  type: NewsType
  url?: string
}

export interface NewsSearchResult {
  items: NewsItem[]
  outOfRangeItems: NewsItem[]
  stats: {
    upstreamCount: number
    duplicateCount: number
    outOfRangeCount: number
    filteredTypeCount: number
    returnedCount: number
  }
  meta: {
    provider: 'mx-news-search'
    sort: NewsSort
    timeRange: NewsTimeRange
    depth: NewsDepth
    retrievedAt: string
    cached: boolean
  }
}

export interface NewsProvider {
  readonly enabled: boolean
  search(request: NewsSearchRequest): Promise<NewsSearchResult>
}

export type ProviderSource = 'auto' | 'tencent' | 'sina' | 'eastmoney'
export type KlinePeriod = 'day' | 'week' | 'month'
export type KlineAdjust = 'none' | 'qfq' | 'hfq'

export type FeedSource = 'bili' | 'v2ex' | 'rcmd' | 'weekly' | 'rank' | 'dynamic'
/** 与 B站 qn 参数一致：16=360P、32=480P、64=720P。 */
export type MediaQuality = 16 | 32 | 64

export interface FeedItem {
  id: string
  source: FeedSource | 'favorites' | 'watchLater'
  title: string
  url: string
  /** 指向本网关的封面路径，客户端拼上 baseUrl 即可，不需要知道上游域名。 */
  cover?: string | undefined
  author?: string | undefined
  stat?: string | undefined
  durationSec?: number | undefined
  publishedAt?: string | undefined
  /** 仅 B站条目：客户端播放视频时需要带上这两个值。 */
  bvid?: string | undefined
  cid?: number | undefined
}

export interface FeedPage {
  items: FeedItem[]
  source: FeedSource
  page: number
  size: number
  hasMore: boolean
  nextCursor?: string | undefined
  /** 每周必看条目所属期号，与当前返回的集合绑定；其他来源不提供。 */
  weeklyNumber?: number | undefined
  /** 上游不可用或回退时，客户端必须展示说明，不能把热门冒充排行榜。 */
  notice?: string | undefined
  fallbackSource?: FeedSource | undefined
  cached: boolean
  retrievedAt: string
}

export interface WeeklyIssue {
  number: number
  /** 上游期名（含其提供的日期）；缺省时使用「第 N 期」。 */
  name: string
}

export interface WeeklyIssues {
  issues: WeeklyIssue[]
}

export interface FeedListOptions {
  cursor?: string | undefined
  refresh?: boolean | undefined
  /** 仅 weekly；省略时沿用最新一期。 */
  weeklyNumber?: number | undefined
}

export interface FeedProvider {
  readonly enabled: boolean
  list(source: FeedSource, page: number, size: number, options?: FeedListOptions): Promise<FeedPage>
  /** 可选以兼容尚未实现期数目录的 provider。 */
  listWeeklyIssues?(refresh?: boolean): Promise<WeeklyIssues>
}

/** 上游媒体响应：状态码、需要透传的响应头，以及尚未读取的字节流。 */
export interface MediaUpstream {
  status: number
  headers: Record<string, string>
  body: Readable | null
}

export interface VideoPart {
  cid: number
  page: number
  title: string
  durationSec: number
}

export interface VideoParts {
  bvid: string
  parts: VideoPart[]
}

export interface VideoInfo {
  bvid: string
  title: string
  author?: string
  publishedAt?: string
  description: string
}

export interface MediaProvider {
  readonly enabled: boolean
  /** 缓存信息流已经拿到的封面地址，避免封面请求再打一次上游。 */
  rememberCover(bvid: string, coverUrl: string): void
  openStream(bvid: string, cid: number | undefined, quality: MediaQuality, range?: string): Promise<MediaUpstream>
  getParts(bvid: string): Promise<VideoParts>
  getVideoInfo?(bvid: string): Promise<VideoInfo>
  openCover(bvid: string): Promise<MediaUpstream>
}
