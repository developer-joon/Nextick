import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'
import { issueAccessToken } from '../auth.js'
import { withTx } from '../db.js'

type TestRoutineBody = {
  name: string
  buttonLabel: string
  steps: string[]
  firstSendAt: string
  intervalSeconds: number
}

export function registerDevRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  jwtSecret: string,
  auth: AuthHook,
): void {
  app.post('/v1/dev/session', async (_req, reply) => {
    const { rows } = await pool.query<{ id: string }>('insert into users default values returning id')
    const userId = rows[0]!.id
    return reply.code(201).send({ accessToken: await issueAccessToken(userId, jwtSecret), userId })
  })

  app.post<{ Body: TestRoutineBody }>(
    '/v1/dev/test-routines',
    {
      preHandler: auth,
      schema: {
        body: {
          type: 'object',
          required: ['name', 'buttonLabel', 'steps', 'firstSendAt', 'intervalSeconds'],
          additionalProperties: false,
          properties: {
            name: { type: 'string', minLength: 1 },
            buttonLabel: { type: 'string', minLength: 1 },
            steps: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'string', minLength: 1 } },
            firstSendAt: { type: 'string', format: 'date-time' },
            intervalSeconds: { type: 'number', minimum: 30, maximum: 3600 },
          },
        },
      },
    },
    async (req, reply) => {
      const { name, buttonLabel, steps, firstSendAt, intervalSeconds } = req.body
      const first = new Date(firstSendAt).getTime()
      const result = await withTx(pool, async (c) => {
        const routine = await c.query<{ id: string }>(
          'insert into routines (user_id, name, button_label) values ($1, $2, $3) returning id',
          [req.userId, name, buttonLabel],
        )
        const routineId = routine.rows[0]!.id
        const deliveryIds: string[] = []
        for (const [i, step] of steps.entries()) {
          const sendAt = new Date(first + i * intervalSeconds * 1000)
          const d = await c.query<{ id: string }>(
            `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at)
             values ($1, $2, $3, $4, $5, $6, $6) returning id`,
            [routineId, req.userId, name, step, buttonLabel, sendAt],
          )
          deliveryIds.push(d.rows[0]!.id)
        }
        return { routineId, deliveryIds }
      })
      return reply.code(201).send(result)
    },
  )
}
