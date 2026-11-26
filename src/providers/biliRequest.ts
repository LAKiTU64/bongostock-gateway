const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export class BiliRequestError extends Error {
  constructor(message: string, readonly statusCode = 502) {
    super(message)
    this.name = 'BiliRequestError'
  }
}

/** Deadline includes both fetch and body decoding, even with a fetch implementation that ignores abort. */
export async function biliRequest(
  fetcher: typeof fetch, timeoutMs: number, url: string, init: RequestInit = {},
): Promise<{ payload: Record<string, unknown>, response: Response }> {
  const controller = new AbortController()
  let timer: NodeJS.Timeout | undefined
  const headers = new Headers(init.headers)
  headers.set('User-Agent', BROWSER_UA)
  headers.set('Referer', 'https://www.bilibili.com/')
  headers.set('Accept', 'application/json')
  try {
    return await Promise.race([
      (async () => {
        const response = await fetcher(url, { ...init, headers, redirect: 'error', signal: controller.signal })
        if (!response.ok) throw new BiliRequestError(`B站返回 HTTP ${response.status}`)
        let payload: unknown
        try { payload = await response.json() } catch { throw new BiliRequestError('B站返回的不是有效 JSON') }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new BiliRequestError('B站返回的不是有效 JSON 对象')
        return { payload: payload as Record<string, unknown>, response }
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new BiliRequestError('B站请求超时，请稍后重试。'))
          controller.abort()
        }, timeoutMs)
      }),
    ])
  } catch (error) {
    if (error instanceof BiliRequestError) throw error
    throw new BiliRequestError('B站连接失败，请稍后重试。')
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export function validMid(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9][0-9]{0,19}$/u.test(value)) return value
  return undefined
}
