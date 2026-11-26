import type { BiliAuthService, BiliAuthSnapshot } from './biliAuth.js'
import { biliRequest, BiliRequestError, record, validMid } from './biliRequest.js'
import type { FeedItem } from '../types.js'
import { parseBiliFavoriteFolderId, parseBiliIdentity, RequestValidationError } from '../validation.js'

const FOLDERS_URL = 'https://api.bilibili.com/x/v3/fav/folder/created/list-all'
const VIDEOS_URL = 'https://api.bilibili.com/x/v3/fav/resource/list'
const BVID_PATTERN = /^BV[0-9A-Za-z]{10}$/u
const nonnegativeInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export interface BiliFavoriteFolder {
  id: string
  title: string
  mediaCount: number
  isPrivate: boolean
}
export interface BiliFavoriteFoldersResult {
  mid: string
  revision: string
  folders: BiliFavoriteFolder[]
}
export interface BiliFavoriteVideosResult {
  mid: string
  revision: string
  folderId: string
  page: number
  items: FeedItem[]
  hasMore: boolean
  notice?: string
}

function videoItem(value: unknown): FeedItem | null {
  const raw = record(value)
  if (raw.type !== 2 || !nonnegativeInt(raw.attr) || raw.attr === 9 || raw.attr === 1) return null
  const bvid = [raw.bvid, raw.bv_id].find((value): value is string => typeof value === 'string' && BVID_PATTERN.test(value))
  if (!bvid || typeof raw.title !== 'string' || !raw.title.trim()) return null
  const author = record(raw.upper).name
  const play = record(raw.cnt_info).play
  const count = nonnegativeInt(play)
    ? play >= 100_000_000 ? `${(play / 100_000_000).toFixed(1)}亿` : play >= 10_000 ? `${(play / 10_000).toFixed(1)}万` : String(play)
    : undefined
  return {
    id: `favorites:${bvid}`, source: 'favorites', bvid, title: raw.title.trim().slice(0, 120),
    url: `https://www.bilibili.com/video/${bvid}`, cover: `/v1/media/cover?bvid=${bvid}`,
    ...(typeof author === 'string' ? { author: author.slice(0, 40) } : {}),
    ...(count !== undefined ? { stat: `${count}播放` } : {}),
    ...(nonnegativeInt(raw.duration) ? { durationSec: raw.duration } : {}),
    ...(nonnegativeInt(raw.cid) && raw.cid > 0 ? { cid: raw.cid } : {}),
  }
}

/** Read-only, uncached account lists. Every request uses one validated session snapshot. */
export class BiliFavoritesService {
  private readonly fetcher: typeof fetch
  private readonly timeoutMs: number
  private readonly rememberCover: (bvid: string, url: string) => void

  constructor(private readonly auth: BiliAuthService, options: {
    fetcher?: typeof fetch
    timeoutMs?: number
    rememberCover?: (bvid: string, url: string) => void
  } = {}) {
    this.fetcher = options.fetcher ?? fetch
    this.timeoutMs = options.timeoutMs ?? 8000
    this.rememberCover = options.rememberCover ?? (() => {})
  }

  listFolders(mid: string, revision: string): Promise<BiliFavoriteFoldersResult> {
    return this.withSnapshot(mid, revision, async snapshot => ({ mid, revision, folders: await this.folders(snapshot) }))
  }

  async listVideos(mid: string, revision: string, folderId: string, page = 1): Promise<BiliFavoriteVideosResult> {
    parseBiliFavoriteFolderId(folderId)
    if (!Number.isInteger(page) || page < 1 || page > 50) throw new RequestValidationError('page 必须是 1～50 的整数')
    return this.withSnapshot(mid, revision, snapshot => this.videos(snapshot, folderId, page))
  }

  private async withSnapshot<T>(mid: string, revision: string, operation: (snapshot: BiliAuthSnapshot) => Promise<T>): Promise<T> {
    parseBiliIdentity({ mid, revision })
    const snapshot = await this.auth.capture(mid, revision)
    try { return await operation(snapshot) }
    finally { await this.auth.assertCurrent(snapshot) }
  }

  private async videos(snapshot: BiliAuthSnapshot, folderId: string, page: number): Promise<BiliFavoriteVideosResult> {
    const { mid, revision } = snapshot
    // Recheck ownership on every page, including private folders; never cache across identities.
    const folders = await this.folders(snapshot)
    await this.auth.assertCurrent(snapshot)
    if (!folders.some(folder => folder.id === folderId)) throw new BiliRequestError('收藏夹不属于当前账号或已不可用，请刷新收藏夹。', 403)
    const data = await this.request(VIDEOS_URL, { media_id: folderId, pn: String(page), ps: '20', order: 'mtime', type: '0' }, snapshot)
    const info = record(data.info)
    if (validMid(info.id) !== folderId || validMid(info.mid) !== mid || !nonnegativeInt(info.media_count) || typeof data.has_more !== 'boolean') {
      throw new BiliRequestError('B站收藏接口没有返回有效收藏夹或分页信息')
    }
    // Null is only an empty folder when the resource response itself confirms it.
    const medias = data.medias === null && info.media_count === 0 && data.has_more === false ? [] : data.medias
    if (!Array.isArray(medias)) throw new BiliRequestError('B站收藏接口没有返回有效资源列表')
    const items: FeedItem[] = []
    const covers: Array<[string, string]> = []
    const seen = new Set<string>()
    for (const raw of medias) {
      const item = videoItem(raw)
      if (!item || seen.has(item.id)) continue
      seen.add(item.id)
      items.push(item)
      const cover = record(raw).cover
      if (typeof cover === 'string' && cover) covers.push([item.bvid!, cover])
    }
    const notices: string[] = []
    const skipped = medias.length - items.length
    if (skipped) notices.push(`本页已跳过 ${skipped} 条失效、非视频、无效或重复资源。`)
    if (page === 50 && data.has_more) notices.push('仅加载前 1000 条收藏资源，尚有更多内容，请到 B站查看。')
    await this.auth.assertCurrent(snapshot)
    for (const [bvid, cover] of covers) this.rememberCover(bvid, cover)
    return { mid, revision, folderId, page, items, hasMore: data.has_more && page < 50, ...(notices.length ? { notice: notices.join(' ') } : {}) }
  }

  private async folders(snapshot: BiliAuthSnapshot): Promise<BiliFavoriteFolder[]> {
    const data = await this.request(FOLDERS_URL, { up_mid: snapshot.mid, type: '2' }, snapshot)
    if (!nonnegativeInt(data.count)) throw new BiliRequestError('B站收藏夹接口没有返回有效数量')
    const list = data.list === null && data.count === 0 ? [] : data.list
    if (!Array.isArray(list) || (list.length === 0) !== (data.count === 0)) throw new BiliRequestError('B站收藏夹接口没有返回有效列表')
    const seen = new Set<string>()
    return list.map(value => {
      const raw = record(value)
      const id = validMid(raw.id)
      if (!id || validMid(raw.mid) !== snapshot.mid || typeof raw.title !== 'string' || !raw.title.trim() ||
          !nonnegativeInt(raw.media_count) || !nonnegativeInt(raw.attr) || seen.has(id)) {
        throw new BiliRequestError('B站收藏夹接口返回了无效或不属于当前账号的收藏夹')
      }
      seen.add(id)
      // id is the complete media_id, NOT fid. attr bit 0 denotes privacy.
      return { id, title: raw.title.slice(0, 200), mediaCount: raw.media_count, isPrivate: raw.attr % 2 === 1 }
    })
  }

  private async request(endpoint: string, query: Record<string, string>, snapshot: BiliAuthSnapshot): Promise<Record<string, unknown>> {
    const url = new URL(endpoint)
    url.search = new URLSearchParams(query).toString()
    await this.auth.assertCurrent(snapshot)
    const { payload } = await biliRequest(this.fetcher, this.timeoutMs, url.href, { headers: { Cookie: snapshot.cookie } })
      .catch(async error => { await this.auth.assertCurrent(snapshot); throw error })
    await this.auth.assertCurrent(snapshot)
    if (payload.code === -101 || payload.code === -111) throw new BiliRequestError('B站登录已失效，请重新扫码。', 403)
    // Never echo arbitrary upstream messages or code strings (which could contain credentials).
    if (payload.code !== 0) throw new BiliRequestError('B站收藏接口暂时不可用，请稍后重试。')
    if (!payload.data || typeof payload.data !== 'object' || Array.isArray(payload.data)) throw new BiliRequestError('B站收藏接口没有返回有效数据')
    return record(payload.data)
  }
}
