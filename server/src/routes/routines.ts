import type { FastifyInstance } from 'fastify'
import { DateTime, IANAZone } from 'luxon'
import type pg from 'pg'
import type { AuthHook } from '../auth.js'
import { viewerFilter } from '../community/viewer.js'
import { enabledSources } from '../data/registry.js'
import type { DataEnv } from '../data/types.js'
import { withTx } from '../db.js'
import { isSound } from '../push/sounds.js'
import { getRoutineDetail, listHistory, listRoutines, listToday } from '../routines/view.js'
import {
  createRoutineFromTemplate, DataInputError, deleteRoutine, editRoutine, InvalidEdit, restartRoutine, snoozeDelivery, TemplateHidden, TemplateNotFound,
  type EditPatch, type StartOptions,
} from '../routines/store.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/
const DATE = /^\d{4}-\d{2}-\d{2}$/

const realDate = (s: unknown): s is string => typeof s === 'string' && DATE.test(s) && DateTime.fromISO(s).isValid && Number(s.slice(0, 4)) >= 1900

const parseTime = (v: unknown): number | null => {
  const m = typeof v === 'string' ? TIME.exec(v) : null
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}
const validZone = (v: unknown): v is string => typeof v === 'string' && IANAZone.isValidZone(v)
const validPerDay = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 100
const validSendMode = (v: unknown): v is 'each' | 'bundle' => v === 'each' || v === 'bundle'

// 시작/다시 하기 body 검증. 잘못되면 null.
function parseStart(b: Record<string, unknown>): StartOptions | null {
  const notifyMinutes = parseTime(b.notifyTime)
  if (notifyMinutes === null || !validZone(b.timeZone)) return null
  if (b.perDay !== undefined && !validPerDay(b.perDay)) return null
  if (b.sendMode !== undefined && !validSendMode(b.sendMode)) return null
  for (const k of ['baseDate', 'startDate'] as const) if (b[k] !== undefined && !realDate(b[k])) return null
  // dataInputs: 대상 → 입력 이름 → 코드(문자열)
  const di = b.dataInputs
  if (di !== undefined && !(isObj(di) && Object.values(di).every((x) => isObj(x) && Object.values(x).every((v) => typeof v === 'string'))))
    return null
  return {
    baseDate: b.baseDate as string | undefined, startDate: b.startDate as string | undefined,
    notifyMinutes, timeZone: b.timeZone,
    perDay: b.perDay as number | undefined, sendMode: b.sendMode as 'each' | 'bundle' | undefined,
    dataInputs: di as StartOptions['dataInputs'],
  }
}

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
const posInt = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

// PATCH body 모양 검증. 잘못되면 null. kind에 맞는지는 store에서 본다.
function parseEdit(b: Record<string, unknown>): EditPatch | null {
  const p: EditPatch = {}
  if (b.name !== undefined) { if (!nonEmpty(b.name)) return null; p.name = b.name }
  if (b.emoji !== undefined) { if (typeof b.emoji !== 'string') return null; p.emoji = b.emoji }
  if (b.buttonLabel !== undefined) { if (!nonEmpty(b.buttonLabel)) return null; p.buttonLabel = b.buttonLabel }
  if (b.sound !== undefined) { if (b.sound !== null && !isSound(b.sound)) return null; p.sound = b.sound }
  if (b.live !== undefined) { if (typeof b.live !== 'boolean') return null; p.live = b.live }
  for (const k of ['baseDate', 'startDate'] as const) {
    if (b[k] !== undefined) { if (!realDate(b[k])) return null; p[k] = b[k] }
  }
  if (b.notifyTime !== undefined) {
    const m = parseTime(b.notifyTime)
    if (m === null) return null
    p.notifyMinutes = m
  }
  if (b.timeZone !== undefined) { if (!validZone(b.timeZone)) return null; p.timeZone = b.timeZone }
  if (b.items !== undefined) {
    if (!Array.isArray(b.items) || b.items.length === 0 || b.items.length > 100) return null
    p.items = []
    for (const it of b.items) {
      if (!isObj(it) || !nonEmpty(it.title)) return null
      if (!Number.isInteger(it.offsetDays) || (it.offsetDays as number) < 0) return null
      if (it.id !== undefined && !(typeof it.id === 'string' && UUID.test(it.id))) return null
      if (it.body !== undefined && typeof it.body !== 'string') return null
      if (it.buttonLabel !== undefined && it.buttonLabel !== null && !nonEmpty(it.buttonLabel)) return null
      p.items.push({ id: it.id as string | undefined, title: it.title, body: it.body as string | undefined,
        offsetDays: it.offsetDays as number, buttonLabel: it.buttonLabel as string | null | undefined })
    }
  }
  if (b.cycle !== undefined) {
    const c = b.cycle
    if (!isObj(c)) return null
    if (c.unit !== undefined && c.unit !== 'day' && c.unit !== 'week' && c.unit !== 'month') return null
    if (c.interval !== undefined && (!posInt(c.interval) || c.interval > 365)) return null
    if (c.count !== undefined && (!posInt(c.count) || c.count > 1000)) return null
    if (c.title !== undefined && !nonEmpty(c.title)) return null
    if (c.body !== undefined && typeof c.body !== 'string') return null
    if (c.weekdays !== undefined && c.weekdays !== null) {
      if (!Array.isArray(c.weekdays) || c.weekdays.length < 1 || c.weekdays.length > 7) return null
      if (!c.weekdays.every((x, i, a) => Number.isInteger(x) && x >= 1 && x <= 7 && (i === 0 || x > (a[i - 1] as number)))) return null
    }
    if (c.skipHolidays !== undefined && typeof c.skipHolidays !== 'boolean') return null
    p.cycle = c as EditPatch['cycle']
  }
  if (b.list !== undefined) {
    const l = b.list
    if (!isObj(l)) return null
    if (l.perDay !== undefined && !validPerDay(l.perDay)) return null
    if (l.sendMode !== undefined && !validSendMode(l.sendMode)) return null
    p.list = l as EditPatch['list']
  }
  if (b.workflows !== undefined) {
    if (!Array.isArray(b.workflows) || b.workflows.length > 101) return null
    for (const w of b.workflows) {
      if (!isObj(w) || !(w.target === 'cycle' || (typeof w.target === 'string' && UUID.test(w.target)))) return null
      if (w.inputs !== undefined && !(isObj(w.inputs) && Object.values(w.inputs).every(nonEmpty))) return null
      if (w.threshold !== undefined && !(typeof w.threshold === 'number' && Number.isFinite(w.threshold))) return null
      if (w.conditionEnabled !== undefined && typeof w.conditionEnabled !== 'boolean') return null
    }
    p.workflows = b.workflows as EditPatch['workflows']
  }
  return p
}

export function registerRoutineRoutes(app: FastifyInstance, pool: pg.Pool, auth: AuthHook, env: DataEnv): void {
  const enabled = () => enabledSources(env).map((s) => s.id)
  // 연결로 받은 알림은 받는 사람이 고치거나 지우거나 미룰 수 없다(끄기만 된다).
  const received = async (sql: string, id: string, userId: string) => (await pool.query(sql, [id, userId])).rowCount! > 0
  const receivedRoutine = (id: string, userId: string) =>
    received('select 1 from routines where id = $1 and user_id = $2 and connection_id is not null', id, userId)
  const receivedDelivery = (id: string, userId: string) =>
    received(`select 1 from deliveries d join routines r on r.id = d.routine_id
              where d.id = $1 and d.user_id = $2 and r.connection_id is not null`, id, userId)
  const SENT_REMINDER = { error: 'sent_reminder' }
  app.post('/v1/templates/:id/start', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    const b = (req.body ?? {}) as Record<string, unknown>
    const bad = () => reply.code(400).send({ error: 'invalid_start' })
    const opts = parseStart(b)
    if (!opts) return bad()
    const kind = (await pool.query(
      `select t.kind from templates t where t.id = $1 and t.hidden_at is null and (t.published or t.author_id = $2)
       ${viewerFilter({ template: 't.id', author: 't.author_id' }, '$2')}`, [id, req.userId])).rows[0]?.kind
    if (!kind) return reply.code(404).send({ error: 'not_found' })
    if (kind === 'date' && !opts.baseDate) return bad()
    if (kind !== 'date' && !opts.startDate) return bad()

    try {
      const routineId = await withTx(pool, (c) => createRoutineFromTemplate(c, req.userId!, id, opts, new Date(), enabled()))
      return reply.code(201).send({ routineId })
    } catch (e) {
      if (e instanceof TemplateNotFound) return reply.code(404).send({ error: 'not_found' })
      if (e instanceof DataInputError) return reply.code(e.status).send(e.body)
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

  app.patch('/v1/routines/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    if (await receivedRoutine(id, req.userId!)) return reply.code(400).send(SENT_REMINDER)
    const b = req.body
    const patch = isObj(b) ? parseEdit(b) : null
    if (!patch) return reply.code(400).send({ error: 'invalid_edit' })
    try {
      const now = new Date()
      const out = await withTx(pool, async (c) => {
        const res = await editRoutine(c, req.userId!, id, patch, now)
        return res === 'ok' ? await getRoutineDetail(c, req.userId!, id, now) : res
      })
      if (out === 'not_found') return reply.code(404).send({ error: 'not_found' })
      if (out === 'not_active') return reply.code(409).send({ error: 'not_active' })
      return out
    } catch (e) {
      if (e instanceof InvalidEdit) return reply.code(400).send({ error: 'invalid_edit' })
      throw e
    }
  })

  app.delete('/v1/routines/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    if (await receivedRoutine(id, req.userId!)) return reply.code(400).send(SENT_REMINDER)
    const ok = await withTx(pool, (c) => deleteRoutine(c, req.userId!, id, new Date()))
    return ok ? reply.code(204).send() : reply.code(404).send({ error: 'not_found' })
  })

  app.post('/v1/routines/:id/restart', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    if (await receivedRoutine(id, req.userId!)) return reply.code(400).send(SENT_REMINDER)
    const opts = parseStart(isObj(req.body) ? req.body : {})
    if (!opts) return reply.code(400).send({ error: 'invalid_start' })
    const kind = (await pool.query(
      `select kind from routines where id = $1 and user_id = $2 and kind <> 'test'`, [id, req.userId!])).rows[0]?.kind
    if (!kind) return reply.code(404).send({ error: 'not_found' })
    if (kind === 'date' ? !opts.baseDate : !opts.startDate) return reply.code(400).send({ error: 'invalid_start' })
    try {
      const routineId = await withTx(pool, (c) => restartRoutine(c, req.userId!, id, opts, new Date()))
      return routineId ? reply.code(201).send({ routineId }) : reply.code(404).send({ error: 'not_found' })
    } catch (e) {
      if (e instanceof TemplateHidden) return reply.code(409).send({ error: 'hidden' })
      throw e
    }
  })

  app.post('/v1/deliveries/:id/snooze', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!UUID.test(id)) return reply.code(404).send({ error: 'not_found' })
    if (await receivedDelivery(id, req.userId!)) return reply.code(400).send(SENT_REMINDER)
    const out = await withTx(pool, (c) => snoozeDelivery(c, req.userId!, id, new Date()))
    return reply.code(out.code).send(out.body)
  })

  app.get('/v1/history', { preHandler: auth }, async (req) => ({ routines: await listHistory(pool, req.userId!) }))

  app.get('/v1/today', { preHandler: auth }, async (req, reply) => {
    const tz = (req.query as Record<string, unknown>).timeZone
    if (typeof tz !== 'string' || !IANAZone.isValidZone(tz)) return reply.code(400).send({ error: 'invalid_query' })
    return { units: await listToday(pool, req.userId!, tz, new Date()) }
  })
}
