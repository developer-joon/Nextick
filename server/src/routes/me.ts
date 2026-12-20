import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'
import { appleFailureLog, type AppleClient } from '../accounts/apple.js'
import { normalizeNickname } from '../accounts/nickname.js'
import { deleteUser } from '../accounts/deleteUser.js'
import { withTx } from '../db.js'
import { categoryIdFor } from '../push/category.js'

const DEFAULT_LABEL = '완료'

export function registerMeRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  auth: AuthHook,
  apple: AppleClient,
): void {
  app.get('/v1/me', { preHandler: auth }, async (req, reply) => {
    const { rows } = await pool.query<{ id: string; nickname: string | null; provider: string | null }>(
      `select u.id, u.nickname,
              (select i.provider from identities i where i.user_id = u.id order by i.created_at limit 1) as provider
       from users u where u.id = $1`,
      [req.userId],
    )
    if (!rows[0]) return reply.code(401).send({ error: 'unauthorized' })
    return rows[0]
  })

  app.patch<{ Body: { nickname: string } }>(
    '/v1/me',
    {
      preHandler: auth,
      schema: {
        body: {
          type: 'object',
          required: ['nickname'],
          additionalProperties: false,
          properties: { nickname: { type: 'string', maxLength: 100 } },
        },
      },
    },
    async (req, reply) => {
      const nickname = normalizeNickname(req.body.nickname)
      if (!nickname) return reply.code(400).send({ error: 'nickname_invalid' })
      try {
        const { rows } = await pool.query<{ id: string; nickname: string }>(
          'update users set nickname = $2 where id = $1 returning id, nickname',
          [req.userId, nickname],
        )
        return rows[0]
      } catch (err) {
        if ((err as { code?: string }).code === '23505') return reply.code(409).send({ error: 'nickname_taken' })
        throw err
      }
    },
  )

  app.delete('/v1/me', { preHandler: auth }, async (req, reply) => {
    const { rows } = await pool.query<{ apple_refresh_token: string }>(
      'select apple_refresh_token from identities where user_id = $1 and apple_refresh_token is not null',
      [req.userId],
    )
    await withTx(pool, (c) => deleteUser(c, req.userId!))
    // 운영 DB 삭제가 먼저다. 해지 실패는 응답을 막지 않고 기록만 남긴다(토큰·오류 내용은 남기지 않는다).
    for (const { apple_refresh_token } of rows) {
      try {
        await apple.revoke(apple_refresh_token)
      } catch (err) {
        app.log.error({ ...appleFailureLog('apple_revoke_failed', err), userId: req.userId })
      }
    }
    return reply.code(204).send()
  })

  app.get('/v1/me/button-labels', { preHandler: auth }, async (req) => {
    // 카테고리 등록은 전체 교체라서, 이미 도착한 알림(최근 24시간 발송분)의 버튼도 남겨야 한다.
    const { rows } = await pool.query<{ button_label: string }>(
      `select distinct button_label from deliveries
        where user_id = $1
          and (status = 'pending' or (status = 'sent' and sent_at > now() - interval '24 hours'))`,
      [req.userId],
    )
    // 같은 카테고리 ID(공백·정규화 차이)는 하나만 남긴다. "완료"가 맨 앞.
    const active = await pool.query<{ button_label: string }>(
      `select r.button_label from routines r where r.user_id = $1 and r.status = 'active' and r.kind <> 'test' and r.button_label is not null
       union
       select i.button_label from routine_items i join routines r on r.id = i.routine_id
        where r.user_id = $1 and r.status = 'active' and r.kind <> 'test' and i.button_label is not null`,
      [req.userId],
    )
    const byCategory = new Map<string, string>()
    for (const label of [DEFAULT_LABEL, ...rows.map((r) => r.button_label), ...active.rows.map((r) => r.button_label)]) {
      const categoryId = categoryIdFor(label)
      if (!byCategory.has(categoryId)) byCategory.set(categoryId, label)
    }
    return { labels: [...byCategory].map(([categoryId, label]) => ({ label, categoryId })) }
  })
}
