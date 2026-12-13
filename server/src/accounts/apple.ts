import { SignJWT, errors, importPKCS8, jwtVerify } from 'jose'
import type { JWTVerifyGetKey } from 'jose'
import type { Config } from '../config.js'
import { InvalidCredentialError, ProviderDisabledError, ProviderUnavailableError } from './providers.js'

const APPLE_ISSUER = 'https://appleid.apple.com'

export type AppleClient = {
  exchangeCode(code: string): Promise<{ refreshToken: string }>
  revoke(refreshToken: string): Promise<void>
  verifyNotification(payload: string): Promise<{ type: string; sub: string }>
}

type AppleConfig = Config['auth']['apple']

// Apple 호출 실패 로그 필드. 토큰·코드·오류 메시지는 넣지 않고 오류 종류와 HTTP 상태만 남긴다.
export function appleFailureLog(event: string, err: unknown): { event: string; error: string; status?: number } {
  return {
    event,
    error: err instanceof Error ? err.constructor.name : typeof err,
    status: err instanceof ProviderUnavailableError ? err.status : undefined,
  }
}

export async function appleClientSecret(apple: Required<AppleConfig>, now: Date): Promise<string> {
  const key = await importPKCS8(apple.keyP8, 'ES256')
  const iat = Math.floor(now.getTime() / 1000)
  return new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: apple.keyId })
    .setIssuer(apple.teamId)
    .setIssuedAt(iat)
    .setExpirationTime(iat + 300)
    .setAudience(APPLE_ISSUER)
    .setSubject(apple.clientId)
    .sign(key)
}

export function createAppleClient(apple: AppleConfig, jwks: JWTVerifyGetKey, baseUrl = APPLE_ISSUER): AppleClient {
  async function secret(): Promise<string> {
    if (!apple.keyId || !apple.keyP8) throw new ProviderDisabledError('apple key')
    return appleClientSecret(apple as Required<AppleConfig>, new Date())
  }

  async function post(path: string, fields: Record<string, string>): Promise<Response> {
    try {
      return await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields),
        signal: AbortSignal.timeout(5000),
      })
    } catch {
      throw new ProviderUnavailableError('apple unreachable')
    }
  }

  return {
    async exchangeCode(code) {
      const res = await post('/auth/token', {
        client_id: apple.clientId,
        client_secret: await secret(),
        code,
        grant_type: 'authorization_code',
      })
      if (res.status === 400) throw new InvalidCredentialError('apple rejected code')
      if (!res.ok) throw new ProviderUnavailableError(`apple status ${res.status}`, res.status)
      const body = (await res.json().catch(() => null)) as { refresh_token?: string } | null
      if (!body?.refresh_token) throw new ProviderUnavailableError('apple response without refresh_token')
      return { refreshToken: body.refresh_token }
    },

    async revoke(refreshToken) {
      const res = await post('/auth/revoke', {
        client_id: apple.clientId,
        client_secret: await secret(),
        token: refreshToken,
        token_type_hint: 'refresh_token',
      })
      if (res.status !== 200) throw new ProviderUnavailableError(`apple revoke status ${res.status}`, res.status)
    },

    async verifyNotification(payload) {
      try {
        const { payload: claims } = await jwtVerify(payload, jwks, {
          issuer: APPLE_ISSUER,
          audience: apple.clientId,
        })
        const events = JSON.parse(String(claims.events)) as { type?: unknown; sub?: unknown } | null
        if (typeof events !== 'object' || events === null) throw new InvalidCredentialError('malformed events')
        if (typeof events.type !== 'string' || typeof events.sub !== 'string') {
          throw new InvalidCredentialError('malformed events')
        }
        return { type: events.type, sub: events.sub }
      } catch (err) {
        if (err instanceof InvalidCredentialError) throw err
        if (err instanceof errors.JWKSTimeout || !(err instanceof errors.JOSEError || err instanceof SyntaxError)) {
          throw new ProviderUnavailableError('jwks fetch failed')
        }
        throw new InvalidCredentialError('invalid notification')
      }
    },
  }
}
