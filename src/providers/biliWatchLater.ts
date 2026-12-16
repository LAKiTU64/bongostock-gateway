import type { BiliAuthService, BiliAuthSnapshot } from './biliAuth.js'
import { biliRequest, BiliRequestError, record } from './biliRequest.js'
import type { FeedItem } from '../types.js'
import type { WatchLaterChange } from '../validation.js'

const ROOT = 'https://api.bilibili.com/x/v2/history/toview'
const PAGE_SIZE = 20
const positive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0

interface WatchLaterItem extends FeedItem {
  source: 'watchLater'
  bvid: string
  aid: string
  progressSec: number
}

export class BiliWatchLaterService {
  constructor(private readonly auth: BiliAuthService, private readonly options: {
    fetcher?: typeof fetch
    timeoutMs?: number
    rememberCover?: (bvid: string, url: string) => void
  } = {}) {}

  private async request(snapshot: BiliAuthSnapshot, path: string, body?: URLSearchParams) {
    await this.auth.assertCurrent(snapshot)
    const { payload } = await biliRequest(this.options.fetcher ?? fetch, this.options.timeoutMs ?? 8000, ROOT + path, {
      headers: { Cookie: snapshot.cookie },
      ...(body ? { method: 'POST', body } : {}),
    }).finally(() => this.auth.assertCurrent(snapshot))
    if (payload.code === -101 || payload.code === -111) throw new BiliRequestError('B站登录已失效，请重新扫码。', 403)
    if (payload.code === 90001) throw new BiliRequestError('稍后再看列表已满。', 422)
    if (payload.code !== 0) throw new BiliRequestError('B站稍后再看暂时不可用，请稍后重试。')
    return record(payload.data)
  }

  async list(mid: string, revision: string, page: number) {
    const snapshot = await this.auth.capture(mid, revision)
    const query = new URLSearchParams({ pn: String(page), ps: String(PAGE_SIZE), asc: '0', need_split: '1' })
    const data = await this.request(snapshot, '/web?' + query)
    const list = data.count === 0 && data.list === null ? [] : data.list
    if (!(positive(data.count) || data.count === 0) || !Array.isArray(list) || (page === 1 && data.count > 0 && !list.length)) {
      throw new BiliRequestError('B站稍后再看列表格式异常。')
    }
    const items: WatchLaterItem[] = []
    const seen = new Set<string>()
    for (const value of list) {
      const row = record(value)
      const { aid, bvid, title, duration, cid, progress } = row
      // The web list can contain section dividers (aid=-1), placeholders and unavailable videos.
      if (!positive(aid) || typeof bvid !== 'string' || !/^BV[0-9A-Za-z]{10}$/u.test(bvid) || seen.has(bvid)
        || typeof title !== 'string' || !title.trim() || (typeof row.state === 'number' && row.state < 0)) continue
      seen.add(bvid)
      const author = record(row.owner).name
      items.push({
        id: 'watchLater:' + bvid, source: 'watchLater', bvid, aid: String(aid), title: title.trim().slice(0, 120),
        url: 'https://www.bilibili.com/video/' + bvid, cover: '/v1/media/cover?bvid=' + bvid,
        progressSec: progress === -1 || positive(progress) ? progress : 0,
        ...(positive(duration) ? { durationSec: duration } : {}),
        ...(positive(cid) ? { cid } : {}),
        ...(typeof author === 'string' ? { author: author.slice(0, 40) } : {}),
      })
      if (typeof row.pic === 'string' && row.pic) this.options.rememberCover?.(bvid, row.pic)
    }
    return { mid, revision, page, items, hasMore: page * PAGE_SIZE < data.count && list.length > 0 }
  }

  async change(change: WatchLaterChange) {
    const snapshot = await this.auth.capture(change.mid, change.revision)
    if (!snapshot.csrf) throw new BiliRequestError('B站登录缺少 CSRF 凭据，请重新扫码。', 403)
    const body = new URLSearchParams({ csrf: snapshot.csrf })
    if (change.action === 'add') body.set('bvid', change.bvid)
    else body.set('aid', change.aid)
    await this.request(snapshot, change.action === 'add' ? '/add' : '/del', body)
    return { mid: change.mid, revision: change.revision, ok: true }
  }
}
