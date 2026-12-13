import { createHash, randomBytes } from 'node:crypto'
import type pg from 'pg'
import { issueAccessToken } from '../auth.js'
import { withTx } from '../db.js'

export const REFRESH_TTL_DAYS = 60

export type TokenPair = { accessToken: string; refreshToken: string }

export class InvalidRefreshTokenError extends Error {}

const hash = (token: string) => createHash('sha256').update(token).digest('hex')

export async function issueTokens(c: pg.Pool | pg.PoolClient, userId: string, secret: string): Promise<TokenPair> {
  const refreshToken = randomBytes(32).toString('base64url')
  await c.query(
    `insert into refresh_tokens (user_id, token_hash, expires_at)
     values ($1, $2, now() + make_interval(days => $3))`,
    [userId, hash(refreshToken), REFRESH_TTL_DAYS],
  )
  return { accessToken: await issueAccessToken(userId, secret), refreshToken }
}

export async function rotateRefreshToken(pool: pg.Pool, refreshToken: string, secret: string): Promise<TokenPair> {
  const result = await withTx(pool, async (c): Promise<TokenPair | null> => {
    const { rows } = await c.query<{ id: string; user_id: string; expired: boolean; revoked: boolean }>(
      `select id, user_id, expires_at <= now() as expired, revoked_at is not null as revoked
       from refresh_tokens where token_hash = $1 for update`,
      [hash(refreshToken)],
    )
    const row = rows[0]
    if (!row || row.expired) return null
    if (row.revoked) {
      // 이미 회전한 토큰의 재사용: 탈취로 보고 그 사용자의 모든 토큰을 무효로 한다.
      await revokeAllRefreshTokens(c, row.user_id)
      return null
    }
    await c.query('update refresh_tokens set revoked_at = now() where id = $1', [row.id])
    return issueTokens(c, row.user_id, secret)
  })
  if (!result) throw new InvalidRefreshTokenError()
  return result
}

export async function revokeRefreshToken(pool: pg.Pool, userId: string, refreshToken: string): Promise<void> {
  await pool.query(
    'update refresh_tokens set revoked_at = now() where user_id = $1 and token_hash = $2 and revoked_at is null',
    [userId, hash(refreshToken)],
  )
}

export async function revokeAllRefreshTokens(c: pg.Pool | pg.PoolClient, userId: string): Promise<void> {
  await c.query('update refresh_tokens set revoked_at = now() where user_id = $1 and revoked_at is null', [userId])
}
