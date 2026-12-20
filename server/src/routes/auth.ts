import type { FastifyInstance, FastifyReply } from 'fastify'
import type pg from 'pg'
import type { Config } from '../config.js'
import type { AuthHook } from '../auth.js'
import { withTx } from '../db.js'
import { appleFailureLog, type AppleClient } from '../accounts/apple.js'
import { insertUserWithNickname } from '../accounts/nickname.js'
import { deleteUser } from '../accounts/deleteUser.js'
import {
  InvalidCredentialError,
  ProviderDisabledError,
  ProviderUnavailableError,
  verifyCredential,
  type Provider,
  type ProviderEndpoints,
} from '../accounts/providers.js'
import {
  InvalidRefreshTokenError,
  issueTokens,
  revokeRefreshToken,
  revokeAllRefreshTokens,
  rotateRefreshToken,
} from '../accounts/tokens.js'

type LoginBody = {
  provider: Provider
  credential: string
  authorizationCode?: string
  consent?: { termsVersion: string; ageConfirmed: boolean }
}

type Account = { id: string; nickname: string | null; appleRefreshToken: string | null }

class SignupConflict extends Error {}

// 공급자 오류 → HTTP 응답. 매핑은 여기 한 곳에만 둔다.
function sendProviderError(err: unknown, reply: FastifyReply): FastifyReply | null {
  if (err instanceof InvalidCredentialError) return reply.code(401).send({ error: 'invalid_credential' })
  if (err instanceof ProviderDisabledError) return reply.code(503).send({ error: 'provider_disabled' })
  if (err instanceof ProviderUnavailableError) return reply.code(502).send({ error: 'provider_unavailable' })
  return null
}

export function registerAuthRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  config: Config,
  providers: ProviderEndpoints,
  apple: AppleClient,
  auth: AuthHook,
): void {
  const findAccount = async (provider: Provider, subject: string): Promise<Account | null> => {
    const { rows } = await pool.query<{ id: string; nickname: string | null; apple_refresh_token: string | null }>(
      `select u.id, u.nickname, i.apple_refresh_token
       from identities i join users u on u.id = i.user_id
       where i.provider = $1 and i.subject = $2`,
      [provider, subject],
    )
    const row = rows[0]
    return row ? { id: row.id, nickname: row.nickname, appleRefreshToken: row.apple_refresh_token } : null
  }

  app.post<{ Body: LoginBody }>(
    '/v1/auth/login',
    {
      schema: {
        body: {
          type: 'object',
          required: ['provider', 'credential'],
          additionalProperties: false,
          properties: {
            provider: { type: 'string', enum: ['apple', 'google', 'kakao'] },
            credential: { type: 'string', minLength: 1, maxLength: 8192 },
            authorizationCode: { type: 'string', minLength: 1, maxLength: 8192 },
            consent: {
              type: 'object',
              required: ['termsVersion', 'ageConfirmed'],
              additionalProperties: false,
              properties: {
                termsVersion: { type: 'string' },
                ageConfirmed: { type: 'boolean' },
              },
            },
          },
        },
      },
    },
    async (req, reply) => {
      const { provider, credential, authorizationCode, consent } = req.body
      const signedIn = async (account: Account, isNew: boolean) => {
        const tokens = await issueTokens(pool, account.id, config.jwtSecret)
        return reply.send({
          status: 'signed_in',
          isNew,
          ...tokens,
          user: { id: account.id, nickname: account.nickname },
        })
      }

      try {
        const { subject } = await verifyCredential(provider, credential, config.auth, providers)

        const existing = await findAccount(provider, subject)
        if (existing) {
          if (provider === 'apple' && !existing.appleRefreshToken && authorizationCode) {
            // 해지에 쓸 토큰 보관. 실패해도 로그인은 성공시킨다.
            try {
              const { refreshToken } = await apple.exchangeCode(authorizationCode)
              await pool.query(
                'update identities set apple_refresh_token = $3 where provider = $1 and subject = $2',
                [provider, subject, refreshToken],
              )
            } catch (err) {
              // 다음 로그인에서 다시 시도
              app.log.error(appleFailureLog('apple_exchange_failed', err))
            }
          }
          return await signedIn(existing, false)
        }

        if (!consent) return reply.send({ status: 'signup_required', termsVersion: config.auth.termsVersion })
        if (consent.termsVersion !== config.auth.termsVersion || consent.ageConfirmed !== true) {
          return reply.code(400).send({ error: 'consent_invalid' })
        }

        let appleRefreshToken: string | null = null
        if (provider === 'apple') {
          if (!authorizationCode) return reply.code(400).send({ error: 'authorization_code_required' })
          // 계정을 만들기 전에 교환한다. 실패하면 만들지 않는다.
          try {
            appleRefreshToken = (await apple.exchangeCode(authorizationCode)).refreshToken
          } catch (err) {
            app.log.error(appleFailureLog('apple_exchange_failed', err))
            throw err
          }
        }

        try {
          const created = await withTx(pool, async (c) => {
            const user = await insertUserWithNickname(c, { termsVersion: config.auth.termsVersion })
            const inserted = await c.query(
              `insert into identities (provider, subject, user_id, apple_refresh_token)
               values ($1, $2, $3, $4)
               on conflict (provider, subject) do nothing`,
              [provider, subject, user.id, appleRefreshToken],
            )
            if (!inserted.rowCount) throw new SignupConflict()
            return user
          })
          return await signedIn({ ...created, appleRefreshToken }, true)
        } catch (err) {
          if (!(err instanceof SignupConflict)) throw err
          // 동시 가입: 먼저 끝난 쪽 계정으로 로그인한다.
          const winner = await findAccount(provider, subject)
          if (!winner) throw err
          return await signedIn(winner, false)
        }
      } catch (err) {
        const sent = sendProviderError(err, reply)
        if (sent) return sent
        throw err
      }
    },
  )

  app.post<{ Body: { refreshToken: string } }>(
    '/v1/auth/refresh',
    {
      schema: {
        body: {
          type: 'object',
          required: ['refreshToken'],
          additionalProperties: false,
          properties: { refreshToken: { type: 'string', minLength: 1, maxLength: 512 } },
        },
      },
    },
    async (req, reply) => {
      try {
        return await rotateRefreshToken(pool, req.body.refreshToken, config.jwtSecret)
      } catch (err) {
        if (err instanceof InvalidRefreshTokenError) return reply.code(401).send({ error: 'invalid_refresh_token' })
        throw err
      }
    },
  )

  app.post<{ Body: { refreshToken: string; apnsToken?: string } }>(
    '/v1/auth/logout',
    {
      preHandler: auth,
      schema: {
        body: {
          type: 'object',
          required: ['refreshToken'],
          additionalProperties: false,
          properties: {
            refreshToken: { type: 'string', minLength: 1, maxLength: 512 },
            apnsToken: { type: 'string', minLength: 1 },
          },
        },
      },
    },
    async (req, reply) => {
      await revokeRefreshToken(pool, req.userId, req.body.refreshToken)
      if (req.body.apnsToken) {
        await pool.query('delete from devices where user_id = $1 and apns_token = $2', [
          req.userId,
          req.body.apnsToken,
        ])
      }
      return reply.code(204).send()
    },
  )

  // Apple 서버 알림. 같은 알림이 다시 와도 결과가 같아야 한다(없는 sub는 아무것도 하지 않음).
  app.post<{ Body: { payload: string } }>(
    '/v1/auth/apple/notifications',
    {
      schema: {
        body: {
          type: 'object',
          required: ['payload'],
          additionalProperties: false,
          properties: { payload: { type: 'string', minLength: 1, maxLength: 16384 } },
        },
      },
    },
    async (req, reply) => {
      let event: { type: string; sub: string }
      try {
        event = await apple.verifyNotification(req.body.payload)
      } catch (err) {
        if (err instanceof InvalidCredentialError) return reply.code(400).send({ error: 'invalid_notification' })
        const sent = sendProviderError(err, reply)
        if (sent) return sent
        throw err
      }
      // Apple이 문서의 account-delete 외에 account-deleted로도 보낸다.
      if (event.type === 'account-delete' || event.type === 'account-deleted') {
        await withTx(pool, async (c) => {
          const { rows } = await c.query<{ user_id: string }>(
            `select user_id from identities where provider = 'apple' and subject = $1`,
            [event.sub],
          )
          for (const { user_id } of rows) await deleteUser(c, user_id)
        })
      } else if (event.type === 'consent-revoked') {
        const { rows } = await pool.query<{ user_id: string }>(
          `select user_id from identities where provider = 'apple' and subject = $1`,
          [event.sub],
        )
        for (const { user_id } of rows) await revokeAllRefreshTokens(pool, user_id)
      }
      return reply.send({})
    },
  )
}
