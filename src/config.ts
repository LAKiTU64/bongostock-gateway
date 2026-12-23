export const DEFAULT_MAX_BODY_BYTES = 64 * 1024

export interface GatewayConfig {
  host: string
  port: number
  token: string
  userTokens?: Record<string, string>
  requestTimeoutMs: number
  trustProxy: boolean
  maxBodyBytes: number
  maxCodes: number
  rateLimitPerMinute: number
  quoteCacheMs: number
  trendCacheMs: number
  klineCacheMs: number
  searchCacheMs: number
  deepseekApiKey?: string
  mxApiKey: string
  newsTimeoutMs: number
  newsCacheMs: number
  feedTimeoutMs: number
  feedCacheMs: number
  mediaPlayurlCacheMs: number
  mediaCoverCacheMs: number
  watchlistFile: string
  biliSessionFile: string
}

function integer(value: string | undefined, fallback: number, min: number, max: number) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.round(parsed)))
}

export const OWNER_ID = 'owner'

function parseUserTokens(raw: string | undefined, ownerToken: string): Record<string, string> {
  if (!raw?.trim()) return {}

  let entries: unknown
  try { entries = JSON.parse(raw) }
  catch { throw new Error('BONGOSTOCK_USER_TOKENS must be a JSON object mapping user IDs to tokens') }
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
    throw new Error('BONGOSTOCK_USER_TOKENS must be a JSON object mapping user IDs to tokens')
  }

  const used = new Set([ownerToken])
  const tokens: Record<string, string> = Object.create(null)
  for (const [id, token] of Object.entries(entries)) {
    if (id === OWNER_ID || !/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(id)) {
      throw new Error('BONGOSTOCK_USER_TOKENS contains an invalid or reserved user ID')
    }
    if (typeof token !== 'string' || token.trim() !== token || token.length < 16 || /\s/u.test(token)) {
      throw new Error('BONGOSTOCK_USER_TOKENS requires tokens of at least 16 characters without whitespace')
    }
    if (used.has(token)) throw new Error('Each account requires a unique token')
    used.add(token)
    tokens[id] = token
  }
  return tokens
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const token = env.BONGOSTOCK_TOKEN?.trim() ?? ''

  if (token.length < 16) {
    throw new Error('BONGOSTOCK_TOKEN must contain at least 16 characters')
  }

  return {
    host: env.BONGOSTOCK_HOST?.trim() || '127.0.0.1',
    port: integer(env.BONGOSTOCK_PORT, 8787, 1, 65_535),
    token,
    userTokens: parseUserTokens(env.BONGOSTOCK_USER_TOKENS, token),
    requestTimeoutMs: integer(env.BONGOSTOCK_REQUEST_TIMEOUT_MS, 8_000, 1_000, 30_000),
    trustProxy: env.BONGOSTOCK_TRUST_PROXY === 'true',
    maxBodyBytes: DEFAULT_MAX_BODY_BYTES,
    maxCodes: integer(env.BONGOSTOCK_MAX_CODES, 300, 1, 1_000),
    rateLimitPerMinute: integer(env.BONGOSTOCK_RATE_LIMIT_PER_MINUTE, 120, 10, 10_000),
    quoteCacheMs: 5_000,
    trendCacheMs: 30_000,
    klineCacheMs: 5 * 60_000,
    searchCacheMs: 60 * 60_000,
    deepseekApiKey: env.BONGOSTOCK_DEEPSEEK_API_KEY?.trim() ?? '',
    mxApiKey: env.MX_APIKEY?.trim() ?? '',
    newsTimeoutMs: integer(env.BONGOSTOCK_NEWS_TIMEOUT_MS, 15_000, 2_000, 60_000),
    newsCacheMs: integer(env.BONGOSTOCK_NEWS_CACHE_MS, 5 * 60_000, 10_000, 60 * 60_000),
    feedTimeoutMs: integer(env.BONGOSTOCK_FEED_TIMEOUT_MS, 8_000, 1_000, 30_000),
    feedCacheMs: integer(env.BONGOSTOCK_FEED_CACHE_MS, 10 * 60_000, 10_000, 60 * 60_000),
    // B站直链带时效签名，缓存过久会拿到已失效的地址。
    mediaPlayurlCacheMs: integer(env.BONGOSTOCK_MEDIA_CACHE_MS, 30 * 60_000, 60_000, 120 * 60_000),
    mediaCoverCacheMs: 30 * 60_000,
    watchlistFile: env.BONGOSTOCK_WATCHLIST_FILE?.trim() || '/var/lib/bongostock-gateway/watchlist.json',
    biliSessionFile: env.BONGOSTOCK_BILI_SESSION_FILE?.trim() || '/var/lib/bongostock-gateway/bili-session.json',
  }
}
