import type { DataEnv } from './types.js'

// 메시지에 URL과 키를 넣지 않는다(로그·last_error로 새지 않게).
export class DataFetchError extends Error {}

export async function getJson(url: string, env: DataEnv): Promise<unknown> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(env.timeoutMs) })
    if (!res.ok) {
      await res.body?.cancel()
      throw new DataFetchError(`http ${res.status}`)
    }
    return await res.json()
  } catch (err) {
    if (err instanceof DataFetchError) throw err
    const name = (err as Error)?.name
    throw new DataFetchError(name === 'TimeoutError' ? 'timeout' : name === 'SyntaxError' ? 'invalid json' : 'network error')
  }
}
