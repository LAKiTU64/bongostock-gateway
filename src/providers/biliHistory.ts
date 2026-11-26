import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { BiliAuthService } from './biliAuth.js'
import { biliRequest, BiliRequestError, record } from './biliRequest.js'
import { parseBiliIdentity, parseBiliProgress, RequestValidationError } from '../validation.js'

const HISTORY_URL = 'https://api.bilibili.com/x/web-interface/history/cursor'
const HEARTBEAT_URL = 'https://api.bilibili.com/x/click-interface/web/heartbeat'
export const MAX_HISTORY_CURSOR_LENGTH = 1024

export interface BiliHistoryItem {
  bvid: string
  cid: number
  title: string
  author: string
  page: number
  partTitle: string
  positionSec: number
  completed: boolean
  watchedAtMs: number
  durationSec: number
  cover: string
}
export interface BiliProgressReport {
  mid: string
  revision: string
  bvid: string
  cid: number
  positionSec: number
  realtimeSec: number
  completed: boolean
  startTs: number
}
export interface BiliHistoryResult {
  mid: string
  revision: string
  items: BiliHistoryItem[]
  hasMore: boolean
  nextCursor?: string
}
interface Cursor { max: number, business: string, view_at: number }
const FIRST_CURSOR: Cursor = { max: 0, business: '', view_at: 0 }
const nonnegative = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER
const positiveInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0

function cursorFields(value: unknown): Cursor | null {
  const raw = record(value)
  if (!nonnegative(raw.max) || !Number.isInteger(raw.max) || !nonnegative(raw.view_at) || !Number.isInteger(raw.view_at)) return null
  if (raw.business !== 'archive' && raw.business !== '') return null
  return { max: raw.max, business: raw.business, view_at: raw.view_at }
}

function historyItem(value: unknown): BiliHistoryItem | null {
  const raw = record(value)
  const history = record(raw.history)
  if (history.business !== 'archive' || typeof history.bvid !== 'string' || !/^BV[0-9A-Za-z]{10}$/u.test(history.bvid)) return null
  if (!positiveInt(history.cid) || !positiveInt(history.page)) return null
  if (raw.progress !== -1 && !nonnegative(raw.progress)) return null
  if (!positiveInt(raw.view_at) || raw.view_at > Math.floor(Number.MAX_SAFE_INTEGER / 1000) || !nonnegative(raw.duration)) return null
  if (typeof raw.title !== 'string' || !raw.title || typeof raw.author_name !== 'string' || typeof history.part !== 'string') return null
  return {
    bvid: history.bvid, cid: history.cid, title: raw.title.slice(0, 1000), author: raw.author_name.slice(0, 200),
    page: history.page, partTitle: history.part.slice(0, 1000), positionSec: raw.progress === -1 ? 0 : raw.progress as number,
    completed: raw.progress === -1, watchedAtMs: raw.view_at * 1000, durationSec: raw.duration,
    cover: `/v1/media/cover?bvid=${history.bvid}`,
  }
}

export class BiliHistoryService {
  private readonly fetcher: typeof fetch
  private readonly timeoutMs: number
  private readonly clock: () => number
  private readonly cursorKey = randomBytes(32)

  constructor(private readonly auth: BiliAuthService, options: { fetcher?: typeof fetch, timeoutMs?: number, clock?: () => number } = {}) {
    this.fetcher = options.fetcher ?? fetch
    this.timeoutMs = options.timeoutMs ?? 8000
    this.clock = options.clock ?? Date.now
  }

  async list(mid: string, revision: string, cursor?: string): Promise<BiliHistoryResult> {
    parseBiliIdentity({ mid, revision })
    const previous = cursor === undefined ? FIRST_CURSOR : this.decodeCursor(cursor, mid, revision)
    const snapshot = await this.auth.capture(mid, revision)
    const url = new URL(HISTORY_URL)
    url.search = new URLSearchParams({ type: 'archive', ps: '20', max: String(previous.max), business: previous.business, view_at: String(previous.view_at) }).toString()
    await this.auth.assertCurrent(snapshot)
    const { payload } = await biliRequest(this.fetcher, this.timeoutMs, url.href, { headers: { Cookie: snapshot.cookie } })
      .catch(async error => { await this.auth.assertCurrent(snapshot); throw error })
    await this.auth.assertCurrent(snapshot)
    this.checkCode(payload)
    const data = record(payload.data)
    if (!Array.isArray(data.list)) throw new BiliRequestError('B站历史接口没有返回有效列表')
    const result: BiliHistoryResult = { mid, revision, items: [], hasMore: false }
    if (data.list.length === 0) return result
    const next = cursorFields(data.cursor)
    if (!next) throw new BiliRequestError('B站历史接口没有返回有效游标')
    result.items = data.list.map(historyItem).filter((item): item is BiliHistoryItem => item !== null)
    // Filtering can leave an empty page while the upstream cursor still advances.
    result.hasMore = next.max > 0 && next.view_at > 0 && JSON.stringify(next) !== JSON.stringify(previous)
    if (result.hasMore) result.nextCursor = this.encodeCursor(next, mid, revision)
    return result
  }

  async report(input: BiliProgressReport): Promise<{ ok: true }> {
    const report = parseBiliProgress(input, this.clock())
    const snapshot = await this.auth.capture(report.mid, report.revision)
    if (!snapshot.csrf) throw new BiliRequestError('B站登录缺少 CSRF 凭据，请重新扫码。', 403)
    const body = new URLSearchParams({
      bvid: report.bvid, cid: String(report.cid), type: '3',
      played_time: String(report.completed ? -1 : Math.floor(report.positionSec)),
      realtime: String(Math.floor(report.realtimeSec)), start_ts: String(report.startTs), csrf: snapshot.csrf,
    })
    await this.auth.assertCurrent(snapshot)
    // A single attempt, always using the captured credentials, never a later login's cookies.
    const { payload } = await biliRequest(this.fetcher, this.timeoutMs, HEARTBEAT_URL, {
      method: 'POST', headers: { Cookie: snapshot.cookie, 'Content-Type': 'application/x-www-form-urlencoded' }, body,
    }).catch(async error => { await this.auth.assertCurrent(snapshot); throw error })
    await this.auth.assertCurrent(snapshot)
    this.checkCode(payload)
    return { ok: true }
  }

  private checkCode(payload: Record<string, unknown>): void {
    if (payload.code === -101 || payload.code === -111) throw new BiliRequestError('B站登录或 CSRF 凭据已失效，请重新扫码。', 403)
    if (payload.code !== 0) throw new BiliRequestError(`B站接口返回 ${payload.code ?? '未知'}`)
  }

  private encodeCursor(cursor: Cursor, mid: string, revision: string): string {
    const body = Buffer.from(JSON.stringify({ mid, revision, ...cursor })).toString('base64url')
    const signature = createHmac('sha256', this.cursorKey).update(body).digest('base64url')
    return `${body}.${signature}`
  }

  private decodeCursor(value: string, mid: string, revision: string): Cursor {
    if (typeof value !== 'string' || value.length > MAX_HISTORY_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/u.test(value)) {
      throw new RequestValidationError('历史 cursor 格式不受支持')
    }
    const [body, signature] = value.split('.') as [string, string]
    const expected = createHmac('sha256', this.cursorKey).update(body).digest('base64url')
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new RequestValidationError('历史 cursor 校验失败，请从首页重新加载')
    let decoded: Record<string, unknown>
    try { decoded = record(JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))) }
    catch { throw new RequestValidationError('历史 cursor 无效') }
    const cursor = cursorFields(decoded)
    if (!cursor) throw new RequestValidationError('历史 cursor 无效')
    if (decoded.mid !== mid || decoded.revision !== revision) throw new BiliRequestError('历史 cursor 不属于当前会话', 409)
    return cursor
  }
}
