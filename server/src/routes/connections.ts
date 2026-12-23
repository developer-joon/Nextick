import type { FastifyInstance, FastifyReply } from 'fastify'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'
import { activeConnectionFor, connect, createCode, endConnection, previewCode } from '../connections/store.js'
import { withTx } from '../db.js'
import { UUID } from './catalog.js'

const STATUS = { invalid_code: 404, self_code: 400, already_connected: 409, too_many_attempts: 429 } as const
const fail = (reply: FastifyReply, error: keyof typeof STATUS) => reply.code(STATUS[error]).send({ error })
const field = (body: unknown, key: string): unknown => (body as Record<string, unknown> | null)?.[key]

export function registerConnectionRoutes(app: FastifyInstance, pool: pg.Pool, auth: AuthHook): void {
  app.post('/v1/connections/codes', { preHandler: auth }, async (req, reply) => {
    if (field(req.body, 'kind') !== 'couple') return reply.code(400).send({ error: 'invalid_input' })
    const r = await withTx(pool, (c) => createCode(c, req.userId, 'couple', new Date()))
    return typeof r === 'string' ? fail(reply, r) : reply.code(201).send(r)
  })

  app.post('/v1/connections/preview', { preHandler: auth }, async (req, reply) => {
    const code = field(req.body, 'code')
    if (typeof code !== 'string') return reply.code(400).send({ error: 'invalid_input' })
    const r = await withTx(pool, (c) => previewCode(c, req.userId, code, new Date()))
    return typeof r === 'string' ? fail(reply, r) : r
  })

  app.post('/v1/connections', { preHandler: auth }, async (req, reply) => {
    const code = field(req.body, 'code')
    if (typeof code !== 'string' || field(req.body, 'agreed') !== true) return reply.code(400).send({ error: 'invalid_input' })
    const r = await withTx(pool, (c) => connect(c, req.userId, code, new Date()))
    return typeof r === 'string' ? fail(reply, r) : reply.code(201).send(r)
  })

  app.get('/v1/connections', { preHandler: auth }, async (req) => {
    const active = await pool.query(
      `select c.id, c.kind, json_build_object('id', u.id, 'nickname', u.nickname) as partner, c.created_at as "createdAt"
       from connections c join users u on u.id = case when c.user_a = $1 then c.user_b else c.user_a end
       where $1 in (c.user_a, c.user_b) and c.ended_at is null order by c.created_at desc`, [req.userId])
    // 상대가 탈퇴했으면 닉네임은 null이다.
    const ended = await pool.query(
      `select c.id, u.nickname as "partnerNickname", c.ended_at as "endedAt"
       from connections c left join users u on u.id = case when c.user_a = $1 then c.user_b else c.user_a end
       where (c.user_a = $1 or c.user_b = $1) and c.ended_at > now() - interval '30 days'
       order by c.ended_at desc`, [req.userId])
    return { connections: active.rows, ended: ended.rows }
  })

  app.delete('/v1/connections/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    const ended = await withTx(pool, async (c) => {
      if (!(await activeConnectionFor(c, id, req.userId))) return false
      await endConnection(c, id, new Date())
      return true
    })
    return ended ? reply.code(204).send() : reply.code(404).send({ error: 'not_found' })
  })
}
