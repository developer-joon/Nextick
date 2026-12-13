import { createRemoteJWKSet, errors, jwtVerify } from 'jose'
import type { JWTVerifyGetKey } from 'jose'
import type { Config } from '../config.js'

export type Provider = 'apple' | 'google' | 'kakao'

export class InvalidCredentialError extends Error {}
export class ProviderDisabledError extends Error {}
// 네트워크·5xx. status는 공급자가 응답한 HTTP 상태(응답이 없었으면 없음).
export class ProviderUnavailableError extends Error {
  readonly status?: number
  constructor(message?: string, status?: number) {
    super(message)
    this.status = status
  }
}

export type ProviderEndpoints = {
  appleJwks: JWTVerifyGetKey
  googleJwks: JWTVerifyGetKey
  kakaoApiBase: string
}

export function defaultProviderEndpoints(): ProviderEndpoints {
  return {
    appleJwks: createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys')),
    googleJwks: createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs')),
    kakaoApiBase: 'https://kapi.kakao.com',
  }
}

export async function verifyCredential(
  provider: Provider,
  credential: string,
  auth: Config['auth'],
  endpoints: ProviderEndpoints,
): Promise<{ subject: string }> {
  switch (provider) {
    case 'apple':
      return verifyIdToken(credential, endpoints.appleJwks, 'https://appleid.apple.com', auth.apple.clientId)
    case 'google':
      if (!auth.googleClientId) throw new ProviderDisabledError('google')
      return verifyIdToken(
        credential,
        endpoints.googleJwks,
        ['https://accounts.google.com', 'accounts.google.com'],
        auth.googleClientId,
      )
    case 'kakao':
      if (!auth.kakaoAppId) throw new ProviderDisabledError('kakao')
      return verifyKakao(credential, auth.kakaoAppId, endpoints.kakaoApiBase)
  }
}

async function verifyIdToken(
  token: string,
  jwks: JWTVerifyGetKey,
  issuer: string | string[],
  audience: string,
): Promise<{ subject: string }> {
  try {
    const { payload } = await jwtVerify(token, jwks, { issuer, audience })
    if (!payload.sub) throw new InvalidCredentialError('no sub')
    return { subject: payload.sub }
  } catch (err) {
    if (err instanceof InvalidCredentialError) throw err
    // 키 서버에 닿지 못한 경우(타임아웃, 네트워크)는 토큰 탓이 아니다.
    if (err instanceof errors.JWKSTimeout || !(err instanceof errors.JOSEError)) {
      throw new ProviderUnavailableError('jwks fetch failed')
    }
    throw new InvalidCredentialError('invalid id token')
  }
}

async function verifyKakao(accessToken: string, appId: string, apiBase: string): Promise<{ subject: string }> {
  let res: Response
  try {
    res = await fetch(`${apiBase}/v1/user/access_token_info`, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(5000),
    })
  } catch {
    throw new ProviderUnavailableError('kakao unreachable')
  }
  if (res.status === 401 || res.status === 400) throw new InvalidCredentialError('kakao rejected token')
  if (!res.ok) throw new ProviderUnavailableError(`kakao status ${res.status}`)
  const info = (await res.json().catch(() => null)) as { id?: number | string; app_id?: number | string } | null
  if (info?.id == null || String(info.app_id) !== appId) throw new InvalidCredentialError('kakao app mismatch')
  return { subject: String(info.id) }
}
