import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'
import { notifyDone } from '../connections/responses.js'
import { withTx } from '../db.js'

type CompletionBody = {
  deliveryId: string
  source: 'app' | 'phone' | 'watch'
  completedAt: string
}

type Row = { id: string; delivery_id: string; completed_at: Date }

const toBody = (r: Row) => ({
  completionId: r.id,
  deliveryId: r.delivery_id,
  completedAt: r.completed_at.toISOString(),
})

export function registerCompletionRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  auth: AuthHook,
): void {
  app.post<{ Body: CompletionBody }>(
    '/v1/completions',
    {
      preHandler: auth,
      schema: {
        body: {
          type: 'object',
          required: ['deliveryId', 'source', 'completedAt'],
          additionalProperties: false,
          properties: {
            deliveryId: { type: 'string', format: 'uuid' },
            source: { type: 'string', enum: ['app', 'phone', 'watch'] },
            completedAt: { type: 'string', format: 'date-time' },
          },
        },
      },
    },
    async (req, reply) => {
      const { deliveryId, source, completedAt } = req.body
      // 소유자 확인과 삽입을 한 문장으로 처리한다. 남의 발송 행이면 아무것도 삽입되지 않는다.
      const inserted = await pool.query<Row>(
        `insert into completions (delivery_id, user_id, source, completed_at)
         select d.id, d.user_id, $3, $4 from deliveries d where d.id = $1 and d.user_id = $2
         on conflict (delivery_id) do nothing
         returning id, delivery_id, completed_at`,
        [deliveryId, req.userId, source, completedAt],
      )
      if (inserted.rows[0]) {
        // 보낸 알림이면 보낸 사람에게 응답 푸시를 넣는다(한 번만).
        await withTx(pool, (c) => notifyDone(c, deliveryId, new Date()))
        return reply.code(201).send(toBody(inserted.rows[0]))
      }
      const existing = await pool.query<Row>(
        `select id, delivery_id, completed_at from completions where delivery_id = $1 and user_id = $2`,
        [deliveryId, req.userId],
      )
      if (!existing.rows[0]) return reply.code(404).send({ error: 'not_found' })
      return reply.code(200).send(toBody(existing.rows[0]))
    },
  )
}
