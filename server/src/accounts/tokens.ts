import { createHash, randomBytes } from 'node:crypto'
import type pg from 'pg'
import { issueAccessToken } from '../auth.js'
import { withTx } from '../db.js'

export const REFRESH_TTL_DAYS = 60
// 회전 응답을 잃은 앱이 옛 토큰으로 다시 보내는 것을 재사용으로 보지 않는 시간
const RETRY_GRACE_SECONDS = 30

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
    const { rows } = await c.query<{
      id: string
      user_id: string
      expired: boolean
      revoked: boolean
      in_grace: boolean
      replaced_by: string | null
    }>(
      `select id, user_id, expires_at <= now() as expired, revoked_at is not null as revoked,
              coalesce(revoked_at > now() - make_interval(secs => $2), false) as in_grace, replaced_by
       from refresh_tokens where token_hash = $1 for update`,
      [hash(refreshToken), RETRY_GRACE_SECONDS],
    )
    const row = rows[0]
    if (!row || row.expired) return null
    if (row.revoked) {
      // 회전 직후 후속 토큰이 아직 안 쓰였으면 응답을 잃은 재시도: 후속 토큰을 버리고 새 쌍을 준다.
      const unusedSuccessor =
        row.in_grace && row.replaced_by
          ? (
              await c.query(
                `update refresh_tokens set revoked_at = now()
                 where id = $1 and revoked_at is null and expires_at > now()`,
                [row.replaced_by],
              )
            ).rowCount === 1
          : false
      if (!unusedSuccessor) {
        // 이미 회전한 토큰의 재사용: 탈취로 보고 그 사용자의 모든 토큰을 무효로 한다.
        await revokeAllRefreshTokens(c, row.user_id)
        return null
      }
      return issueSuccessor(c, row.id, row.user_id, secret)
    }
    await c.query('update refresh_tokens set revoked_at = now() where id = $1', [row.id])
    return issueSuccessor(c, row.id, row.user_id, secret)
  })
  if (!result) throw new InvalidRefreshTokenError()
  return result
}

// 새 쌍을 발급하고 옛 토큰에 후속 토큰을 기록한다. 옛 토큰의 revoked_at(처음 회전한 시각)은 건드리지 않아
// 재시도를 거듭해도 유예가 늘어나지 않는다.
async function issueSuccessor(c: pg.PoolClient, id: string, userId: string, secret: string): Promise<TokenPair> {
  const pair = await issueTokens(c, userId, secret)
  await c.query(
    'update refresh_tokens set replaced_by = (select id from refresh_tokens where token_hash = $2) where id = $1',
    [id, hash(pair.refreshToken)],
  )
  return pair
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
