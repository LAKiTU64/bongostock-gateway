import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { URL } from 'node:url'

import { createAnalysisService } from './analysis/service.js'
import { OWNER_ID, type GatewayConfig } from './config.js'
import type { FeedProvider, MarketProvider, MediaProvider, MediaUpstream, NewsProvider } from './types.js'
import { EastmoneyNews, type NewsFeedProvider } from './providers/eastmoneyNews.js'
import type { BiliAuthService } from './providers/biliAuth.js'
import type { BiliWatchLaterService } from './providers/biliWatchLater.js'
import type { BiliHistoryService } from './providers/biliHistory.js'
import type { BiliFavoritesService } from './providers/biliFavorites.js'
import {
  clientAddress,
  parseCodes,
  parseCount,
  parseDays,
  parseAdjust,
  parseBvid,
  parseBiliHistoryQuery,
  parseBiliFavoritesQuery,
  parseBiliProgress,
  parseWatchLaterQuery,
  parseWatchLaterChange,
  parseCid,
  parseFeedCursor,
  parseFeedPage,
  parseFeedSize,
  parseFeedSource,
  parseWeeklyNumber,
  parseMediaQuality,
  parseObject,
  parsePeriod,
  parseSearchQuery,
  parseSource,
  parseNewsRequest,
  normalizeAshareCode,
  normalizeMarketCode,
  RequestValidationError,
} from './validation.js'
import { WatchlistError, type WatchlistStore } from './watchlist.js'
import type { Monitor } from './monitor.js'
import { renderWatchlistPage } from './web.js'

interface RateWindow { startedAt: number, count: number }

function json(response: ServerResponse, statusCode: number, value: unknown) {
  const body = JSON.stringify(value)
  response.statusCode = statusCode
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.end(body)
}

const WATCHLIST_COOKIE = 'bs_session'
const WATCHLIST_COOKIE_MAX_AGE = 30 * 24 * 60 * 60

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function readWatchlistCookie(request: IncomingMessage) {
  const prefix = WATCHLIST_COOKIE + '='
  const cookies = (request.headers.cookie ?? '').split(';').map(part => part.trim())
  return cookies.find(cookie => cookie.startsWith(prefix))?.slice(prefix.length)
}

async function readJson(request: IncomingMessage, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > maxBytes) throw Object.assign(new Error('请求正文过大'), { statusCode: 413 })
    chunks.push(buffer)
  }
  if (size === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    throw new RequestValidationError('请求正文不是有效 JSON')
  }
}

async function withinTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error('行情服务请求超时')), timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function requestError(error: unknown) {
  if (error instanceof RequestValidationError) return { statusCode: error.statusCode, message: error.message }
  if (error instanceof WatchlistError) return { statusCode: error.statusCode, message: error.message }
  if (error && typeof error === 'object' && 'statusCode' in error && typeof error.statusCode === 'number') {
    return { statusCode: error.statusCode, message: error instanceof Error ? error.message : '请求失败' }
  }
  // Log unexpected failures so 502s are diagnosable without exposing request bodies.
  process.stderr.write(`gateway: unexpected error: ${error instanceof Error ? error.message : String(error)}\n`)
  return { statusCode: 502, message: '行情上游暂时不可用' }
}

function html(response: ServerResponse, body: string) {
  response.statusCode = 200
  response.setHeader('Content-Type', 'text/html; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.end(body)
}

/**
 * 把上游字节流直接转发给客户端，不落内存。
 * 视频动辄几十 MB，任何「先读完整再返回」的写法都会把进程撑爆。
 */
async function pipeMedia(response: ServerResponse, upstream: MediaUpstream) {
  response.statusCode = upstream.status
  for (const [name, value] of Object.entries(upstream.headers)) {
    response.setHeader(name, value)
  }
  response.setHeader('X-Content-Type-Options', 'nosniff')

  response.setHeader('Cache-Control', 'private, no-store')

  if (!upstream.body) {
    response.end()
    return
  }

  const stream = upstream.body
  // 客户端中途关窗或拖进度条时及时断开上游，避免服务器继续空拉流量。
  response.on('close', () => stream.destroy())
  stream.on('error', () => response.destroy())
  stream.pipe(response)
}

interface AccountServices {
  /** Optional account relay, only after authentication and quota checks. */
  relayVideo?: (request: IncomingMessage, response: ServerResponse, url: URL) => void
  monitor?: Monitor
  watchlist?: WatchlistStore | undefined
  feedProvider?: FeedProvider | undefined
  mediaProvider?: MediaProvider | undefined
  biliAuth?: BiliAuthService | undefined
  biliWatchLater?: BiliWatchLaterService | undefined
  biliHistory?: BiliHistoryService | undefined
  biliFavorites?: BiliFavoritesService | undefined
}

interface GatewayAccount {
  id: string
  cookie: string
  services: AccountServices
}

export function createGatewayServer(
  config: GatewayConfig,
  provider: MarketProvider,
  newsProvider?: NewsProvider,
  createAccountServices: (id: string) => AccountServices = () => ({}),
  newsFeed: NewsFeedProvider = new EastmoneyNews(config.newsTimeoutMs),
  analysis = createAnalysisService(config.deepseekApiKey ?? '', provider, newsFeed),
): Server {
  const rateWindows = new Map<string, RateWindow>()
  const byToken = new Map<string, GatewayAccount>()
  const bySession = new Map<string, GatewayAccount>()
  for (const [id, token] of [[OWNER_ID, config.token] as const, ...Object.entries(config.userTokens ?? {})]) {
    // Preserve installed owner sessions. New accounts bind their cookie to the stable account ID.
    const cookie = digest(id === OWNER_ID ? `bongostock-watchlist:${token}` : `bongostock-user-watchlist:${id}:${token}`)
    const account = { id, cookie, services: createAccountServices(id) }
    byToken.set(digest(token), account)
    bySession.set(cookie, account)
  }

  function authenticate(request: IncomingMessage, url: URL): GatewayAccount | undefined {
    const authorization = request.headers.authorization
    const mediaTokens = url.pathname.startsWith('/v1/media/') ? url.searchParams.getAll('token') : []
    if (mediaTokens.length > 1) return
    if (authorization !== undefined) {
      if (!authorization.startsWith('Bearer ')) return
      const account = byToken.get(digest(authorization.slice(7)))
      if (mediaTokens.length && byToken.get(digest(mediaTokens[0]!)) !== account) return
      return account
    }
    if (mediaTokens.length) return byToken.get(digest(mediaTokens[0]!))
    if (url.pathname !== '/v1/watchlist' && !url.pathname.startsWith('/v1/watchlist/')) return

    const account = bySession.get(readWatchlistCookie(request) ?? '')
    const expected = request.headers['x-bongostock-account']
    // Bind mutations to the account the tab originally displayed, even if another tab switches the cookie.
    if (request.method === 'GET' && expected === undefined) return account
    return account?.id === expected ? account : undefined
  }

  const server = createServer(async (request, response) => {
    const startedAt = Date.now()
    const method = request.method ?? 'GET'
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const path = url.pathname

    const finish = () => {
      // Deliberately log only method/path/status. Never log bodies, query values or Authorization.
      process.stdout.write(`${new Date().toISOString()} ${method} ${path} ${response.statusCode} ${Date.now() - startedAt}ms\n`)
    }
    response.once('finish', finish)

    try {
      if (path === '/healthz' && method === 'GET') {
        json(response, 200, { ok: true })
        return
      }

      if (path === '/watchlist' && method === 'GET') {
        // 客户端带 ?t=<token> 打开一次，换成 HttpOnly cookie 后跳回干净地址，
        // 免得 token 留在地址栏和浏览器历史里。
        const supplied = url.searchParams.get('t')
        if (supplied !== null) {
          const account = byToken.get(digest(supplied))
          if (!account || url.searchParams.getAll('t').length !== 1) {
            json(response, 401, { error: 'unauthorized' })
            return
          }
          const secure = request.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''
          response.writeHead(302, {
            'Set-Cookie': `${WATCHLIST_COOKIE}=${account.cookie}; HttpOnly; SameSite=Lax; Path=/${secure}; Max-Age=${WATCHLIST_COOKIE_MAX_AGE}`,
            'Location': `/watchlist?account=${account.id}`,
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
          })
          response.end()
          return
        }

        const sessionAccount = bySession.get(readWatchlistCookie(request) ?? '')
        const requested = url.searchParams.get('account')
        if (requested !== null && sessionAccount?.id !== requested) {
          json(response, 401, { error: '管理页账号已切换或会话已过期，请从客户端重新打开' })
          return
        }
        html(response, renderWatchlistPage(sessionAccount?.id))
        return
      }

      if (!path.startsWith('/v1/')) {
        json(response, 404, { error: 'not_found' })
        return
      }

      const account = authenticate(request, url)
      if (!account) {
        json(response, 401, { error: 'unauthorized' })
        return
      }
      const { watchlist, monitor, feedProvider, mediaProvider, biliAuth, biliHistory, biliFavorites, biliWatchLater } = account.services

      const address = clientAddress(request, config.trustProxy)
      // 视频播放会随进度拖动产生大量 Range 请求，单独计一份配额，免得挤占行情请求。
      const isMediaRequest = path.startsWith('/v1/media/')
      const bucket = `${account.id}|${address}|${isMediaRequest ? 'media' : 'api'}`
      const quota = isMediaRequest ? config.rateLimitPerMinute * 20 : config.rateLimitPerMinute
      const now = Date.now()
      const window = rateWindows.get(bucket)
      if (!window || now - window.startedAt >= 60_000) {
        rateWindows.set(bucket, { startedAt: now, count: 1 })
      } else {
        window.count += 1
        if (window.count > quota) {
          json(response, 429, { error: 'rate_limited' })
          return
        }
      }

      if (account.services.relayVideo && (path.startsWith('/v1/bili/') || path.startsWith('/v1/media/')
        || path === '/v1/feeds' || path.startsWith('/v1/feeds/'))) {
        account.services.relayVideo(request, response, url)
        return
      }

      if (path === '/v1/capabilities' && method === 'GET') {
        json(response, 200, {
          protocol: 'bongostock-market-v1',
          quotes: true,
          search: true,
          trends: ['intraday', 'five-day'],
          klines: ['day'],
          analysis: { kinds: ['trend', 'finance'], ai: analysis.enabled, manual: true },
          newsFeed: { provider: 'eastmoney', sections: ['headlines', 'wire'], security: true, article: true },
          news: {
            enabled: newsProvider?.enabled === true,
            ...(newsProvider?.enabled === true
              ? {
                  provider: 'mx-news-search',
                  scopes: ['market', 'briefing', 'security'],
                  sorts: ['default', 'newest', 'oldest'],
                  timeRanges: ['1d', '3d', '7d', 'all'],
                  depths: ['compact', 'standard', 'extended'],
                }
              : {}),
          },
          stockApi: {
            sources: ['auto', 'tencent', 'sina', 'eastmoney'],
            methods: ['getStock', 'getStocks', 'searchStocks', 'getKlines', 'inspectStock'],
            periods: ['day', 'week', 'month'],
            adjusts: ['none', 'qfq', 'hfq'],
          },
          watchlist: watchlist !== undefined,
          ...(monitor && { monitor: true }),
        })
        return
      }

      if (path === '/v1/news/feed' && method === 'GET') {
        const params = url.searchParams
        const section = params.get('section')
        const more = params.get('more')
        const unexpected = [...params.keys()].some(key => !['section', 'more'].includes(key) || params.getAll(key).length !== 1)
        if (unexpected || (section !== 'headlines' && section !== 'wire')
          || (more !== null && !/^[0-9_]{1,41}$/.test(more))) {
          throw new RequestValidationError('资讯频道或翻页参数无效')
        }
        json(response, 200, await withinTimeout(newsFeed.feed(section, more ?? ''), config.newsTimeoutMs + 1_000))
        return
      }

      if (path === '/v1/news/security' && method === 'GET') {
        const params = url.searchParams
        const more = params.get('more')
        if (params.getAll('code').length !== 1 || params.size !== (more === null ? 1 : 2)
          || (more !== null && !/^[1-9]\d{0,2}$/.test(more))) {
          throw new RequestValidationError('证券代码或翻页参数无效')
        }
        const code = normalizeAshareCode(params.get('code'))
        json(response, 200, await withinTimeout(newsFeed.security(code, more ?? ''), config.newsTimeoutMs + 1_000))
        return
      }

      if (path === '/v1/news/article' && method === 'GET') {
        const id = url.searchParams.get('id')
        if (url.searchParams.size !== 1 || !id || !/^\d{18}$/.test(id)) {
          throw new RequestValidationError('资讯编号无效')
        }
        const article = await withinTimeout(newsFeed.article(id), config.newsTimeoutMs + 1_000)
        json(response, 200, {
          source: article.source,
          blocks: article.blocks.map(block => block.kind === 'image' ? { kind: 'image', alt: block.alt } : block),
        })
        return
      }

      if (path === '/v1/news/image' && method === 'GET') {
        const id = url.searchParams.get('id')
        const index = url.searchParams.get('index')
        if (url.searchParams.size !== 2 || !id || !/^\d{18}$/.test(id) || !index || !/^(?:0|[1-9]\d{0,2})$/.test(index)) {
          throw new RequestValidationError('图片参数无效')
        }
        json(response, 200, await withinTimeout(newsFeed.image(id, Number(index)), config.newsTimeoutMs + 1_000))
        return
      }

      // B站扫码登录：凭据只在本服务器与 B站之间流转，客户端只拿二维码内容和状态。
      if (path === '/v1/bili/qrcode' && method === 'GET') {
        if (!biliAuth) {
          json(response, 501, { error: 'B站登录未配置' })
          return
        }
        json(response, 200, await withinTimeout(biliAuth.generateQrcode(), config.feedTimeoutMs))
        return
      }

      if (path === '/v1/bili/qrcode/poll' && method === 'GET') {
        if (!biliAuth) {
          json(response, 501, { error: 'B站登录未配置' })
          return
        }
        const qrcodeKey = url.searchParams.get('key') ?? ''
        if (!/^[A-Za-z0-9_-]{1,128}$/u.test(qrcodeKey)) {
          json(response, 400, { error: '二维码 key 格式不受支持' })
          return
        }
        json(response, 200, await withinTimeout(biliAuth.poll(qrcodeKey), config.feedTimeoutMs))
        return
      }

      if (path === '/v1/bili/status' && method === 'GET') {
        if (!biliAuth) {
          json(response, 501, { error: 'B站登录未配置' })
          return
        }
        json(response, 200, await withinTimeout(biliAuth.status(), config.feedTimeoutMs))
        return
      }

      if (path === '/v1/bili/session' && method === 'DELETE') {
        if (!biliAuth) {
          json(response, 501, { error: 'B站登录未配置' })
          return
        }
        await withinTimeout(biliAuth.clear(), config.feedTimeoutMs)
        json(response, 200, { ok: true })
        return
      }

      if (path === '/v1/bili/favorites/folders' && method === 'GET') {
        if (!biliFavorites) {
          json(response, 501, { error: 'B站收藏服务未配置' })
          return
        }
        const query = parseBiliFavoritesQuery(url.searchParams)
        json(response, 200, await biliFavorites.listFolders(query.mid, query.revision))
        return
      }

      if (path === '/v1/bili/favorites/videos' && method === 'GET') {
        if (!biliFavorites) {
          json(response, 501, { error: 'B站收藏服务未配置' })
          return
        }
        const query = parseBiliFavoritesQuery(url.searchParams, true)
        json(response, 200, await biliFavorites.listVideos(query.mid, query.revision, query.folderId, query.page))
        return
      }

      if (path === '/v1/bili/watch-later' && (method === 'GET' || method === 'POST')) {
        if (!biliWatchLater) {
          json(response, 501, { error: 'B站稍后再看服务未配置' })
          return
        }
        if (method === 'GET') {
          const query = parseWatchLaterQuery(url.searchParams)
          json(response, 200, await biliWatchLater.list(query.mid, query.revision, query.page))
        } else {
          if (url.search || !/^application\/json(?:\s*;|$)/iu.test(request.headers['content-type'] ?? '')) {
            throw new RequestValidationError('稍后再看操作只接受无查询参数的 application/json 正文')
          }
          const change = parseWatchLaterChange(await readJson(request, Math.min(config.maxBodyBytes, 4096)))
          json(response, 200, await biliWatchLater.change(change))
        }
        return
      }

      if (path === '/v1/bili/history' && method === 'GET') {
        if (!biliHistory) {
          json(response, 501, { error: 'B站历史服务未配置' })
          return
        }
        const query = parseBiliHistoryQuery(url.searchParams)
        json(response, 200, await biliHistory.list(query.mid, query.revision, query.cursor))
        return
      }

      if (path === '/v1/bili/progress' && method === 'POST') {
        if (!biliHistory) {
          json(response, 501, { error: 'B站历史服务未配置' })
          return
        }
        if (url.search || !/^application\/json(?:\s*;|$)/iu.test(request.headers['content-type'] ?? '')) {
          throw new RequestValidationError('进度上报只接受无查询参数的 application/json 正文')
        }
        const report = parseBiliProgress(await readJson(request, Math.min(config.maxBodyBytes, 4096)))
        json(response, 200, await biliHistory.report(report))
        return
      }

      if (path === '/v1/feeds/weekly/issues' && method === 'GET') {
        if (!feedProvider?.enabled || !feedProvider.listWeeklyIssues) {
          json(response, 501, { error: '每周必看期数服务未配置' })
          return
        }
        for (const key of url.searchParams.keys()) {
          if (key !== 'refresh' || url.searchParams.getAll(key).length !== 1) throw new RequestValidationError('期数查询包含未知或重复参数')
        }
        const refresh = url.searchParams.get('refresh')
        if (refresh !== null && refresh !== '0' && refresh !== '1') throw new RequestValidationError('refresh 只能是 0 或 1')
        json(response, 200, await withinTimeout(feedProvider.listWeeklyIssues(refresh === '1'), config.feedTimeoutMs))
        return
      }

      if (path === '/v1/feeds' && method === 'GET') {
        if (!feedProvider?.enabled) {
          json(response, 501, { error: '信息流服务未配置' })
          return
        }
        const source = parseFeedSource(url.searchParams.get('source'))
        if (url.searchParams.getAll('weeklyNumber').length > 1) throw new RequestValidationError('weeklyNumber 不能重复')
        const weeklyNumber = parseWeeklyNumber(url.searchParams.get('weeklyNumber'), source)
        const result = await withinTimeout(
          feedProvider.list(
            source,
            parseFeedPage(url.searchParams.get('page')),
            parseFeedSize(url.searchParams.get('size')),
            { cursor: parseFeedCursor(url.searchParams.get('cursor')), refresh: url.searchParams.get('refresh') === '1', weeklyNumber },
          ),
          config.feedTimeoutMs,
        )
        json(response, 200, result)
        return
      }

      if (path === '/v1/bili/info' && method === 'GET') {
        if (!mediaProvider?.enabled || !mediaProvider.getVideoInfo) {
          json(response, 501, { error: '视频信息服务未配置' })
          return
        }
        const info = await withinTimeout(mediaProvider.getVideoInfo(parseBvid(url.searchParams.get('bvid'))), config.feedTimeoutMs)
        json(response, 200, info)
        return
      }

      if (path === '/v1/bili/parts' && method === 'GET') {
        if (!mediaProvider?.enabled) {
          json(response, 501, { error: '媒体服务未配置' })
          return
        }
        const parts = await withinTimeout(mediaProvider.getParts(parseBvid(url.searchParams.get('bvid'))), config.feedTimeoutMs)
        json(response, 200, parts)
        return
      }

      // 媒体路由刻意不套 withinTimeout：超时会把正在播放的视频流从中间掐断。
      if (path === '/v1/media/stream' && method === 'GET') {
        if (!mediaProvider?.enabled) {
          json(response, 501, { error: '媒体服务未配置' })
          return
        }
        const upstream = await mediaProvider.openStream(
          parseBvid(url.searchParams.get('bvid')),
          url.searchParams.has('cid') ? parseCid(url.searchParams.get('cid')) : undefined,
          parseMediaQuality(url.searchParams.get('qn')),
          request.headers.range,
        )
        await pipeMedia(response, upstream)
        return
      }

      if (path === '/v1/media/cover' && method === 'GET') {
        if (!mediaProvider?.enabled) {
          json(response, 501, { error: '媒体服务未配置' })
          return
        }
        const upstream = await mediaProvider.openCover(parseBvid(url.searchParams.get('bvid')))
        await pipeMedia(response, upstream)
        return
      }

      if (path === '/v1/watchlist/monitor' && (method === 'GET' || method === 'POST')) {
        if (!monitor) {
          json(response, 501, { error: '盯盘服务未启用' })
          return
        }
        if (method === 'POST') {
          await monitor.change(parseObject(await readJson(request, config.maxBodyBytes)))
        } else if (monitor.sharesStars) {
          // Membership changes don't advance the local event sequence.
          await monitor.reconcile()
        }
        const since = Number(url.searchParams.get('since') ?? -1)
        json(response, 200, await monitor.snapshot(url.searchParams.get('brief') === '1', since))
        return
      }

      if (path === '/v1/watchlist' && method === 'GET') {
        if (!watchlist) {
          json(response, 501, { error: '自选服务未启用' })
          return
        }
        const state = await watchlist.getState()
        const since = Number(url.searchParams.get('since'))
        if (Number.isFinite(since) && since > 0 && state.updatedAt <= since) {
          json(response, 200, { unchanged: true, updatedAt: state.updatedAt })
          return
        }
        // Shared lists already include the owner's stars from this same read.
        const tracked = monitor && !monitor.sharesStars ? await monitor.reconcile().catch(() => []) : []
        json(response, 200, tracked?.length ? { ...state, stars: tracked.map(t => t.code) } : state)
        return
      }

      if (path === '/v1/watchlist/backups' && method === 'GET') {
        if (!watchlist) {
          json(response, 501, { error: '自选服务未启用' })
          return
        }
        json(response, 200, { snapshots: await watchlist.listBackups() })
        return
      }

      const sendList = async (result: Promise<unknown>) => {
        const state = await result
        if (monitor) await monitor.reconcile().catch(() => console.error('monitor: reconciliation failed'))
        json(response, 200, state)
      }

      const deleteGroup = /^\/v1\/watchlist\/groups\/([^/]+)$/.exec(path)
      const deleteCode = /^\/v1\/watchlist\/groups\/([^/]+)\/codes\/([^/]+)$/.exec(path)

      if (deleteCode && method === 'DELETE') {
        if (!watchlist) {
          json(response, 501, { error: '自选服务未启用' })
          return
        }
        await sendList(watchlist.removeCode(decodeURIComponent(deleteCode[1]!), decodeURIComponent(deleteCode[2]!)))
        return
      }

      if (deleteGroup && method === 'DELETE') {
        if (!watchlist) {
          json(response, 501, { error: '自选服务未启用' })
          return
        }
        await sendList(watchlist.removeGroup(decodeURIComponent(deleteGroup[1]!)))
        return
      }

      if (method !== 'POST') {
        json(response, 405, { error: 'method_not_allowed' })
        return
      }

      const body = parseObject(await readJson(request, config.maxBodyBytes))

      if (path === '/v1/analysis') {
        if (url.search || !/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
          throw new RequestValidationError('个股分析只接受无查询参数的 application/json 正文')
        }
        json(response, 200, await analysis.request(body))
        return
      }

      if (path === '/v1/watchlist/restore') {
        if (!watchlist) {
          json(response, 501, { error: '自选服务未启用' })
          return
        }
        const updatedAt = Number(body.updatedAt)
        if (!Number.isFinite(updatedAt) || updatedAt <= 0) {
          json(response, 400, { error: '缺少有效的 updatedAt' })
          return
        }
        await sendList(watchlist.restore(updatedAt))
        return
      }

      if (path === '/v1/watchlist/replace-all' || path === '/v1/watchlist/replace') {
        if (!watchlist) {
          json(response, 501, { error: '自选服务未启用' })
          return
        }
        const baseUpdatedAt = typeof body.baseUpdatedAt === 'number' && Number.isFinite(body.baseUpdatedAt)
          ? body.baseUpdatedAt
          : undefined
        try {
          const format = path === '/v1/watchlist/replace-all' ? 'all' : 'legacy'
          await sendList(watchlist.replaceGroups(body.groups, baseUpdatedAt, format))
        } catch (error) {
          if (error instanceof WatchlistError && error.statusCode === 409) {
            json(response, 409, { error: error.message, ...await watchlist.getState() })
            return
          }
          throw error
        }
        return
      }

      if (path === '/v1/watchlist/groups' && body) {
        if (!watchlist) {
          json(response, 501, { error: '自选服务未启用' })
          return
        }
        await sendList(watchlist.addGroup(String(body.name ?? '')))
        return
      }

      const addCode = /^\/v1\/watchlist\/groups\/([^/]+)\/codes$/.exec(path)
      if (addCode) {
        if (!watchlist) {
          json(response, 501, { error: '自选服务未启用' })
          return
        }
        await sendList(watchlist.addCode(decodeURIComponent(addCode[1]!), String(body.code ?? '')))
        return
      }

      if (path === '/v1/news/search') {
        if (!newsProvider?.enabled) {
          json(response, 501, { error: '资讯服务未配置' })
          return
        }
        const result = await withinTimeout(newsProvider.search(parseNewsRequest(body)), config.newsTimeoutMs + 2_000)
        json(response, 200, result)
        return
      }

      if (path === '/v1/quotes') {
        const rows = await withinTimeout(provider.getStocks(parseCodes(body.codes, config.maxCodes), parseSource(body.source)), config.requestTimeoutMs)
        json(response, 200, { quotes: rows })
        return
      }

      if (path === '/v1/stock') {
        const row = await withinTimeout(provider.getStock(normalizeMarketCode(body.code), parseSource(body.source)), config.requestTimeoutMs)
        json(response, 200, { stock: row })
        return
      }

      if (path === '/v1/stocks') {
        const rows = await withinTimeout(provider.getStocks(parseCodes(body.codes, config.maxCodes), parseSource(body.source)), config.requestTimeoutMs)
        json(response, 200, { stocks: rows })
        return
      }

      if (path === '/v1/search' || path === '/v1/watchlist/search') {
        const rows = await withinTimeout(provider.search(parseSearchQuery(body.query), parseSource(body.source)), config.requestTimeoutMs)
        json(response, 200, { candidates: rows })
        return
      }

      if (path === '/v1/trends') {
        const code = normalizeAshareCode(body.code)
        const days = parseDays(body.days)
        const row = await withinTimeout(provider.getTrends(code, days), config.requestTimeoutMs)
        json(response, 200, { data: row })
        return
      }

      if (path === '/v1/klines') {
        const code = normalizeMarketCode(body.code)
        const period = parsePeriod(body.period)
        const adjust = parseAdjust(body.adjust)
        const rows = await withinTimeout(provider.getKlines(code, parseCount(body.count), period, adjust, parseSource(body.source)), config.requestTimeoutMs)
        json(response, 200, { klines: rows })
        return
      }

      if (path === '/v1/inspect') {
        const row = await withinTimeout(provider.inspect(normalizeMarketCode(body.code), parseSource(body.source)), config.requestTimeoutMs)
        json(response, 200, row)
        return
      }

      json(response, 404, { error: 'not_found' })
    } catch (error) {
      const detail = requestError(error)
      if (response.headersSent) {
        // 流式响应已经开始输出，状态码改不了了，只能断开连接。
        response.destroy()
        return
      }
      json(response, detail.statusCode, { error: detail.message, code: error instanceof WatchlistError ? error.code : undefined })
    }
  })

  server.requestTimeout = config.requestTimeoutMs + 2_000
  server.headersTimeout = config.requestTimeoutMs + 5_000
  return server
}
