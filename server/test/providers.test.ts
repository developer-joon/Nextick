import { afterEach, describe, expect, it } from 'vitest'
import {
  InvalidCredentialError,
  ProviderDisabledError,
  ProviderUnavailableError,
  verifyCredential,
  type ProviderEndpoints,
} from '../src/accounts/providers.js'
import { fakeJwks, startFakeKakao, testConfig } from './helpers.js'

const auth = testConfig().auth
const APPLE = 'https://appleid.apple.com'

describe('verifyCredential', () => {
  const closers: Array<() => Promise<void>> = []
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((c) => c()))
  })

  async function setup() {
    const apple = await fakeJwks()
    const google = await fakeJwks()
    const endpoints: ProviderEndpoints = {
      appleJwks: apple.jwks,
      googleJwks: google.jwks,
      kakaoApiBase: 'http://127.0.0.1:1',
    }
    return { apple, google, endpoints }
  }

  it('Apple: 올바른 토큰이면 sub를 돌려준다', async () => {
    const { apple, endpoints } = await setup()
    const token = await apple.sign({ iss: APPLE, aud: auth.apple.clientId, sub: 'apple-user-1' })
    expect(await verifyCredential('apple', token, auth, endpoints)).toEqual({ subject: 'apple-user-1' })
  })

  it('만료된 Apple ID 토큰은 invalid_credential', async () => {
    const { apple, endpoints } = await setup()
    const token = await apple.sign({ iss: APPLE, aud: auth.apple.clientId, sub: 'u' }, { expiresIn: '-1m' })
    await expect(verifyCredential('apple', token, auth, endpoints)).rejects.toBeInstanceOf(InvalidCredentialError)
  })

  it('Apple: aud가 번들 ID가 아니면 invalid_credential', async () => {
    const { apple, endpoints } = await setup()
    const token = await apple.sign({ iss: APPLE, aud: 'other.app', sub: 'u' })
    await expect(verifyCredential('apple', token, auth, endpoints)).rejects.toBeInstanceOf(InvalidCredentialError)
  })

  it('Google: iss가 accounts.google.com이어도 통과', async () => {
    const { google, endpoints } = await setup()
    for (const iss of ['https://accounts.google.com', 'accounts.google.com']) {
      const token = await google.sign({ iss, aud: auth.googleClientId, sub: 'g-1' })
      expect(await verifyCredential('google', token, auth, endpoints)).toEqual({ subject: 'g-1' })
    }
  })

  it('Google: aud 불일치면 invalid_credential', async () => {
    const { google, endpoints } = await setup()
    const token = await google.sign({ iss: 'https://accounts.google.com', aud: 'other', sub: 'g-1' })
    await expect(verifyCredential('google', token, auth, endpoints)).rejects.toBeInstanceOf(InvalidCredentialError)
  })

  it('Google: googleClientId가 없으면 ProviderDisabledError', async () => {
    const { endpoints } = await setup()
    await expect(
      verifyCredential('google', 'x', { ...auth, googleClientId: undefined }, endpoints),
    ).rejects.toBeInstanceOf(ProviderDisabledError)
  })

  it('카카오: app_id가 같으면 id를 문자열로 돌려준다', async () => {
    const { endpoints } = await setup()
    let seen = ''
    const kakao = await startFakeKakao((a) => {
      seen = a
      return { status: 200, body: { id: 4242, app_id: 1234 } }
    })
    closers.push(kakao.close)
    const result = await verifyCredential('kakao', 'tok', auth, { ...endpoints, kakaoApiBase: kakao.url })
    expect(result).toEqual({ subject: '4242' })
    expect(seen).toBe('Bearer tok')
  })

  it('카카오: 다른 앱의 토큰(app_id 불일치)은 invalid_credential', async () => {
    const { endpoints } = await setup()
    const kakao = await startFakeKakao(() => ({ status: 200, body: { id: 4242, app_id: 9999 } }))
    closers.push(kakao.close)
    await expect(
      verifyCredential('kakao', 'tok', auth, { ...endpoints, kakaoApiBase: kakao.url }),
    ).rejects.toBeInstanceOf(InvalidCredentialError)
  })

  it('카카오: kakaoAppId가 없으면 ProviderDisabledError', async () => {
    const { endpoints } = await setup()
    await expect(
      verifyCredential('kakao', 'tok', { ...auth, kakaoAppId: undefined }, endpoints),
    ).rejects.toBeInstanceOf(ProviderDisabledError)
  })

  it('카카오: 401이면 invalid_credential, 500이면 ProviderUnavailableError', async () => {
    const { endpoints } = await setup()
    let status = 401
    const kakao = await startFakeKakao(() => ({ status }))
    closers.push(kakao.close)
    const ep = { ...endpoints, kakaoApiBase: kakao.url }
    await expect(verifyCredential('kakao', 'tok', auth, ep)).rejects.toBeInstanceOf(InvalidCredentialError)
    status = 500
    await expect(verifyCredential('kakao', 'tok', auth, ep)).rejects.toBeInstanceOf(ProviderUnavailableError)
  })
})
