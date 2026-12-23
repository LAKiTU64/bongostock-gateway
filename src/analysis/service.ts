import { createHash, randomBytes } from 'node:crypto'

import type { NewsFeedProvider } from '../providers/eastmoneyNews.js'
import type { MarketProvider } from '../types.js'
import { DeepSeek, ReviewError } from './deepseek.js'
import { FinanceProvider } from './finance.js'
import { ResearchProvider } from './research.js'
import { completedBefore, getTrend } from './trend.js'
import { AnalysisError, cnStamp, ordinaryShare } from './types.js'
import type { AnalysisKind, Failure, Material, Review } from './types.js'

interface SavedReview extends Review {
  reportId: string
  analysisAt: string
  generatedAt: string
}

type Action = 'facts' | 'analyze' | 'status' | 'reanalyze'

interface Snapshot {
  material: Material
  revision: string
  expires: number
  boundary: string
  review?: SavedReview
  pending?: Promise<void>
  failure?: Failure
}

interface Interpreter {
  readonly enabled: boolean
  interpret(material: Material, revision: string, now: number): Promise<Review>
}

export function createAnalysisService(key: string, provider: MarketProvider, news: NewsFeedProvider) {
  const finance = new FinanceProvider()
  const research = new ResearchProvider(finance, provider)
  return new AnalysisService(provider, new DeepSeek(key, provider, news, fetch, research), finance)
}

// One long poll fits both the desktop transport and the existing reverse proxy.
// A timeout ends this read, never the shared job and never starts another one.
async function waitForResult(job: Promise<void>) {
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([job, new Promise<void>(resolve => { timer = setTimeout(resolve, 12_000) })])
  } finally { clearTimeout(timer) }
}

// These are public company facts, not account data. Neither the account token,
// holdings, nor even a user-supplied stock name can enter an analysis.
export class AnalysisService {
  private readonly snapshots = new Map<string, Snapshot>()
  private readonly loading = new Map<string, Promise<Snapshot>>()

  constructor(
    private readonly provider: MarketProvider,
    private readonly ai: Interpreter,
    private readonly finance: Pick<FinanceProvider, 'load'> = new FinanceProvider(),
    private readonly clock = Date.now,
  ) {}

  get enabled() { return this.ai.enabled }

  private async load(code: string, kind: AnalysisKind, now: number, boundary: string): Promise<Snapshot> {
    try {
      const material = kind === 'trend' ? await getTrend(this.provider, code, now) : await this.finance.load(code, now)
      const revision = createHash('sha256').update(JSON.stringify([code, kind, material.revisionData])).digest('hex')
      const expires = now + (kind === 'trend' ? 5 : 15) * 60_000
      return { material, revision, expires, boundary }
    } catch (error) {
      if (error instanceof AnalysisError) throw error
      throw new AnalysisError(502, kind === 'trend' ? '日线数据暂时不可用' : '财报数据暂时不可用')
    }
  }

  private async facts(code: string, kind: AnalysisKind, key: string, now: number, boundary: string) {
    const current = this.snapshots.get(key)
    if (current && current.boundary === boundary && (current.expires > now || current.pending)) {
      this.snapshots.delete(key)
      this.snapshots.set(key, current)
      return current
    }
    const existing = this.loading.get(key)
    if (existing) return existing
    const request = this.load(code, kind, now, boundary).then(next => {
      // Keep the exact evidence that was reviewed when a secondary source is
      // temporarily missing. Never evict a running job to start it twice.
      const snapshot = current?.revision === next.revision && (current.review || current.pending)
        ? Object.assign(current, { expires: next.expires, boundary: next.boundary })
        : next
      this.snapshots.delete(key)
      if (this.snapshots.size >= 512) {
        const free = [...this.snapshots].find(([, v]) => !v.pending)
        if (!free) throw new AnalysisError(429, '正在分析的证券较多，请稍后再试')
        this.snapshots.delete(free[0])
      }
      this.snapshots.set(key, snapshot)
      return snapshot
    }).finally(() => this.loading.delete(key))
    this.loading.set(key, request)
    return request
  }

  private start(snapshot: Snapshot, clicked: number) {
    delete snapshot.failure
    snapshot.pending = Promise.resolve().then(() => this.ai.interpret(snapshot.material, snapshot.revision, clicked))
      .then(review => {
        // Never replace a complete report with an interrupted regeneration.
        if (review.partial && snapshot.review && !snapshot.review.partial) {
          snapshot.failure = 'interrupted'
          return
        }
        snapshot.review = {
          ...review, reportId: randomBytes(16).toString('hex'),
          analysisAt: new Date(clicked).toISOString(), generatedAt: new Date(this.clock()).toISOString(),
        }
      })
      .catch((e: unknown) => { snapshot.failure = e instanceof ReviewError ? e.reason : 'unavailable' })
      .finally(() => { delete snapshot.pending })
  }

  async request(body: Record<string, unknown>) {
    const { code, kind, action, revision, reportId } = body
    // The old client automatically issued "interpret" on mount. Deliberately
    // reject it: only the new Analyze button sends the distinct "analyze" verb.
    if (typeof code !== 'string' || !ordinaryShare(code) || (kind !== 'finance' && kind !== 'trend')
      || (action !== 'facts' && action !== 'analyze' && action !== 'reanalyze' && action !== 'status')
      || (action !== 'facts' && (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)))
      || (action === 'reanalyze' && (typeof reportId !== 'string' || !/^[a-f0-9]{32}$/.test(reportId)))
      || Object.keys(body).some(k => !['action', 'code', 'kind'].includes(k)
        && !(k === 'revision' && action !== 'facts') && !(k === 'reportId' && action === 'reanalyze'))) {
      throw new AnalysisError(400, '个股分析仅支持沪深 A 股，需指定有效的操作和分析类型')
    }
    const key = code + ':' + kind
    const now = this.clock()
    const boundary = kind === 'trend' ? completedBefore(now) : cnStamp(now).slice(0, 10)
    let snapshot = action === 'facts'
      ? await this.facts(code, kind, key, now, boundary)
      : this.snapshots.get(key)
    if (!snapshot || (action !== 'facts' && (snapshot.revision !== revision || snapshot.boundary !== boundary))) {
      throw new AnalysisError(409, '数据已更新，请刷新后再分析')
    }
    if ((action === 'analyze' || action === 'reanalyze') && !snapshot.pending && snapshot.expires <= now) {
      snapshot = await this.facts(code, kind, key, now, boundary)
      if (snapshot.revision !== revision) throw new AnalysisError(409, '数据已更新，请刷新后再分析')
    }
    // Compare against the report the reader actually saw. A replay (including
    // from another window) reads the newer result instead of billing again.
    if (action === 'reanalyze' && snapshot.review?.reportId !== reportId) {
      if (!snapshot.review) throw new AnalysisError(409, '报告已失效，请刷新后再分析')
      return this.respond(snapshot, 'facts', now)
    }
    return this.respond(snapshot, action, now)
  }

  private async respond(snapshot: Snapshot, action: Action, now: number) {
    const shared = { facts: snapshot.material.facts, revision: snapshot.revision, manual: true }
    if (!this.ai.enabled) return { ...shared, state: 'disabled' }
    // Keep the former analyze verb idempotent for complete articles.
    const start = action === 'reanalyze' || (action === 'analyze' && (!snapshot.review || snapshot.review.partial))
    if (start && !snapshot.pending) this.start(snapshot, now)
    if (action === 'status' && snapshot.pending) await waitForResult(snapshot.pending)
    if (snapshot.pending) return { ...shared, state: 'pending', ...(snapshot.review && { review: snapshot.review }) }
    if (snapshot.review) return { ...shared, state: 'ready', review: snapshot.review,
      ...(snapshot.failure ? { reason: snapshot.failure } : {}) }
    if (snapshot.failure) return { ...shared, state: 'failed', reason: snapshot.failure }
    return { ...shared, state: 'available' }
  }
}
