import type { FastifyInstance, FastifyReply } from 'fastify'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'
import { assertActive } from '../community/moderation.js'
import {
  connectionDetail, createReminder, muteReceived, parseReminderInput, replaceReminder, stopReminder, type ReminderResult,
} from '../connections/reminders.js'
import { activeConnectionFor, connect, createCode, endConnection, previewCode } from '../connections/store.js'
import { withTx } from '../db.js'
import { UUID } from './catalog.js'

const STATUS = { invalid_code: 404, self_code: 400, already_connected: 409, too_many_attempts: 429 } as const
const fail = (reply: FastifyReply, error: keyof typeof STATUS) => reply.code(STATUS[error]).send({ error })
const field = (body: unknown, key: string): unknown => (body as Record<string, unknown> | null)?.[key]
const notFound = (reply: FastifyReply) => reply.code(404).send({ error: 'not_found' })
const suspended = (reply: FastifyReply) => reply.code(403).send({ error: 'suspended' })

// 보낸 알림 만들기·바꾸기 결과를 응답으로 옮긴다.
function sendReminderResult(reply: FastifyReply, r: ReminderResult, okCode: number) {
  if (r === 'not_found') return notFound(reply)
  if (r === 'limit_reached') return reply.code(409).send({ error: r })
  if (r === 'in_past') return reply.code(400).send({ error: r })
  if ('bannedField' in r) return reply.code(400).send({ error: 'banned_word', field: r.bannedField })
  return reply.code(okCode).send(r)
}

export function registerConnectionRoutes(app: FastifyInstance, pool: pg.Pool, auth: AuthHook): void {
  // 정지된 사용자는 코드 만들기·미리보기·연결·알림 만들기·바꾸기를 못 한다. 끊기·멈추기·끄기는 그대로 둔다.
  app.post('/v1/connections/codes', { preHandler: auth }, async (req, reply) => {
    if (!(await assertActive(pool, req.userId))) return suspended(reply)
    if (field(req.body, 'kind') !== 'couple') return reply.code(400).send({ error: 'invalid_input' })
    const r = await withTx(pool, (c) => createCode(c, req.userId, 'couple', new Date()))
    return typeof r === 'string' ? fail(reply, r) : reply.code(201).send(r)
  })

  app.post('/v1/connections/preview', { preHandler: auth }, async (req, reply) => {
    if (!(await assertActive(pool, req.userId))) return suspended(reply)
    const code = field(req.body, 'code')
    if (typeof code !== 'string') return reply.code(400).send({ error: 'invalid_input' })
    const r = await withTx(pool, (c) => previewCode(c, req.userId, code, new Date()))
    return typeof r === 'string' ? fail(reply, r) : r
  })

  app.post('/v1/connections', { preHandler: auth }, async (req, reply) => {
    if (!(await assertActive(pool, req.userId))) return suspended(reply)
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

  app.get('/v1/connections/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return notFound(reply)
    return (await connectionDetail(pool, req.userId, id, new Date())) ?? notFound(reply)
  })

  app.post('/v1/connections/:id/reminders', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return notFound(reply)
    if (!(await assertActive(pool, req.userId))) return suspended(reply)
    const input = parseReminderInput(req.body)
    if (!input) return reply.code(400).send({ error: 'invalid_input' })
    const r = await withTx(pool, (c) => createReminder(c, req.userId, id, input, new Date()))
    return sendReminderResult(reply, r, 201)
  })

  app.put('/v1/connections/:id/reminders/:routineId', { preHandler: auth }, async (req, reply) => {
    const { id, routineId } = req.params as { id: string; routineId: string }
    if (!UUID.test(id) || !UUID.test(routineId)) return notFound(reply)
    if (!(await assertActive(pool, req.userId))) return suspended(reply)
    const input = parseReminderInput(req.body)
    if (!input) return reply.code(400).send({ error: 'invalid_input' })
    const r = await withTx(pool, (c) => replaceReminder(c, req.userId, id, routineId, input, new Date()))
    return sendReminderResult(reply, r, 200)
  })

  app.delete('/v1/connections/:id/reminders/:routineId', { preHandler: auth }, async (req, reply) => {
    const { id, routineId } = req.params as { id: string; routineId: string }
    if (!UUID.test(id) || !UUID.test(routineId)) return notFound(reply)
    const ok = await withTx(pool, (c) => stopReminder(c, req.userId, id, routineId, new Date()))
    return ok ? reply.code(204).send() : notFound(reply)
  })

  // 받는 사람이 받은 알림을 끈다.
  app.post('/v1/routines/:id/mute', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return notFound(reply)
    const ok = await withTx(pool, (c) => muteReceived(c, req.userId, id, new Date()))
    return ok ? reply.code(204).send() : notFound(reply)
  })
}
