import { TtlCache } from './cache.js'
import type { GatewayConfig } from './config.js'
import type { KlineAdjust, KlinePeriod, MarketProvider, NewsProvider, ProviderSource } from './types.js'
import { HttpFeedProvider } from './providers/feeds.js'
import { BiliMediaProvider } from './providers/media.js'
import { MxNewsProvider } from './providers/mxNews.js'
import { StockApiProvider } from './providers/stockApi.js'
import { TrendProvider } from './providers/trends.js'
import { WatchlistStore } from './watchlist.js'

export function createProvider(config: GatewayConfig): MarketProvider {
  const stockApi = new StockApiProvider()
  const trends = new TrendProvider(config.requestTimeoutMs, config.trendCacheMs)
  const quoteCache = new TtlCache<Awaited<ReturnType<StockApiProvider['getStocks']>>>()
  const klineCache = new TtlCache<Awaited<ReturnType<StockApiProvider['getKlines']>>>()

  return {
    async getQuotes(codes) {
      return this.getStocks(codes, 'auto')
    },
    async getStock(code, source: ProviderSource) {
      return stockApi.getStock(code, source)
    },
    async getStocks(codes, source: ProviderSource) {
      const key = `${source}:${[...codes].sort().join(',')}`
      const cached = quoteCache.get(key)
      if (cached) return cached
      const rows = await stockApi.getStocks(codes, source)
      quoteCache.set(key, rows, config.quoteCacheMs)
      return rows
    },
    search: (query, source) => stockApi.search(query, source),
    inspect: (code, source) => stockApi.inspect(code, source),
    getTrends: (code, days) => trends.get(code, days),
    async getKlines(code, count, period: KlinePeriod, adjust: KlineAdjust, source: ProviderSource) {
      const key = `${source}:${code}:${period}:${adjust}:${count}`
      const cached = klineCache.get(key)
      if (cached) return cached
      const rows = await stockApi.getKlines(code, count, period, adjust, source)
      klineCache.set(key, rows, config.klineCacheMs)
      return rows
    },
  }
}

export function createNewsProvider(config: GatewayConfig): NewsProvider {
  return new MxNewsProvider(config.mxApiKey, config.newsTimeoutMs, config.newsCacheMs)
}

export function createFeedProvider(config: GatewayConfig, cookieProvider?: () => Promise<string | null>): HttpFeedProvider {
  // Cookie 由 BiliAuthService 异步提供，未登录时返回 null， feeds 按游客身份请求。
  return new HttpFeedProvider(config.feedTimeoutMs, config.feedCacheMs, fetch, cookieProvider ?? (async () => null))
}

export function createMediaProvider(config: GatewayConfig, cookieProvider?: () => Promise<string | null>): BiliMediaProvider {
  // 建立连接和查询播放地址都复用行情那套超时；视频流本身不受它限制。
  return new BiliMediaProvider(config.requestTimeoutMs, config.mediaPlayurlCacheMs, config.mediaCoverCacheMs, fetch, cookieProvider)
}

export function createWatchlistStore(file: string, maxBodyBytes: number): WatchlistStore {
  const stockApi = new StockApiProvider()
  return new WatchlistStore(file, async (code) => {
    try {
      const quote = await stockApi.getStock(code, 'auto')
      return quote.name && quote.name !== '---' ? quote.name : undefined
    } catch {
      return undefined
    }
  }, maxBodyBytes)
}
