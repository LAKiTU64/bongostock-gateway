import { basename, dirname, join } from 'node:path'
import { OWNER_ID, type GatewayConfig } from './config.js'
import { createFeedProvider, createMediaProvider, createNewsProvider, createProvider, createWatchlistStore } from './provider.js'
import { BiliAuthService } from './providers/biliAuth.js'
import { BiliFavoritesService } from './providers/biliFavorites.js'
import { BiliHistoryService } from './providers/biliHistory.js'
import { createGatewayServer } from './server.js'

function accountFile(original: string, id: string) {
  return id === OWNER_ID ? original : join(dirname(original), 'users', id, basename(original))
}

export function createConfiguredGateway(config: GatewayConfig) {
  return createGatewayServer(config, createProvider(config), createNewsProvider(config), id => {
    const options = { timeoutMs: config.feedTimeoutMs }
    const biliAuth = new BiliAuthService(accountFile(config.biliSessionFile, id), options)
    const getCookie = () => biliAuth.cookieHeader()
    const feedProvider = createFeedProvider(config, getCookie)
    const mediaProvider = createMediaProvider(config, getCookie)
    const rememberCover = (bvid: string, url: string) => mediaProvider.rememberCover(bvid, url)
    feedProvider.onCover(rememberCover)
    return {
      watchlist: createWatchlistStore(accountFile(config.watchlistFile, id)),
      feedProvider,
      mediaProvider,
      biliAuth,
      biliHistory: new BiliHistoryService(biliAuth, options),
      biliFavorites: new BiliFavoritesService(biliAuth, { ...options, rememberCover }),
    }
  })
}
