import { createHash } from 'node:crypto'
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { decodeJwt } from 'jose'
import type pg from 'pg'
import { buildApp } from '../src/app.js'
import { InvalidRefreshTokenError, issueTokens, rotateRefreshToken } from '../src/accounts/tokens.js'
import { issueAccessToken } from '../src/auth.js'
import { createTestUser, resetDb, testConfig, testPool } from './helpers.js'

let pool: pg.Pool
const secret = 'test-secret'
beforeAll(() => {
  pool = testPool()
})
afterAll(async () => {
  await pool.end()
})
beforeEach(async () => {
  await resetDb(pool)
})

describe('tokens', () => {
  it('issueTokens는 해시만 저장한다', async () => {
    const { userId } = await createTestUser(pool)
    const { refreshToken } = await issueTokens(pool, userId, secret)
    const { rows } = await pool.query<{ token_hash: string }>('select token_hash from refresh_tokens where user_id = $1', [userId])
    expect(rows).toHaveLength(1)
    expect(rows[0]!.token_hash).not.toBe(refreshToken)
    expect(rows[0]!.token_hash).toBe(createHash('sha256').update(refreshToken).digest('hex'))
  })

  it('회전하면 새 쌍을 주고 옛 토큰은 다시 쓸 수 없다', async () => {
    const { userId } = await createTestUser(pool)
    const first = await issueTokens(pool, userId, secret)
    const second = await rotateRefreshToken(pool, first.refreshToken, secret)
    expect(second.refreshToken).not.toBe(first.refreshToken)
    expect(decodeJwt(second.accessToken).sub).toBe(userId)
    await pool.query("update refresh_tokens set revoked_at = now() - interval '31 seconds' where revoked_at is not null")
    await expect(rotateRefreshToken(pool, first.refreshToken, secret)).rejects.toBeInstanceOf(InvalidRefreshTokenError)
  })

  it('이미 회전한 토큰을 다시 쓰면 그 사용자의 모든 리프레시 토큰이 무효', async () => {
    const { userId } = await createTestUser(pool)
    const first = await issueTokens(pool, userId, secret)
    const otherDevice = await issueTokens(pool, userId, secret)
    const second = await rotateRefreshToken(pool, first.refreshToken, secret)
    // 응답 유실 재시도 유예(30초)가 지난 뒤의 재사용
    await pool.query("update refresh_tokens set revoked_at = now() - interval '31 seconds' where revoked_at is not null")
    await expect(rotateRefreshToken(pool, first.refreshToken, secret)).rejects.toBeInstanceOf(InvalidRefreshTokenError)
    await expect(rotateRefreshToken(pool, otherDevice.refreshToken, secret)).rejects.toBeInstanceOf(InvalidRefreshTokenError)
    await expect(rotateRefreshToken(pool, second.refreshToken, secret)).rejects.toBeInstanceOf(InvalidRefreshTokenError)
  })

  it('응답을 잃고 30초 안에 옛 토큰으로 다시 보내면 새 쌍을 주고, 못 받은 후속 토큰은 무효', async () => {
    const { userId } = await createTestUser(pool)
    const first = await issueTokens(pool, userId, secret)
    const lost = await rotateRefreshToken(pool, first.refreshToken, secret)
    const retried = await rotateRefreshToken(pool, first.refreshToken, secret)
    expect(retried.refreshToken).not.toBe(lost.refreshToken)
    expect(decodeJwt(retried.accessToken).sub).toBe(userId)
    await expect(rotateRefreshToken(pool, lost.refreshToken, secret)).rejects.toBeInstanceOf(InvalidRefreshTokenError)
    const { rows } = await pool.query('select 1 from refresh_tokens where user_id = $1 and revoked_at is null', [userId])
    expect(rows).toHaveLength(0)
  })

  it('재시도로 받은 새 토큰은 정상적으로 회전된다', async () => {
    const { userId } = await createTestUser(pool)
    const first = await issueTokens(pool, userId, secret)
    await rotateRefreshToken(pool, first.refreshToken, secret)
    const retried = await rotateRefreshToken(pool, first.refreshToken, secret)
    const next = await rotateRefreshToken(pool, retried.refreshToken, secret)
    expect(decodeJwt(next.accessToken).sub).toBe(userId)
    const { rows } = await pool.query('select 1 from refresh_tokens where user_id = $1 and revoked_at is null', [userId])
    expect(rows).toHaveLength(1)
  })

  it('후속 토큰이 이미 쓰였으면 30초 안이어도 모든 토큰이 무효', async () => {
    const { userId } = await createTestUser(pool)
    const first = await issueTokens(pool, userId, secret)
    const second = await rotateRefreshToken(pool, first.refreshToken, secret)
    const third = await rotateRefreshToken(pool, second.refreshToken, secret)
    await expect(rotateRefreshToken(pool, first.refreshToken, secret)).rejects.toBeInstanceOf(InvalidRefreshTokenError)
    await expect(rotateRefreshToken(pool, third.refreshToken, secret)).rejects.toBeInstanceOf(InvalidRefreshTokenError)
  })

  it('만료된 리프레시 토큰은 InvalidRefreshTokenError', async () => {
    const { userId } = await createTestUser(pool)
    const { refreshToken } = await issueTokens(pool, userId, secret)
    await pool.query("update refresh_tokens set expires_at = now() - interval '1 second'")
    await expect(rotateRefreshToken(pool, refreshToken, secret)).rejects.toBeInstanceOf(InvalidRefreshTokenError)
  })

  it('모르는 리프레시 토큰은 InvalidRefreshTokenError', async () => {
    await expect(rotateRefreshToken(pool, 'nope', secret)).rejects.toBeInstanceOf(InvalidRefreshTokenError)
  })

  it('액세스 토큰 만료는 1시간', async () => {
    const claims = decodeJwt(await issueAccessToken('00000000-0000-0000-0000-000000000000', secret))
    expect(claims.exp! - claims.iat!).toBe(3600)
  })

  it('없는 사용자의 토큰은 401', async () => {
    const a = buildApp({ config: testConfig(), pool })
    const { userId, auth } = await createTestUser(pool)
    await pool.query('delete from users where id = $1', [userId])
    const res = await a.inject({ method: 'GET', url: '/v1/me/button-labels', headers: auth })
    expect(res.statusCode).toBe(401)
    expect(res.json()).toEqual({ error: 'unauthorized' })
  })
})
