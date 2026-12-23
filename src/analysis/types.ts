export type AnalysisKind = 'trend' | 'finance'

export interface Reference {
  title: string
  date: string
  // Actual public time can precede an announcement's printed date.
  publishedAt?: string
  url: string
  excerpt: string
}

export interface EvidenceTable {
  title: string
  columns: string[]
  rows: string[][]
}

export interface Facts {
  code: string
  name: string
  kind: AnalysisKind
  asOf: string
  metrics: [number | null, number | null, number | null]
  overview: string
  tables: EvidenceTable[]
  references: Reference[]
  business?: string
  published?: string
}

// The same dated tables feed the model and the client's evidence view.
// The free overview is for display only, never a candidate model paragraph.
export interface Material {
  facts: Facts
  revisionData: unknown
  comparison?: { dates: string[], prices: number[] }
  // Exact values used to join optional sources. Never sent as account data.
  tradingDays?: { date: string, close: number, volume?: number }[]
  filings?: { period: string, published: string, sales: number | null }[]
}

export interface Review {
  marketAt?: string
  markdown: string
  partial?: true
  // Plain text fallback for clients predating Markdown.
  title: string
  paragraphs: string[]
  references: Reference[]
  comparison?: EvidenceTable
  tables?: EvidenceTable[]
}

export interface Supplement {
  marketAt?: string
  tables: EvidenceTable[]
  references: Reference[]
}

export type Failure = 'unavailable' | 'unauthorized' | 'balance' | 'busy' | 'invalid'
  | 'empty' | 'limit' | 'filtered' | 'interrupted' | 'timeout'

export class AnalysisError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message)
  }
}

export function ordinaryShare(code: string) {
  return /^(?:SH(?:60[0135]|688)|SZ(?:00[0123]|30[01]))\d{3}$/.test(code)
}

export const cnTime = (at: number) => new Date(at + 8 * 3600_000).toISOString().slice(0, 19) + '+08:00'
export const cnStamp = (at: number) => cnTime(at).slice(0, 16)
export const md = (date: string) => date.slice(5).replace('-', '/')

export function validDate(s: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s)
}

export function round(value: number) {
  return Math.sign(value) * Math.round((Math.abs(value) + Number.EPSILON) * 100) / 100
}

export function percent(value: number, base: number) {
  return round((value - base) / base * 100)
}

export const signed = (value: number) => (value > 0 ? '+' : '') + value.toFixed(2) + '%'
export const movement = (value: number) => value === 0 ? '持平' : (value > 0 ? '上涨 ' : '下跌 ') + Math.abs(value).toFixed(2) + '%'

export async function bounded<T>(operation: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Analysis timeout')), ms)
    })])
  } finally {
    clearTimeout(timer)
  }
}
