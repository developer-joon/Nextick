import http2 from 'node:http2'
import { importPKCS8, SignJWT } from 'jose'
import type { Config } from '../config.js'

export type ApnsResult =
  | { kind: 'ok' }
  | { kind: 'invalid-token'; reason: string }
  | { kind: 'retry'; reason: string }
  | { kind: 'fail'; reason: string }

// live면 실시간 현황(카드) 푸시로 보낸다.
export type SendOptions = { collapseId?: string; expiration: Date; live?: boolean; priority?: 5 | 10 }

export type ApnsClient = {
  send(
    token: string,
    env: 'sandbox' | 'production',
    payload: object,
    opts: SendOptions,
  ): Promise<ApnsResult>
  close(): Promise<void>
}

const REQUEST_TIMEOUT_MS = 5000
const JWT_MAX_AGE_MS = 50 * 60 * 1000 // Apple은 20~60분 사이 갱신을 요구한다

class AuthKeyError extends Error {}

export function createApnsClient(cfg: Config['apns']): ApnsClient {
  const sessions = new Map<string, http2.ClientHttp2Session>()
  let keyPromise: ReturnType<typeof importPKCS8> | undefined
  let jwt: { token: string; createdAt: number } | undefined

  async function authToken(): Promise<string> {
    const now = Date.now()
    if (jwt && now - jwt.createdAt < JWT_MAX_AGE_MS) return jwt.token
    keyPromise ??= importPKCS8(cfg.keyP8, 'ES256')
    let key: Awaited<typeof keyPromise>
    try {
      key = await keyPromise
    } catch {
      keyPromise = undefined // 실패를 캐시하지 않고 다음 전송에서 다시 읽는다
      throw new AuthKeyError()
    }
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: cfg.keyId })
      .setIssuer(cfg.teamId)
      .setIssuedAt(Math.floor(now / 1000))
      .sign(key)
    jwt = { token, createdAt: now }
    return token
  }

  function sessionFor(host: string): http2.ClientHttp2Session {
    const existing = sessions.get(host)
    if (existing && !existing.closed && !existing.destroyed) return existing
    const session = http2.connect(host)
    const drop = () => {
      if (sessions.get(host) === session) sessions.delete(host)
    }
    session.on('error', () => {
      drop()
      session.destroy()
    })
    session.on('close', drop)
    session.on('goaway', drop)
    sessions.set(host, session)
    return session
  }

  function classify(status: number, reason: string): ApnsResult {
    const detail = `${status} ${reason}`.trim()
    if (status === 200) return { kind: 'ok' }
    if (status === 410 || (status === 400 && (reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic'))) {
      return { kind: 'invalid-token', reason: detail }
    }
    if (status === 429 || status === 500 || status === 503) return { kind: 'retry', reason: detail }
    return { kind: 'fail', reason: detail }
  }

  async function send(
    token: string,
    env: 'sandbox' | 'production',
    payload: object,
    opts: SendOptions,
  ): Promise<ApnsResult> {
    try {
      const host = env === 'sandbox' ? cfg.sandboxHost : cfg.productionHost
      const auth = await authToken()
      const session = sessionFor(host)
      return await new Promise<ApnsResult>((resolve) => {
        let settled = false
        const finish = (r: ApnsResult) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve(r)
        }
        const req = session.request({
          ':method': 'POST',
          ':path': `/3/device/${encodeURIComponent(token)}`,
          authorization: `bearer ${auth}`,
          'apns-topic': opts.live ? `${cfg.topic}.push-type.liveactivity` : cfg.topic,
          'apns-push-type': opts.live ? 'liveactivity' : 'alert',
          'apns-priority': String(opts.priority ?? 10),
          ...(opts.collapseId ? { 'apns-collapse-id': opts.collapseId } : {}),
          'apns-expiration': String(Math.floor(opts.expiration.getTime() / 1000)),
          'content-type': 'application/json',
        })
        const timer = setTimeout(() => {
          finish({ kind: 'retry', reason: 'timeout' })
          req.close(http2.constants.NGHTTP2_CANCEL)
          session.destroy() // 응답 없는 연결은 버리고 다음 전송에서 새로 연결한다
        }, REQUEST_TIMEOUT_MS)
        let status = 0
        const chunks: Buffer[] = []
        req.on('response', (h) => {
          status = Number(h[':status'])
        })
        req.on('data', (c: Buffer) => chunks.push(c))
        req.on('end', () => {
          let reason = ''
          try {
            reason = JSON.parse(Buffer.concat(chunks).toString('utf8')).reason ?? ''
          } catch {
            /* 본문이 없거나 JSON이 아니면 reason 없음 */
          }
          finish(classify(status, reason))
        })
        req.on('error', (e) => finish({ kind: 'retry', reason: `connection: ${(e as NodeJS.ErrnoException).code ?? 'error'}` }))
        req.on('close', () => finish({ kind: 'retry', reason: 'stream closed' }))
        req.end(JSON.stringify(payload))
      })
    } catch (e) {
      if (e instanceof AuthKeyError) return { kind: 'fail', reason: 'auth-key' }
      return { kind: 'retry', reason: 'exception' }
    }
  }

  async function close(): Promise<void> {
    const open = [...sessions.values()]
    sessions.clear()
    await Promise.all(
      open.map(
        (s) =>
          new Promise<void>((resolve) => {
            if (s.destroyed) return resolve()
            s.once('close', () => resolve())
            s.close()
          }),
      ),
    )
  }

  return { send, close }
}
