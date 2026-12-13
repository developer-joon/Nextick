import { afterEach, beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type pg from 'pg'
import { buildApp } from '../src/app.js'
import type { AppleClient } from '../src/accounts/apple.js'
import { ProviderUnavailableError } from '../src/accounts/providers.js'
import { createTestUser, fakeJwks, resetDb, startFakeKakao, testConfig, testPool } from './helpers.js'

const APPLE = 'https://appleid.apple.com'
const GOOGLE = 'https://accounts.google.com'
const auth = testConfig().auth
const consent = { termsVersion: '2026-12-06', ageConfirmed: true }

let pool: pg.Pool
beforeAll(() => {
  pool = testPool()
})
afterAll(async () => {
  await pool.end()
})
beforeEach(async () => {
  await resetDb(pool)
})

const closers: Array<() => Promise<void>> = []
afterEach(async () => {
  await Promise.all(closers.splice(0).map((c) => c()))
})

async function setup(opts: { kakao?: boolean; exchange?: AppleClient['exchangeCode']; config?: ReturnType<typeof testConfig> } = {}) {
  const appleKeys = await fakeJwks()
  const googleKeys = await fakeJwks()
  let kakaoApiBase = 'http://127.0.0.1:1'
  if (opts.kakao) {
    const kakao = await startFakeKakao((a) => ({
      status: 200,
      body: { id: a.replace('Bearer ', '') === 'kakao-token' ? 777 : 888, app_id: 1234 },
    }))
    closers.push(kakao.close)
    kakaoApiBase = kakao.url
  }
  const exchanged: string[] = []
  const apple: AppleClient = {
    exchangeCode:
      opts.exchange ??
      (async (code) => {
        exchanged.push(code)
        return { refreshToken: `apple-rt-${code}` }
      }),
    revoke: async () => {},
    verifyNotification: async () => ({ type: '', sub: '' }),
  }
  const app = buildApp({
    config: opts.config ?? testConfig(),
    pool,
    providers: { appleJwks: appleKeys.jwks, googleJwks: googleKeys.jwks, kakaoApiBase },
    apple,
  })
  const googleToken = (sub: string) => googleKeys.sign({ iss: GOOGLE, aud: auth.googleClientId, sub })
  const appleToken = (sub: string, expiresIn?: string) =>
    appleKeys.sign({ iss: APPLE, aud: auth.apple.clientId, sub }, { expiresIn })
  const login = (payload: object) => app.inject({ method: 'POST', url: '/v1/auth/login', payload })
  return { app, googleToken, appleToken, login, exchanged }
}

const userCount = async () => Number((await pool.query('select count(*) from users')).rows[0].count)

describe('POST /v1/auth/login', () => {
  it('새 Google 계정이고 동의가 없으면 signup_required이고 users가 늘지 않는다', async () => {
    const { login, googleToken } = await setup()
    const r = await login({ provider: 'google', credential: await googleToken('g1') })
    expect(r.statusCode).toBe(200)
    expect(r.json()).toEqual({ status: 'signup_required', termsVersion: '2026-12-06' })
    expect(await userCount()).toBe(0)
  })

  it('동의와 함께 다시 보내면 가입되고 isNew true, 닉네임이 있다', async () => {
    const { login, googleToken } = await setup()
    const r = await login({ provider: 'google', credential: await googleToken('g1'), consent })
    expect(r.statusCode).toBe(200)
    const body = r.json()
    expect(body).toMatchObject({ status: 'signed_in', isNew: true })
    expect(body.accessToken).toBeTruthy()
    expect(body.refreshToken).toBeTruthy()
    expect(body.user.nickname).toBeTruthy()
    const row = (await pool.query('select terms_version, terms_agreed_at, age_confirmed_at from users where id = $1', [body.user.id])).rows[0]
    expect(row.terms_version).toBe('2026-12-06')
    expect(row.terms_agreed_at).not.toBeNull()
    expect(row.age_confirmed_at).not.toBeNull()
  })

  it('ageConfirmed false면 400 consent_invalid', async () => {
    const { login, googleToken } = await setup()
    const r = await login({
      provider: 'google',
      credential: await googleToken('g1'),
      consent: { ...consent, ageConfirmed: false },
    })
    expect(r.statusCode).toBe(400)
    expect(r.json()).toEqual({ error: 'consent_invalid' })
    expect(await userCount()).toBe(0)
  })

  it('termsVersion이 다르면 400 consent_invalid', async () => {
    const { login, googleToken } = await setup()
    const r = await login({
      provider: 'google',
      credential: await googleToken('g1'),
      consent: { ...consent, termsVersion: '2020-01-01' },
    })
    expect(r.statusCode).toBe(400)
    expect(r.json()).toEqual({ error: 'consent_invalid' })
  })

  it('기존 계정은 동의 없이 signed_in, isNew false, 같은 user id', async () => {
    const { login, googleToken } = await setup()
    const first = (await login({ provider: 'google', credential: await googleToken('g1'), consent })).json()
    const again = await login({ provider: 'google', credential: await googleToken('g1') })
    expect(again.statusCode).toBe(200)
    expect(again.json()).toMatchObject({ status: 'signed_in', isNew: false })
    expect(again.json().user.id).toBe(first.user.id)
    expect(await userCount()).toBe(1)
  })

  it('같은 공급자 계정의 동시 가입은 사용자 하나', async () => {
    const { login, googleToken } = await setup()
    const token = await googleToken('g1')
    const [a, b] = await Promise.all([
      login({ provider: 'google', credential: token, consent }),
      login({ provider: 'google', credential: token, consent }),
    ])
    expect(a.statusCode).toBe(200)
    expect(b.statusCode).toBe(200)
    expect(a.json().user.id).toBe(b.json().user.id)
    expect(await userCount()).toBe(1)
  })

  it('같은 sub라도 공급자가 다르면 다른 계정', async () => {
    const { login, googleToken, appleToken } = await setup()
    const g = (await login({ provider: 'google', credential: await googleToken('same'), consent })).json()
    const a = (
      await login({ provider: 'apple', credential: await appleToken('same'), authorizationCode: 'c1', consent })
    ).json()
    expect(a.user.id).not.toBe(g.user.id)
    expect(await userCount()).toBe(2)
  })

  it('새 Apple 계정에 authorizationCode가 없으면 400 authorization_code_required', async () => {
    const { login, appleToken } = await setup()
    const r = await login({ provider: 'apple', credential: await appleToken('a1'), consent })
    expect(r.statusCode).toBe(400)
    expect(r.json()).toEqual({ error: 'authorization_code_required' })
    expect(await userCount()).toBe(0)
  })

  it('새 Apple 계정은 코드 교환한 refresh token을 identities에 저장한다', async () => {
    const { login, appleToken, exchanged } = await setup()
    const r = await login({ provider: 'apple', credential: await appleToken('a1'), authorizationCode: 'code1', consent })
    expect(r.statusCode).toBe(200)
    expect(exchanged).toEqual(['code1'])
    const row = (await pool.query("select apple_refresh_token from identities where provider = 'apple' and subject = 'a1'")).rows[0]
    expect(row.apple_refresh_token).toBe('apple-rt-code1')
  })

  it('코드 교환 실패면 계정을 만들지 않는다', async () => {
    const { login, appleToken } = await setup({
      exchange: async () => {
        throw new ProviderUnavailableError('apple down')
      },
    })
    const r = await login({ provider: 'apple', credential: await appleToken('a1'), authorizationCode: 'code1', consent })
    expect(r.statusCode).toBe(502)
    expect(r.json()).toEqual({ error: 'provider_unavailable' })
    expect(await userCount()).toBe(0)
  })

  it('코드 교환 실패는 상태·오류 종류만 apple_exchange_failed로 기록한다(신규·기존 계정 모두)', async () => {
    let fail = false
    const { app, login, appleToken } = await setup({
      exchange: async (code) => {
        if (fail) throw new ProviderUnavailableError('apple status 503', 503)
        return { refreshToken: `apple-rt-${code}` }
      },
    })
    const logged = vi.spyOn(app.log, 'error').mockImplementation(() => {})
    try {
      await login({ provider: 'apple', credential: await appleToken('a1'), authorizationCode: 'c1', consent })
      await pool.query("update identities set apple_refresh_token = null where subject = 'a1'")
      fail = true
      await login({ provider: 'apple', credential: await appleToken('a1'), authorizationCode: 'secret-code' })
      await login({ provider: 'apple', credential: await appleToken('a2'), authorizationCode: 'secret-code', consent })
      expect(logged.mock.calls).toEqual([
        [{ event: 'apple_exchange_failed', error: 'ProviderUnavailableError', status: 503 }],
        [{ event: 'apple_exchange_failed', error: 'ProviderUnavailableError', status: 503 }],
      ])
    } finally {
      logged.mockRestore()
    }
  })

  it('기존 Apple 계정에 저장된 토큰이 없으면 코드를 교환해 저장하고, 교환이 실패해도 로그인은 성공한다', async () => {
    let fail = false
    const { login, appleToken } = await setup({
      exchange: async (code) => {
        if (fail) throw new Error('boom')
        return { refreshToken: `apple-rt-${code}` }
      },
    })
    await login({ provider: 'apple', credential: await appleToken('a1'), authorizationCode: 'c1', consent })
    const stored = async () =>
      (await pool.query("select apple_refresh_token from identities where subject = 'a1'")).rows[0].apple_refresh_token
    await pool.query("update identities set apple_refresh_token = null where subject = 'a1'")
    const r = await login({ provider: 'apple', credential: await appleToken('a1'), authorizationCode: 'c2' })
    expect(r.json()).toMatchObject({ status: 'signed_in', isNew: false })
    expect(await stored()).toBe('apple-rt-c2')

    await pool.query("update identities set apple_refresh_token = null where subject = 'a1'")
    fail = true
    const failed = await login({ provider: 'apple', credential: await appleToken('a1'), authorizationCode: 'c3' })
    expect(failed.statusCode).toBe(200)
    expect(failed.json().status).toBe('signed_in')
    expect(await stored()).toBeNull()
  })

  it('만료된 Apple ID 토큰은 invalid_credential', async () => {
    const { login, appleToken } = await setup()
    const r = await login({ provider: 'apple', credential: await appleToken('a1', '-1m'), authorizationCode: 'c', consent })
    expect(r.statusCode).toBe(401)
    expect(r.json()).toEqual({ error: 'invalid_credential' })
  })

  it('카카오 설정이 없으면 503 provider_disabled', async () => {
    const config = testConfig()
    config.auth = { ...config.auth, kakaoAppId: undefined }
    const { login } = await setup({ config })
    const r = await login({ provider: 'kakao', credential: 'kakao-token' })
    expect(r.statusCode).toBe(503)
    expect(r.json()).toEqual({ error: 'provider_disabled' })
  })

  it('카카오: 가입 후 같은 회원번호로 다시 로그인', async () => {
    const { login } = await setup({ kakao: true })
    const a = (await login({ provider: 'kakao', credential: 'kakao-token', consent })).json()
    const b = (await login({ provider: 'kakao', credential: 'kakao-token' })).json()
    expect(b.user.id).toBe(a.user.id)
  })
})

describe('refresh / logout', () => {
  it('refresh는 새 쌍을 주고, 잘못된 토큰은 401 invalid_refresh_token', async () => {
    const { app, login, googleToken } = await setup()
    const first = (await login({ provider: 'google', credential: await googleToken('g1'), consent })).json()
    const r = await app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken: first.refreshToken } })
    expect(r.statusCode).toBe(200)
    expect(r.json().refreshToken).toBeTruthy()
    expect(r.json().refreshToken).not.toBe(first.refreshToken)
    expect(r.json().accessToken).toBeTruthy()
    const bad = await app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken: 'nope' } })
    expect(bad.statusCode).toBe(401)
    expect(bad.json()).toEqual({ error: 'invalid_refresh_token' })
  })

  it('logout 후 그 refresh token은 쓸 수 없고 지정한 기기 행이 지워진다', async () => {
    const { app, login, googleToken } = await setup()
    const first = (await login({ provider: 'google', credential: await googleToken('g1'), consent })).json()
    const other = await createTestUser(pool)
    const mine = 'a'.repeat(64)
    const theirs = 'b'.repeat(64)
    await pool.query("insert into devices (user_id, apns_token, environment) values ($1, $2, 'sandbox'), ($3, $4, 'sandbox')", [
      first.user.id, mine, other.userId, theirs,
    ])
    const r = await app.inject({
      method: 'POST',
      url: '/v1/auth/logout',
      headers: { authorization: `Bearer ${first.accessToken}` },
      payload: { refreshToken: first.refreshToken, apnsToken: mine },
    })
    expect(r.statusCode).toBe(204)
    const used = await app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken: first.refreshToken } })
    expect(used.statusCode).toBe(401)
    expect((await pool.query('select apns_token from devices')).rows).toEqual([{ apns_token: theirs }])
    // 다른 사용자의 기기 토큰을 지정해도 지워지지 않는다.
    await app.inject({
      method: 'POST',
      url: '/v1/auth/logout',
      headers: { authorization: `Bearer ${first.accessToken}` },
      payload: { refreshToken: 'x', apnsToken: theirs },
    })
    expect((await pool.query('select 1 from devices')).rowCount).toBe(1)
  })

  it('logout은 인증이 필요하다', async () => {
    const { app } = await setup()
    const r = await app.inject({ method: 'POST', url: '/v1/auth/logout', payload: { refreshToken: 'x' } })
    expect(r.statusCode).toBe(401)
  })
})
