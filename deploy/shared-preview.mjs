// Owner-only preview. Run after "pnpm build"; the production process remains the only
// writer of account data. No production database or session files are mounted.
import { request as httpRequest } from 'node:http'
import { pathToFileURL } from 'node:url'
import { loadConfig } from '../dist/src/config.js'
import { createProvider, createNewsProvider } from '../dist/src/provider.js'
import { createGatewayServer } from '../dist/src/server.js'
import { Monitor } from '../dist/src/monitor.js'
import { startMonitor } from '../dist/src/monitorFeed.js'
import { WatchlistError } from '../dist/src/watchlist.js'

function segment(value) {
  if (!value || value === '.' || value === '..') throw new WatchlistError('无效的分组或代码')
  return encodeURIComponent(value)
}

function sharedList(port, authorization) {
  async function send(path = '', method = 'GET', body) {
    const response = await fetch('http://127.0.0.1:' + port + '/v1/watchlist' + path, {
      headers: { authorization, 'content-type': 'application/json' },
      method, body: body && JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(12000),
    })
    const result = await response.json()
    if (!response.ok) throw new WatchlistError(result.error || '自选同步失败', response.status, result.code)
    if (path !== '/backups' && !path.startsWith('/monitor?') && !Array.isArray(result.groups)) {
      throw new Error('Invalid shared watchlist response')
    }
    return result
  }
  const sharedStars = {
    async codes(hadStars) {
      // Group revisions do not change when a star is toggled. Always request the full list.
      const { groups, stars = [] } = await send()
      const listed = new Set(groups.flatMap(group => group.codes))
      if (!Array.isArray(stars) || new Set(stars).size !== stars.length ||
          stars.some(code => typeof code !== 'string' || !/^(SH|SZ)\d{6}$/.test(code) || !listed.has(code))) {
        throw new WatchlistError('正式版星标列表无效', 502)
      }
      // A failed owner reconciliation can also omit "stars". Don't discard live
      // preview tracks on an ambiguous response.
      if (hadStars && stars.length === 0 && (await send('/monitor?brief=1')).count !== 0) {
        throw new WatchlistError('正式版星标暂时不可用', 502)
      }
      return stars
    },
    async set(code, value) {
      if (!value) {
        // Older owners ignore protectTargets. Check before asking them to unstar.
        const head = await send('/monitor?brief=1')
        if (!Number.isSafeInteger(head.seq)) throw new WatchlistError('正式版盯盘暂时不可用', 502)
        const state = await send('/monitor?since=' + head.seq)
        const star = state.stars.find(item => item.code === code)
        if (star?.targets.length) throw new WatchlistError('请先在正式版取消该证券的到价提醒', 409)
      }
      await send('/monitor?brief=1', 'POST', { action: 'star', code, value, protectTargets: !value })
    },
  }
  return {
    sharedStars,
    getState: () => send(),
    listBackups: async () => (await send('/backups')).snapshots,
    restore: updatedAt => send('/restore', 'POST', { updatedAt }),
    addGroup: name => send('/groups', 'POST', { name }),
    removeGroup: id => send('/groups/' + segment(id), 'DELETE'),
    addCode: (id, code) => send('/groups/' + segment(id) + '/codes', 'POST', { code }),
    removeCode: (id, code) => send('/groups/' + segment(id) + '/codes/' + segment(code), 'DELETE'),
    async replaceGroups(groups, baseUpdatedAt, format) {
      if (!Array.isArray(groups) || !Number.isSafeInteger(baseUpdatedAt) || baseUpdatedAt < 0) {
        throw new WatchlistError('请先读取云端自选')
      }
      const body = { groups, baseUpdatedAt }
      if (format === 'all') {
        try { return await send('/replace-all', 'POST', body) }
        catch (e) { if (!(e instanceof WatchlistError) || e.statusCode !== 404) throw e }
      }
      // Older owners silently truncate the ninth group on /replace.
      if (groups.length > 8) throw new WatchlistError('正式网关目前最多支持 8 个分组', 422, 'watchlist_group_limit')
      return send('/replace', 'POST', body)
    },
  }
}

function relayVideo(port, authorization) {
  return (req, res, url) => {
    // Preserve streaming/seek and the owner's in-memory session revision. Never
    // forward client cookies, proxy headers or the preview media query token.
    url.searchParams.delete('token')
    const headers = { authorization }
    for (const key of ['range', 'content-type', 'content-length']) {
      if (req.headers[key]) headers[key] = req.headers[key]
    }
    const upstream = httpRequest({
      hostname: '127.0.0.1', port, path: url.pathname + url.search, method: req.method, headers,
    }, incoming => {
      res.writeHead(incoming.statusCode, incoming.headers)
      incoming.on('error', () => res.destroy())
      incoming.pipe(res)
    })
    upstream.setTimeout(35000, () => upstream.destroy())
    upstream.on('error', () => {
      if (res.headersSent) return res.destroy()
      res.writeHead(502, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: '视频服务暂时不可用' }))
    })
    res.on('close', () => upstream.destroy())
    req.pipe(upstream)
  }
}

export function createSharedPreview(env) {
  const owner = loadConfig(env)
  const token = env.BONGOSTOCK_PREVIEW_TOKEN?.trim()
  if (!token || token.length < 32 || token === owner.token || Object.values(owner.userTokens).includes(token)) {
    throw new Error('A separate private preview token is required')
  }
  const authorization = 'Bearer ' + owner.token
  const config = { ...owner, token, userTokens: {} }
  const provider = createProvider(config)
  const watchlist = sharedList(owner.port, authorization)
  const monitor = new Monitor(env.STATE_DIRECTORY + '/monitor.json', watchlist, watchlist.sharedStars)
  const server = createGatewayServer(config, provider, createNewsProvider(config), () => ({
    monitor, watchlist, relayVideo: relayVideo(owner.port, authorization),
  }))
  startMonitor(server, [monitor], provider)
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.STATE_DIRECTORY) throw new Error('Missing preview state directory')
  const server = createSharedPreview(process.env)
  server.listen(8788, '127.0.0.1')
  process.once('SIGTERM', () => server.close())
}
