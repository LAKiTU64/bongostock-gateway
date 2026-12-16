import type { IncomingMessage } from 'node:http'
import type { BiliProgressReport } from './providers/biliHistory.js'
import { validMid } from './providers/biliRequest.js'

import type { FeedSource, MediaQuality, NewsDepth, NewsScope, NewsSearchRequest, NewsSort, NewsTimeRange, NewsType } from './types.js'

export function normalizeMarketCode(value: unknown) {
  const code = String(value ?? '').trim().toUpperCase()
  if (!/^(?:SH|SZ|HK)\d{6}$/.test(code) && !/^US[A-Z0-9._-]{1,16}$/.test(code)) {
    throw new RequestValidationError('证券代码格式不受支持')
  }
  return code
}

export function normalizeAshareCode(value: unknown) {
  const code = normalizeMarketCode(value)
  if (!/^(?:SH|SZ)\d{6}$/.test(code)) throw new RequestValidationError('该接口只支持 SH/SZ 加 6 位数字')
  return code
}

export function parseCodes(value: unknown, maxCodes: number) {
  if (!Array.isArray(value) || value.length > maxCodes) {
    throw new RequestValidationError(`codes 必须是最多 ${maxCodes} 个证券代码的数组`)
  }

  const result: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const code = normalizeMarketCode(item)
    if (!seen.has(code)) {
      seen.add(code)
      result.push(code)
    }
  }
  return result
}

export function parseObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new RequestValidationError('请求正文必须是 JSON 对象')
  }
  return value as Record<string, unknown>
}

export function parseSearchQuery(value: unknown) {
  const query = String(value ?? '').trim()
  if (query.length === 0 || query.length > 64) throw new RequestValidationError('query 长度必须为 1～64 个字符')
  return query
}

export function parseDays(value: unknown): 1 | 5 {
  if (value === 1 || value === 5 || value === '1' || value === '5') return Number(value) as 1 | 5
  throw new RequestValidationError('days 只能是 1 或 5')
}

export function parseCount(value: unknown) {
  const count = Number(value ?? 30)
  if (!Number.isInteger(count) || count < 1 || count > 120) {
    throw new RequestValidationError('count 必须是 1～120 的整数')
  }
  return count
}

export function parseSource(value: unknown) {
  const source = value === undefined ? 'tencent' : String(value).toLowerCase()
  if (source === 'auto' || source === 'tencent' || source === 'sina' || source === 'eastmoney') return source
  throw new RequestValidationError('source 只能是 auto、tencent、sina 或 eastmoney')
}

export function parsePeriod(value: unknown) {
  const period = value === undefined ? 'day' : String(value).toLowerCase()
  if (period === 'day' || period === 'week' || period === 'month') return period
  throw new RequestValidationError('period 只能是 day、week 或 month')
}

export function parseAdjust(value: unknown) {
  const adjust = value === undefined ? 'none' : String(value).toLowerCase()
  if (adjust === 'none' || adjust === 'qfq' || adjust === 'hfq') return adjust
  throw new RequestValidationError('adjust 只能是 none、qfq 或 hfq')
}

function oneOf<T extends string>(value: unknown, fallback: T, values: readonly T[], label: string): T {
  const candidate = value === undefined ? fallback : String(value).toLowerCase()
  if (values.includes(candidate as T)) return candidate as T
  throw new RequestValidationError(`${label} 只能是 ${values.join('、')}`)
}

function optionalText(value: unknown, label: string, maxLength: number) {
  if (value === undefined || value === null) return undefined
  const text = String(value).trim()
  if (!text) return undefined
  if (text.length > maxLength) throw new RequestValidationError(`${label} 长度不能超过 ${maxLength} 个字符`)
  return text
}

export function parseNewsRequest(body: Record<string, unknown>): NewsSearchRequest {
  const scope = oneOf<NewsScope>(body.scope, 'market', ['market', 'briefing', 'security'], 'scope')
  const timeRange = oneOf<NewsTimeRange>(body.timeRange, '1d', ['1d', '3d', '7d', 'all'], 'timeRange')
  const sort = oneOf<NewsSort>(body.sort, 'default', ['default', 'newest', 'oldest'], 'sort')
  const depth = oneOf<NewsDepth>(body.depth, 'standard', ['compact', 'standard', 'extended'], 'depth')
  const preset = optionalText(body.preset, 'preset', 32) ?? (scope === 'briefing' ? 'auto' : scope === 'security' ? 'latest' : 'overview')
  const query = optionalText(body.query, 'query', 300)

  let security: { code: string, name: string } | undefined
  if (scope === 'security') {
    const raw = parseObject(body.security)
    const code = optionalText(raw.code, 'security.code', 24)
    const name = optionalText(raw.name, 'security.name', 40)
    if (!code || !name) throw new RequestValidationError('个股资讯必须提供 security.code 和 security.name')
    security = { code, name }
  }

  const allowedTypes: readonly NewsType[] = ['news', 'announcement', 'report', 'external']
  let types: NewsType[] = [...allowedTypes]
  if (body.types !== undefined) {
    if (!Array.isArray(body.types) || body.types.length === 0) throw new RequestValidationError('types 必须是非空数组')
    types = [...new Set(body.types.map(value => oneOf<NewsType>(value, 'news', allowedTypes, 'types')))]
  }

  return {
    scope,
    preset,
    ...(query ? { query } : {}),
    ...(security ? { security } : {}),
    timeRange,
    sort,
    depth,
    types,
  }
}

export function parseFeedSource(value: unknown): FeedSource {
  const source = String(value ?? 'bili').trim().toLowerCase()
  if (source === 'bili' || source === 'v2ex' || source === 'rcmd' || source === 'weekly' || source === 'rank' || source === 'dynamic') return source
  throw new RequestValidationError('source 只能是 bili / v2ex / rcmd / weekly / rank / dynamic')
}

export function parseFeedCursor(value: unknown): string | undefined {
  if (value === null || value === undefined || value === '') return undefined
  const cursor = String(value)
  if (cursor.length > 512 || !/^[A-Za-z0-9_.:-]+$/u.test(cursor)) {
    throw new RequestValidationError('cursor 格式不受支持')
  }
  return cursor
}

export function parseWeeklyNumber(value: unknown, source: FeedSource): number | undefined {
  if (value === null || value === undefined) return undefined
  if (source !== 'weekly') throw new RequestValidationError('weeklyNumber 仅支持 weekly 来源')
  if ((typeof value !== 'string' && typeof value !== 'number') || !/^[1-9]\d{0,15}$/u.test(String(value))) {
    throw new RequestValidationError('weeklyNumber 必须是正整数十进制期号')
  }
  const number = Number(value)
  if (!Number.isSafeInteger(number)) throw new RequestValidationError('weeklyNumber 必须是安全正整数')
  return number
}

export function parseFeedPage(value: unknown) {
  const page = Number(value ?? 1)
  if (!Number.isInteger(page) || page < 1 || page > 50) throw new RequestValidationError('page 必须是 1～50 的整数')
  return page
}

export function parseFeedSize(value: unknown) {
  const size = Number(value ?? 20)
  if (!Number.isInteger(size) || size < 1 || size > 50) throw new RequestValidationError('size 必须是 1～50 的整数')
  return size
}

/**
 * 只接受结构化的 bvid / cid，不接受任意 URL。
 * 媒体路由的上游地址一律由服务端自己拼，避免网关被当成开放代理。
 */
export function parseBvid(value: unknown) {
  const bvid = String(value ?? '').trim()
  if (!/^BV[0-9A-Za-z]{10}$/.test(bvid)) throw new RequestValidationError('bvid 格式不受支持')
  return bvid
}

export function parseCid(value: unknown) {
  const cid = Number(value)
  if (!Number.isInteger(cid) || cid <= 0 || cid > Number.MAX_SAFE_INTEGER) {
    throw new RequestValidationError('cid 必须是正整数')
  }
  return cid
}

export function parseMediaQuality(value: unknown): MediaQuality {
  const quality = Number(value ?? 16)
  if (quality === 16 || quality === 32 || quality === 64) return quality
  throw new RequestValidationError('qn 只能是 16、32 或 64')
}

export function clientAddress(request: IncomingMessage, trustProxy: boolean) {
  if (trustProxy) {
    const forwarded = request.headers['x-forwarded-for']
    if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0]!.trim()
  }
  return request.socket.remoteAddress ?? 'unknown'
}

export function parseBiliIdentity(value: unknown): { mid: string, revision: string } {
  const body = parseObject(value)
  if (typeof body.mid !== 'string' || !validMid(body.mid)) throw new RequestValidationError('mid 必须是正整数十进制字符串')
  if (typeof body.revision !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/u.test(body.revision)) throw new RequestValidationError('revision 格式不受支持')
  return { mid: body.mid, revision: body.revision }
}

export function parseBiliHistoryQuery(query: URLSearchParams): { mid: string, revision: string, cursor?: string } {
  for (const key of query.keys()) {
    if (!['mid', 'revision', 'cursor'].includes(key) || query.getAll(key).length !== 1) throw new RequestValidationError('历史查询包含未知或重复参数')
  }
  const identity = parseBiliIdentity({ mid: query.get('mid'), revision: query.get('revision') })
  const cursor = query.get('cursor')
  if (cursor !== null && (cursor.length === 0 || cursor.length > 1024)) throw new RequestValidationError('历史 cursor 长度不受支持')
  return { ...identity, ...(cursor !== null ? { cursor } : {}) }
}

export function parseBiliFavoriteFolderId(value: unknown): string {
  if (typeof value !== 'string' || !validMid(value)) throw new RequestValidationError('folderId 必须是正整数十进制字符串（最多 20 位）')
  return value
}

export function parseBiliFavoritesQuery(query: URLSearchParams, videos: true): { mid: string, revision: string, folderId: string, page: number }
export function parseBiliFavoritesQuery(query: URLSearchParams, videos?: false): { mid: string, revision: string }
export function parseBiliFavoritesQuery(query: URLSearchParams, videos = false) {
  const allowed = videos ? ['mid', 'revision', 'folderId', 'page'] : ['mid', 'revision']
  for (const key of query.keys()) {
    if (!allowed.includes(key) || query.getAll(key).length !== 1) throw new RequestValidationError('收藏查询包含未知或重复参数')
  }
  const identity = parseBiliIdentity({ mid: query.get('mid'), revision: query.get('revision') })
  if (!videos) return identity
  const folderId = parseBiliFavoriteFolderId(query.get('folderId'))
  const page = query.get('page') ?? '1'
  if (!/^(?:[1-9]|[1-4][0-9]|50)$/u.test(page)) throw new RequestValidationError('page 必须是 1～50 的整数')
  return { ...identity, folderId, page: Number(page) }
}

export function parseWatchLaterQuery(query: URLSearchParams) {
  for (const key of query.keys()) {
    if (!['mid', 'revision', 'page'].includes(key) || query.getAll(key).length !== 1) throw new RequestValidationError('稍后再看查询包含未知或重复参数')
  }
  const identity = parseBiliIdentity({ mid: query.get('mid'), revision: query.get('revision') })
  const page = query.get('page') ?? '1'
  if (!/^[1-9][0-9]{0,5}$/u.test(page)) throw new RequestValidationError('page 必须是正整数页码')
  return { ...identity, page: Number(page) }
}

export type WatchLaterChange = { mid: string, revision: string } & (
  { action: 'add', bvid: string } | { action: 'remove', aid: string }
)

export function parseWatchLaterChange(value: unknown): WatchLaterChange {
  const body = parseObject(value)
  const identity = parseBiliIdentity(body)
  if (Object.keys(body).length === 4) {
    if (body.action === 'add' && typeof body.bvid === 'string') return { ...identity, action: 'add', bvid: parseBvid(body.bvid) }
    if (body.action === 'remove' && typeof body.aid === 'string' && validMid(body.aid)) return { ...identity, action: 'remove', aid: body.aid }
  }
  throw new RequestValidationError('稍后再看仅支持添加一个 BV 号或移除一个 AV 号')
}

export function parseBiliProgress(value: unknown, nowMs = Date.now()): BiliProgressReport {
  const body = parseObject(value)
  const allowed = ['mid', 'revision', 'bvid', 'cid', 'positionSec', 'realtimeSec', 'completed', 'startTs']
  if (Object.keys(body).some(key => !allowed.includes(key))) throw new RequestValidationError('进度正文包含未知字段')
  const identity = parseBiliIdentity(body)
  if (typeof body.bvid !== 'string' || !/^BV[0-9A-Za-z]{10}$/u.test(body.bvid)) throw new RequestValidationError('bvid 格式不受支持')
  if (typeof body.cid !== 'number') throw new RequestValidationError('cid 必须是正整数')
  const cid = parseCid(body.cid)
  for (const key of ['positionSec', 'realtimeSec'] as const) {
    const seconds = body[key]
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0 || seconds > Number.MAX_SAFE_INTEGER) throw new RequestValidationError(`${key} 必须是有限非负秒数`)
  }
  if (typeof body.completed !== 'boolean') throw new RequestValidationError('completed 必须是布尔值')
  if (typeof body.startTs !== 'number' || !Number.isSafeInteger(body.startTs) || body.startTs <= 0 || body.startTs > Math.floor(nowMs / 1000) + 300) {
    throw new RequestValidationError('startTs 必须是有效 Unix 秒时间戳，不能超过当前时间五分钟')
  }
  return { ...identity, bvid: body.bvid, cid, positionSec: body.positionSec as number, realtimeSec: body.realtimeSec as number, completed: body.completed, startTs: body.startTs }
}

export class RequestValidationError extends Error {
  readonly statusCode = 400
}
