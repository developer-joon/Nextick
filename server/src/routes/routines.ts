import type { FastifyInstance } from 'fastify'
import { DateTime, IANAZone } from 'luxon'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'
import { withTx } from '../db.js'
import { getRoutineDetail, listHistory, listRoutines, listToday } from '../routines/view.js'
import { createRoutineFromTemplate, TemplateNotFound, type StartOptions } from '../routines/store.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/
const DATE = /^\d{4}-\d{2}-\d{2}$/

const realDate = (s: unknown): s is string => typeof s === 'string' && DATE.test(s) && DateTime.fromISO(s).isValid && Number(s.slice(0, 4)) >= 1900

export function registerRoutineRoutes(app: FastifyInstance, pool: pg.Pool, auth: AuthHook): void {
  app.post('/v1/templates/:id/start', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    const b = (req.body ?? {}) as Record<string, unknown>
    const bad = () => reply.code(400).send({ error: 'invalid_start' })

    const m = typeof b.notifyTime === 'string' ? TIME.exec(b.notifyTime) : null
    if (!m) return bad()
    if (typeof b.timeZone !== 'string' || !IANAZone.isValidZone(b.timeZone)) return bad()
    if (b.perDay !== undefined && (!Number.isInteger(b.perDay) || (b.perDay as number) < 1)) return bad()
    if (b.sendMode !== undefined && b.sendMode !== 'each' && b.sendMode !== 'bundle') return bad()
    for (const k of ['baseDate', 'startDate'] as const) if (b[k] !== undefined && !realDate(b[k])) return bad()

    const opts: StartOptions = {
      baseDate: b.baseDate as string | undefined, startDate: b.startDate as string | undefined,
      notifyMinutes: Number(m[1]) * 60 + Number(m[2]), timeZone: b.timeZone,
      perDay: b.perDay as number | undefined, sendMode: b.sendMode as 'each' | 'bundle' | undefined,
    }
    const kind = (await pool.query('select kind from templates where id = $1 and hidden_at is null', [id])).rows[0]?.kind
    if (!kind) return reply.code(404).send({ error: 'not_found' })
    if (kind === 'date' && !opts.baseDate) return bad()
    if (kind !== 'date' && !opts.startDate) return bad()

    try {
      const routineId = await withTx(pool, (c) => createRoutineFromTemplate(c, req.userId!, id, opts, new Date()))
      return reply.code(201).send({ routineId })
    } catch (e) {
      if (e instanceof TemplateNotFound) return reply.code(404).send({ error: 'not_found' })
      throw e
    }
  })

  app.get('/v1/routines', { preHandler: auth }, async (req) => ({ routines: await listRoutines(pool, req.userId!, new Date()) }))

  app.get('/v1/routines/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    const d = await getRoutineDetail(pool, req.userId!, id, new Date())
    return d ?? reply.code(404).send({ error: 'not_found' })
  })

  app.get('/v1/history', { preHandler: auth }, async (req) => ({ routines: await listHistory(pool, req.userId!, new Date()) }))

  app.get('/v1/today', { preHandler: auth }, async (req, reply) => {
    const tz = (req.query as Record<string, unknown>).timeZone
    if (typeof tz !== 'string' || !IANAZone.isValidZone(tz)) return reply.code(400).send({ error: 'invalid_query' })
    return { units: await listToday(pool, req.userId!, tz, new Date()) }
  })
}
