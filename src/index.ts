import { loadConfig } from './config.js'
import { BiliAuthService } from './providers/biliAuth.js'
import { BiliHistoryService } from './providers/biliHistory.js'
import { BiliFavoritesService } from './providers/biliFavorites.js'
import { createFeedProvider, createMediaProvider, createNewsProvider, createProvider, createWatchlistStore } from './provider.js'
import { createGatewayServer } from './server.js'

const config = loadConfig()
const biliAuth = new BiliAuthService(config.biliSessionFile, { timeoutMs: config.feedTimeoutMs })
const mediaProvider = createMediaProvider(config, () => biliAuth.cookieHeader())
const feedProvider = createFeedProvider(config, () => biliAuth.cookieHeader())
// 信息流顺手把封面地址交给媒体模块，封面请求就不必再查一次上游。
feedProvider.onCover((bvid, coverUrl) => mediaProvider.rememberCover(bvid, coverUrl))

const server = createGatewayServer(
  config,
  createProvider(config),
  createNewsProvider(config),
  createWatchlistStore(config),
  feedProvider,
  mediaProvider,
  biliAuth,
  new BiliHistoryService(biliAuth, { timeoutMs: config.feedTimeoutMs }),
  new BiliFavoritesService(biliAuth, {
    timeoutMs: config.feedTimeoutMs,
    rememberCover: (bvid, coverUrl) => mediaProvider.rememberCover(bvid, coverUrl),
  }),
)

server.listen(config.port, config.host, () => {
  process.stdout.write(`BongoStock gateway listening on http://${config.host}:${config.port}\n`)
})

function shutdown(signal: string) {
  process.stdout.write(`${signal}: shutting down\n`)
  server.close(error => {
    if (error) {
      process.stderr.write(`${error.message}\n`)
      process.exitCode = 1
    }
  })
}

process.once('SIGINT', () => shutdown('SIGINT'))
process.once('SIGTERM', () => shutdown('SIGTERM'))
