import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'

import { TtlCache } from '../cache.js'
import type { MediaProvider, MediaQuality, MediaUpstream, VideoInfo, VideoParts } from '../types.js'

const PLAYURL_URL = 'https://api.bilibili.com/x/player/playurl'
const VIEW_URL = 'https://api.bilibili.com/x/web-interface/view'
const PAGELIST_URL = 'https://api.bilibili.com/x/player/pagelist'
const BILI_REFERER = 'https://www.bilibili.com/'
// 接口和 CDN 请求使用一致的浏览器 UA 与 Referer。
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
// 实测同一张封面：原图 134 KB，加此参数后 11 KB，且 WebKit 原生支持 webp。
const COVER_SUFFIX = '@336w_190h_1c.webp'
const PASSTHROUGH_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified'] as const

export class MediaServiceError extends Error {
  constructor(message: string, readonly statusCode = 502) {
    super(message)
    this.name = 'MediaServiceError'
  }
}

interface BiliPlayUrlPayload {
  code?: number
  message?: unknown
  data?: { durl?: Array<{ url?: unknown }> }
}

interface BiliViewPayload {
  code?: number
  message?: unknown
  data?: {
    pic?: unknown
    bvid?: unknown
    title?: unknown
    owner?: { name?: unknown }
    pubdate?: unknown
    desc?: unknown
  }
}

function text(value: unknown, maxLength: number) {
  return String(value ?? '').trim().slice(0, maxLength)
}

function toHttps(url: string) {
  return url.replace(/^http:\/\//iu, 'https://')
}

function playurlKey(bvid: string, cid: number, quality: MediaQuality, cookie: string | null) {
  const scope = createHash('sha256').update(cookie ?? '').digest('hex').slice(0, 16)
  return `${bvid}:${cid}:${quality}:${scope}`
}

export class BiliMediaProvider implements MediaProvider {
  readonly enabled = true
  private readonly playurls = new TtlCache<string>()
  private readonly covers = new TtlCache<string>()
  private readonly parts = new TtlCache<VideoParts>()

  constructor(
    private readonly timeoutMs: number,
    private readonly playurlCacheMs: number,
    private readonly coverCacheMs: number,
    private readonly fetcher: typeof fetch = fetch,
    private readonly cookieProvider: () => Promise<string | null> = async () => null,
  ) {}

  rememberCover(bvid: string, coverUrl: string) {
    const url = toHttps(text(coverUrl, 300))
    if (url) this.covers.set(bvid, url, this.coverCacheMs)
  }

  async openStream(bvid: string, cid: number | undefined, quality: MediaQuality, range?: string): Promise<MediaUpstream> {
    const cookie = await this.cookieProvider()
    const resolvedCid = cid ?? await this.resolveCid(bvid, cookie)
    const headers: Record<string, string> = {
      'User-Agent': BROWSER_UA,
      'Referer': BILI_REFERER,
    }
    if (range) headers.Range = range

    let direct = await this.resolvePlayUrl(bvid, resolvedCid, quality, cookie)
    let response = await this.send(direct, headers)

    // 直链带时效签名，缓存里那条可能刚好过期；重取一次再判定失败。
    if (response.status === 403 || response.status === 404) {
      void response.body?.cancel()
      this.playurls.delete(playurlKey(bvid, resolvedCid, quality, cookie))
      direct = await this.resolvePlayUrl(bvid, resolvedCid, quality, cookie)
      response = await this.send(direct, headers)
    }

    return this.toUpstream(response, '视频流')
  }

  async openCover(bvid: string): Promise<MediaUpstream> {
    const cover = await this.resolveCover(bvid)
    const url = cover.includes('@') ? cover : `${cover}${COVER_SUFFIX}`
    const response = await this.send(url, {
      'User-Agent': BROWSER_UA,
      'Referer': BILI_REFERER,
    })
    return this.toUpstream(response, '封面图')
  }

  private async resolvePlayUrl(bvid: string, cid: number, quality: MediaQuality, cookie: string | null): Promise<string> {
    const key = playurlKey(bvid, cid, quality, cookie)
    const cached = this.playurls.get(key)
    if (cached) return cached

    const url = new URL(PLAYURL_URL)
    url.searchParams.set('bvid', bvid)
    url.searchParams.set('cid', String(cid))
    url.searchParams.set('qn', String(quality))
    // fnval=1 返回单文件 mp4，省掉 DASH 分片与 MSE 拼接。
    url.searchParams.set('fnval', '1')
    url.searchParams.set('fnver', '0')
    url.searchParams.set('fourk', '0')
    url.searchParams.set('platform', 'html5')

    const payload = await this.requestJson<BiliPlayUrlPayload>(url, 'B站播放地址', cookie)
    if (payload.code !== 0) {
      throw new MediaServiceError(`B站播放地址返回 ${payload.code ?? '未知'}：${text(payload.message, 60)}`)
    }

    const segments = payload.data?.durl
    if (segments && segments.length > 1) {
      throw new MediaServiceError('此分 P 返回多个媒体分段，暂不支持连续播放')
    }
    const direct = text(segments?.[0]?.url, 800)
    if (!direct) throw new MediaServiceError('B站未返回可播放地址')

    this.playurls.set(key, direct, this.playurlCacheMs)
    return direct
  }

  private async resolveCover(bvid: string): Promise<string> {
    const cached = this.covers.get(bvid)
    if (cached) return cached

    const payload = await this.requestVideoInfo(bvid, await this.cookieProvider())
    const pic = toHttps(text(payload.data?.pic, 300))
    if (!pic) throw new MediaServiceError('B站未返回封面地址')

    this.covers.set(bvid, pic, this.coverCacheMs)
    return pic
  }

  async getParts(bvid: string): Promise<VideoParts> {
    return this.resolveParts(bvid, await this.cookieProvider())
  }

  async getVideoInfo(bvid: string): Promise<VideoInfo> {
    const { data } = await this.requestVideoInfo(bvid, await this.cookieProvider())
    if (data?.bvid !== bvid || typeof data.title !== 'string' || !data.title.trim()) {
      throw new MediaServiceError('B站视频信息无效')
    }
    const author = typeof data.owner?.name === 'string' ? data.owner.name.trim() : ''
    const seconds = Number(data.pubdate)
    const published = new Date(seconds * 1000)
    const description = typeof data.desc === 'string' ? data.desc.trim() : ''
    return {
      bvid,
      title: data.title.trim(),
      ...(author ? { author } : {}),
      ...(seconds > 0 && Number.isFinite(published.getTime()) ? { publishedAt: published.toISOString() } : {}),
      description: description === '-' ? '' : description,
    }
  }

  private async resolveParts(bvid: string, cookie: string | null): Promise<VideoParts> {
    const key = playurlKey(bvid, 0, 16, cookie)
    const cached = this.parts.get(key)
    if (cached) return structuredClone(cached)
    const url = new URL(PAGELIST_URL)
    url.searchParams.set('bvid', bvid)
    const payload = await this.requestJson<{
      code?: number
      message?: unknown
      data?: Array<{ cid?: unknown, page?: unknown, part?: unknown, duration?: unknown }>
    }>(url, 'B站选集', cookie)
    if (payload.code !== 0) throw new MediaServiceError(`B站选集返回 ${payload.code ?? '未知'}：${text(payload.message, 60)}`)
    if (!Array.isArray(payload.data) || payload.data.length === 0) throw new MediaServiceError('B站未返回有效选集')
    const seen = new Set<number>()
    const parts = payload.data.map((row, index) => {
      const cid = Number(row.cid)
      const page = row.page === undefined ? index + 1 : Number(row.page)
      const duration = row.duration === undefined ? 0 : Number(row.duration)
      if (!Number.isSafeInteger(cid) || cid <= 0 || seen.has(cid)
        || !Number.isSafeInteger(page) || page <= 0 || !Number.isFinite(duration) || duration < 0) {
        throw new MediaServiceError('B站选集数据无效')
      }
      seen.add(cid)
      return { cid, page, title: text(row.part, 200) || `P${page}`, durationSec: duration }
    }).sort((a, b) => a.page - b.page)
    const result = { bvid, parts }
    this.parts.set(key, structuredClone(result), this.playurlCacheMs)
    return result
  }

  private async resolveCid(bvid: string, cookie: string | null): Promise<number> {
    return (await this.resolveParts(bvid, cookie)).parts[0]!.cid
  }

  private async requestVideoInfo(bvid: string, cookie: string | null): Promise<BiliViewPayload> {
    const url = new URL(VIEW_URL)
    url.searchParams.set('bvid', bvid)
    const payload = await this.requestJson<BiliViewPayload>(url, 'B站视频信息', cookie)
    if (payload.code !== 0) {
      throw new MediaServiceError(`B站视频信息返回 ${payload.code ?? '未知'}：${text(payload.message, 60)}`)
    }
    if (payload.data?.bvid !== undefined && payload.data.bvid !== bvid) {
      throw new MediaServiceError('B站视频编号不匹配')
    }
    const pic = toHttps(text(payload.data?.pic, 300))
    if (pic) this.covers.set(bvid, pic, this.coverCacheMs)
    return payload
  }

  private async send(url: string, headers: Record<string, string>): Promise<Response> {
    const controller = new AbortController()
    // 超时只覆盖到拿到响应头为止；此后是长流，中断它会掐断正在播放的视频。
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      return await this.fetcher(url, { headers, signal: controller.signal })
    } catch (error) {
      throw new MediaServiceError(`上游连接失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      clearTimeout(timer)
    }
  }

  private async requestJson<T>(url: URL, label: string, cookie: string | null = null): Promise<T> {
    const response = await this.send(url.toString(), {
      'User-Agent': BROWSER_UA,
      'Referer': BILI_REFERER,
      'Accept': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    })

    if (!response.ok) {
      void response.body?.cancel()
      throw new MediaServiceError(`${label}返回 ${response.status}`)
    }

    try {
      return await response.json() as T
    } catch {
      throw new MediaServiceError(`${label}不是有效 JSON`)
    }
  }

  private toUpstream(response: Response, label: string): MediaUpstream {
    if (response.status >= 400) {
      // 不把上游的 HTML 错误页透给播放器，否则前端只会看到一片黑屏。
      void response.body?.cancel()
      throw new MediaServiceError(`${label}上游返回 ${response.status}`)
    }

    const headers: Record<string, string> = {}
    for (const name of PASSTHROUGH_HEADERS) {
      const value = response.headers.get(name)
      if (value) headers[name] = value
    }
    if (!headers['accept-ranges']) headers['accept-ranges'] = 'bytes'

    return {
      status: response.status,
      headers,
      body: response.body ? Readable.from(response.body) : null,
    }
  }
}
