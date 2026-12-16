import { basename, dirname, join } from 'node:path'
import { OWNER_ID, type GatewayConfig } from './config.js'
import { createFeedProvider, createMediaProvider, createNewsProvider, createProvider, createWatchlistStore } from './provider.js'
import { BiliAuthService } from './providers/biliAuth.js'
import { BiliFavoritesService } from './providers/biliFavorites.js'
import { BiliWatchLaterService } from './providers/biliWatchLater.js'
import { BiliHistoryService } from './providers/biliHistory.js'
import { Monitor } from './monitor.js'
import { startMonitor } from './monitorFeed.js'
import { createGatewayServer } from './server.js'

function accountFile(original: string, id: string) {
  return id === OWNER_ID ? original : join(dirname(original), 'users', id, basename(original))
}

export function createConfiguredGateway(config: GatewayConfig) {
  const provider = createProvider(config)
  const books: Monitor[] = []
  const server = createGatewayServer(config, provider, createNewsProvider(config), id => {
    const options = { timeoutMs: config.feedTimeoutMs }
    const biliAuth = new BiliAuthService(accountFile(config.biliSessionFile, id), options)
    const getCookie = () => biliAuth.cookieHeader()
    const feedProvider = createFeedProvider(config, getCookie)
    const mediaProvider = createMediaProvider(config, getCookie)
    const rememberCover = (bvid: string, url: string) => mediaProvider.rememberCover(bvid, url)
    feedProvider.onCover(rememberCover)
    const file = accountFile(config.watchlistFile, id)
    const watchlist = createWatchlistStore(file, config.maxBodyBytes)
    const monitor = new Monitor(file + '.monitor.json', watchlist)
    books.push(monitor)
    return {
      watchlist, monitor,
      feedProvider,
      mediaProvider,
      biliAuth,
      biliWatchLater: new BiliWatchLaterService(biliAuth, { ...options, rememberCover }),
      biliHistory: new BiliHistoryService(biliAuth, options),
      biliFavorites: new BiliFavoritesService(biliAuth, { ...options, rememberCover }),
    }
  })
  startMonitor(server, books, provider)
  return server
}
