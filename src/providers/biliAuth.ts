import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { biliRequest, BiliRequestError, record, validMid } from './biliRequest.js'

const PASSPORT_BASE = 'https://passport.bilibili.com'
const NAV_URL = 'https://api.bilibili.com/x/web-interface/nav'
const KEEP_COOKIES = new Set(['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'buvid3', 'buvid4'])

export interface BiliQrcode { key: string, url: string }
export type BiliPollStatus = 'waiting' | 'scanned' | 'success' | 'expired'
export interface BiliPollResult { status: BiliPollStatus, message?: string }
export interface BiliSessionStatus { logged: boolean, nickname?: string, mid?: string, revision?: string }
/** Internal only: never serialize this object in an HTTP response. */
export interface BiliAuthSnapshot { readonly mid: string, readonly revision: string, readonly cookie: string, readonly csrf: string }
export { BiliRequestError as BiliAuthError } from './biliRequest.js'

interface Session { cookies: Record<string, string>, revision: string }

/** 登录请求和 Cookie 由网关管理；客户端只接收二维码和经 nav 校验的身份。 */
export class BiliAuthService {
  private readonly fetcher: typeof fetch
  private readonly timeoutMs: number
  private readonly clock: () => number
  private revision = randomUUID()
  private lastRaw: string | null | undefined
  private io: Promise<unknown> = Promise.resolve()
  private qrGeneration = 0
  private activeKey: string | null = null

  constructor(
    private readonly sessionFile: string,
    options: { fetcher?: typeof fetch, timeoutMs?: number, clock?: () => number } = {},
  ) {
    this.fetcher = options.fetcher ?? fetch
    this.timeoutMs = options.timeoutMs ?? 8000
    this.clock = options.clock ?? Date.now
  }

  async generateQrcode(): Promise<BiliQrcode> {
    const generation = ++this.qrGeneration
    this.activeKey = null
    const { payload } = await this.request(`${PASSPORT_BASE}/x/passport-login/web/qrcode/generate`)
    this.assertQr(generation)
    if (payload.code !== 0) throw new BiliRequestError(`B站二维码接口返回 ${payload.code ?? '未知'}`)
    const data = record(payload.data)
    const key = typeof data.qrcode_key === 'string' ? data.qrcode_key : ''
    const url = typeof data.url === 'string' ? data.url : ''
    if (!/^[A-Za-z0-9_-]{1,128}$/u.test(key) || !url) throw new BiliRequestError('B站二维码接口没有返回有效数据')
    this.activeKey = key
    return { key, url }
  }

  async poll(key: string): Promise<BiliPollResult> {
    const generation = this.qrGeneration
    this.assertQr(generation, key)
    const { payload, response } = await this.request(`${PASSPORT_BASE}/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(key)}`)
    this.assertQr(generation, key)
    if (payload.code !== 0) throw new BiliRequestError(`B站登录轮询返回 ${payload.code ?? '未知'}`)
    const data = record(payload.data)
    const code = data.code
    if (code === 0) {
      const cookies = this.parseSetCookies(response.headers.getSetCookie())
      if (!cookies.SESSDATA && typeof data.url === 'string') this.mergeUrlCookies(cookies, data.url)
      if (!cookies.SESSDATA) throw new BiliRequestError('登录成功但没有拿到登录凭据，请重新扫码。')
      const committedGeneration = await this.serial(async () => {
        this.assertQr(generation, key)
        // Consume this QR before awaiting disk I/O; duplicate polls cannot overwrite a later session.
        this.activeKey = null
        const committingGeneration = ++this.qrGeneration
        this.revision = randomUUID()
        await this.save(cookies, () => this.assertQr(committingGeneration))
        return committingGeneration
      })
      this.assertQr(committedGeneration)
      return { status: 'success' }
    }
    if (code === 86101) return { status: 'waiting' }
    if (code === 86090) return { status: 'scanned', message: '已扫码，请在手机上确认' }
    if (code === 86038) return { status: 'expired', message: '二维码已过期，请重新生成' }
    throw new BiliRequestError(`B站登录轮询返回 ${code ?? '未知'}，请重新生成二维码。`)
  }

  async cookieHeader(): Promise<string | null> {
    const session = await this.load()
    return session ? this.header(session.cookies) : null
  }

  async status(): Promise<BiliSessionStatus> {
    const session = await this.load()
    if (!session) return { logged: false }
    const identity = await this.validate(session)
    return identity ? { logged: true, ...identity, revision: session.revision } : { logged: false }
  }

  async capture(mid: string, revision: string): Promise<BiliAuthSnapshot> {
    const session = await this.load()
    if (!session) throw new BiliRequestError('B站未登录，请先扫码登录。', 403)
    if (session.revision !== revision) throw new BiliRequestError('B站会话已变化，请刷新登录状态。', 409)
    const identity = await this.validate(session)
    if (!identity) throw new BiliRequestError('B站登录已失效，请重新扫码。', 403)
    if (identity.mid !== mid) throw new BiliRequestError('B站账号不匹配，请刷新登录状态。', 409)
    return Object.freeze({ mid, revision, cookie: this.header(session.cookies), csrf: session.cookies.bili_jct ?? '' })
  }

  async assertCurrent(snapshot: Pick<BiliAuthSnapshot, 'revision'>): Promise<void> {
    const session = await this.load()
    if (!session || session.revision !== snapshot.revision || this.revision !== snapshot.revision) {
      throw new BiliRequestError('B站会话已变化，请刷新登录状态。', 409)
    }
  }

  async clear(): Promise<void> {
    // Invalidate outstanding QR/nav/history work immediately, not after the disk write.
    ++this.qrGeneration
    this.activeKey = null
    this.revision = randomUUID()
    await this.serial(() => this.save({}))
  }

  private async validate(session: Session): Promise<{ mid: string, nickname?: string } | null> {
    let payload: Record<string, unknown>
    try { ({ payload } = await this.request(NAV_URL, this.header(session.cookies))) }
    catch (error) { await this.assertCurrent(session); throw error }
    await this.assertCurrent(session)
    const data = record(payload.data)
    if (payload.code === -101 || (payload.code === 0 && data.isLogin === false)) return null
    if (payload.code !== 0) throw new BiliRequestError(`B站登录状态查询返回 ${payload.code ?? '未知'}`)
    const mid = validMid(data.mid)
    if (data.isLogin !== true || !mid) throw new BiliRequestError('B站登录状态没有返回有效账号身份')
    const nickname = typeof data.uname === 'string' ? data.uname : undefined
    return { mid, ...(nickname ? { nickname } : {}) }
  }

  private assertQr(generation: number, key?: string): void {
    if (generation !== this.qrGeneration || (key !== undefined && key !== this.activeKey)) {
      throw new BiliRequestError('二维码已被替换或登录已取消，请重新扫码。', 409)
    }
  }

  private header(cookies: Record<string, string>): string {
    return Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join('; ')
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.io.then(operation)
    this.io = result.catch(() => undefined)
    return result
  }

  /** Called only while holding the disk queue. */
  private async save(cookies: Record<string, string>, beforeCommit?: () => void): Promise<void> {
    await mkdir(dirname(this.sessionFile), { recursive: true, mode: 0o700 })
    const temporary = `${this.sessionFile}.${randomUUID()}.tmp`
    const raw = JSON.stringify({ cookies, savedAt: new Date(this.clock()).toISOString() })
    try {
      await writeFile(temporary, raw, { encoding: 'utf8', mode: 0o600 })
      await chmod(temporary, 0o600)
      beforeCommit?.()
      await rename(temporary, this.sessionFile)
      this.lastRaw = raw
    } finally {
      await rm(temporary, { force: true })
    }
  }

  private load(): Promise<Session | null> {
    return this.serial(async () => {
      let raw: string | null
      try { raw = await readFile(this.sessionFile, 'utf8') }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new BiliRequestError('无法读取 B站登录状态，请检查网关数据目录权限。')
        raw = null
      }
      if (this.lastRaw !== undefined && this.lastRaw !== raw) {
        this.revision = randomUUID()
        ++this.qrGeneration
        this.activeKey = null
      }
      this.lastRaw = raw
      if (raw === null) return null
      try {
        const parsed = record(JSON.parse(raw))
        const cookies: Record<string, string> = {}
        for (const [name, value] of Object.entries(record(parsed.cookies))) {
          if (KEEP_COOKIES.has(name) && typeof value === 'string' && !/[\r\n;]/u.test(value)) cookies[name] = value
        }
        return cookies.SESSDATA ? { cookies, revision: this.revision } : null
      } catch {
        throw new BiliRequestError('B站登录状态文件损坏，请退出登录后重新扫码。')
      }
    })
  }

  private parseSetCookies(lines: string[]): Record<string, string> {
    const cookies: Record<string, string> = {}
    for (const line of lines) {
      const pair = line.split(';')[0] ?? ''
      const eq = pair.indexOf('=')
      if (eq <= 0) continue
      const name = pair.slice(0, eq).trim()
      const value = pair.slice(eq + 1).trim()
      if (KEEP_COOKIES.has(name) && !/[\r\n;]/u.test(value)) cookies[name] = value
    }
    return cookies
  }

  private mergeUrlCookies(cookies: Record<string, string>, redirectUrl: string): void {
    try {
      const url = new URL(redirectUrl)
      for (const [name, value] of url.searchParams) {
        // Cookie 的百分号编码需要保留，不能把 URLSearchParams 解码后的值直接发给 B站。
        if (KEEP_COOKIES.has(name) && value) cookies[name] = encodeURIComponent(value)
      }
    } catch {
      // 没有合法的跳转 URL 时，由 poll 统一报告缺少凭据。
    }
  }

  private request(url: string, cookie?: string) {
    return biliRequest(this.fetcher, this.timeoutMs, url, cookie ? { headers: { Cookie: cookie } } : {})
  }
}
