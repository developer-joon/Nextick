import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type pg from 'pg'
import { resolve } from 'node:path'
import { buildApp } from '../src/app.js'
import { seedOfficial } from '../src/seed.js'
import { createRoutineFromTemplate, rescheduleRoutine } from '../src/routines/store.js'
import { createTestUser, testConfig, testPool, resetDb } from './helpers.js'

let pool: pg.Pool
beforeAll(() => {
  pool = testPool()
})
afterAll(async () => {
  await pool.end()
})
beforeEach(async () => {
  await resetDb(pool)
  await seedOfficial(pool, resolve(import.meta.dirname, '../content/official'))
})

const tplId = async (slug: string) =>
  (await pool.query('select id from templates where slug = $1', [slug])).rows[0].id as string

async function start(userId: string, templateId: string, opts: Parameters<typeof createRoutineFromTemplate>[3], now: Date) {
  const c = await pool.connect()
  try {
    await c.query('begin')
    const id = await createRoutineFromTemplate(c, userId, templateId, opts, now)
    await c.query('commit')
    return id
  } finally {
    c.release()
  }
}

async function reschedule(routineId: string, now: Date) {
  const c = await pool.connect()
  try {
    await c.query('begin')
    await rescheduleRoutine(c, routineId, now)
    await c.query('commit')
  } finally {
    c.release()
  }
}

describe('createRoutineFromTemplate', () => {
  it('date: 이미 지난 단계는 행이 없고 미래 단위만 생긴다, downloads +1', async () => {
    const { userId } = await createTestUser(pool)
    const t = await tplId('travel-abroad')
    const id = await start(userId, t, { baseDate: '2027-03-10', notifyMinutes: 540, timeZone: 'Asia/Seoul' },
      new Date('2027-02-18T00:00:00Z'))
    const { rows } = await pool.query('select * from deliveries where routine_id = $1 order by send_at', [id])
    expect(rows).toHaveLength(3)
    expect(rows.map((r) => r.send_at.toISOString())).toEqual([
      '2027-02-24T00:00:00.000Z', '2027-03-07T00:00:00.000Z', '2027-03-09T00:00:00.000Z'])
    expect(rows[0].title).toContain('D-14')
    expect(rows.every((r) => r.status === 'pending' && r.user_id === userId && +r.next_attempt_at === +r.send_at)).toBe(true)
    expect(rows[0].unit_key).toMatch(/^item:/)
    const itemIds = (await pool.query('select id from routine_items where routine_id = $1', [id])).rows.map((r) => r.id)
    expect(itemIds).toHaveLength(8)
    expect(itemIds).toContain(rows[0].item_ids[0])
    expect(rows[0].unit_key).toBe(`item:${rows[0].item_ids[0]}`)
    expect((await pool.query('select downloads from templates where id = $1', [t])).rows[0].downloads).toBe(1)
    const r = (await pool.query('select * from routines where id = $1', [id])).rows[0]
    expect(r).toMatchObject({ user_id: userId, template_id: t, kind: 'date', status: 'active', notify_minutes: 540, time_zone: 'Asia/Seoul' })
  })

  it('cycle: 적금은 120개 행, 첫 행은 시작일 현지 09:00', async () => {
    const { userId } = await createTestUser(pool)
    const id = await start(userId, await tplId('home-savings-10y'),
      { startDate: '2027-01-31', notifyMinutes: 540, timeZone: 'Asia/Seoul' }, new Date('2027-01-01T00:00:00Z'))
    const { rows } = await pool.query('select send_at, unit_key from deliveries where routine_id = $1 order by send_at', [id])
    expect(rows).toHaveLength(120)
    expect(rows[0].send_at.toISOString()).toBe('2027-01-31T00:00:00.000Z')
    expect(rows[0].unit_key).toBe('cycle:1')
  })
})

describe('rescheduleRoutine', () => {
  it('같은 now로 두 번 불러도 행 수가 같고 중복이 없다', async () => {
    const { userId } = await createTestUser(pool)
    const id = await start(userId, await tplId('home-savings-10y'),
      { startDate: '2027-01-31', notifyMinutes: 540, timeZone: 'Asia/Seoul' }, new Date('2027-01-01T00:00:00Z'))
    await reschedule(id, new Date('2027-01-01T00:00:00Z'))
    await reschedule(id, new Date('2027-01-01T00:00:00Z'))
    const { rows } = await pool.query('select count(*)::int n, count(distinct unit_key)::int k from deliveries where routine_id = $1', [id])
    expect(rows[0]).toEqual({ n: 120, k: 120 })
  })

  it('완료·발송된 단위는 건드리지 않는다', async () => {
    const { userId } = await createTestUser(pool)
    const now = new Date('2027-01-01T00:00:00Z')
    const id = await start(userId, await tplId('home-savings-10y'),
      { startDate: '2027-01-31', notifyMinutes: 540, timeZone: 'Asia/Seoul' }, now)
    const [a, b] = (await pool.query('select id from deliveries where routine_id = $1 order by send_at limit 2', [id])).rows
    await pool.query(`update deliveries set status = 'sent' where id = $1`, [a.id])
    await pool.query(`insert into completions (delivery_id, user_id, source, completed_at) values ($1,$2,'app',now())`, [b.id, userId])
    await reschedule(id, now)
    const ids = (await pool.query('select id from deliveries where routine_id = $1', [id])).rows.map((r) => r.id)
    expect(ids).toHaveLength(120)
    expect(ids).toContain(a.id)
    expect(ids).toContain(b.id)
  })
})

describe('rescheduleRoutine 보존·교체', () => {
  const opts = { startDate: '2027-01-31', notifyMinutes: 540, timeZone: 'Asia/Seoul' }
  const now = new Date('2027-01-01T00:00:00Z')

  it('이미 시각이 지난 pending 행은 남는다', async () => {
    const { userId } = await createTestUser(pool)
    const id = await start(userId, await tplId('home-savings-10y'), opts, now)
    const first = (await pool.query('select id, send_at from deliveries where routine_id = $1 order by send_at limit 1', [id])).rows[0]
    await reschedule(id, new Date(first.send_at.getTime() + 1000))
    const { rows } = await pool.query('select id from deliveries where routine_id = $1', [id])
    expect(rows.map((r) => r.id)).toContain(first.id)
    expect(rows).toHaveLength(120)
  })

  it('미루기 pending 행(snoozed_from)은 남는다', async () => {
    const { userId } = await createTestUser(pool)
    const id = await start(userId, await tplId('home-savings-10y'), opts, now)
    const orig = (await pool.query('select * from deliveries where routine_id = $1 order by send_at limit 1', [id])).rows[0]
    const snooze = (await pool.query(
      `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at, unit_key, snoozed_from)
       values ($1,$2,'s','s','완료','2027-06-01T00:00:00Z','2027-06-01T00:00:00Z',$3,$4) returning id`,
      [id, userId, orig.unit_key, orig.id])).rows[0]
    await pool.query(`update deliveries set status = 'sent' where id = $1`, [orig.id])
    await reschedule(id, now)
    const ids = (await pool.query('select id from deliveries where routine_id = $1', [id])).rows.map((r) => r.id)
    expect(ids).toContain(snooze.id)
    expect(ids).toContain(orig.id)
  })

  it('알림 시각을 바꾸면 미래 pending이 새 시각으로 교체되고 중복이 없다', async () => {
    const { userId } = await createTestUser(pool)
    const id = await start(userId, await tplId('home-savings-10y'), opts, now)
    await pool.query('update routines set notify_minutes = 600 where id = $1', [id])
    await reschedule(id, now)
    const { rows } = await pool.query(
      'select send_at, unit_key from deliveries where routine_id = $1 order by send_at', [id])
    expect(rows).toHaveLength(120)
    expect(new Set(rows.map((r) => r.unit_key)).size).toBe(120)
    expect(rows[0].send_at.toISOString()).toBe('2027-01-31T01:00:00.000Z')
  })
})

describe('POST /v1/templates/:id/start', () => {
  const body = { baseDate: '2027-03-10', notifyTime: '09:00', timeZone: 'Asia/Seoul' }
  const post = (app: ReturnType<typeof buildApp>, auth: Record<string, string>, id: string, payload: unknown) =>
    app.inject({ method: 'POST', url: `/v1/templates/${id}/start`, headers: auth, payload: payload as object })

  it('인증 없으면 401', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const r = await app.inject({ method: 'POST', url: `/v1/templates/${await tplId('travel-abroad')}/start`, payload: body })
    expect(r.statusCode).toBe(401)
  })

  it('201과 routineId, 소유자는 호출자', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const me = await createTestUser(pool)
    const other = await createTestUser(pool)
    const r = await post(app, me.auth, await tplId('travel-abroad'), { ...body, baseDate: '2099-03-10' })
    expect(r.statusCode).toBe(201)
    const { routineId } = r.json()
    const row = (await pool.query('select user_id from routines where id = $1', [routineId])).rows[0]
    expect(row.user_id).toBe(me.userId)
    expect(row.user_id).not.toBe(other.userId)
    expect((await pool.query('select count(*)::int n from deliveries where routine_id = $1', [routineId])).rows[0].n).toBe(8)
  })

  it('date에 baseDate 없으면 400, cycle에 startDate 없으면 400', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const { auth } = await createTestUser(pool)
    const r = await post(app, auth, await tplId('travel-abroad'), { notifyTime: '09:00', timeZone: 'Asia/Seoul' })
    expect(r.statusCode).toBe(400)
    expect(r.json()).toEqual({ error: 'invalid_start' })
    expect((await post(app, auth, await tplId('home-savings-10y'), body)).statusCode).toBe(400)
  })

  it('잘못된 timeZone·notifyTime·날짜는 400', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const { auth } = await createTestUser(pool)
    const t = await tplId('travel-abroad')
    for (const bad of [
      { ...body, timeZone: 'Mars/Base' }, { ...body, notifyTime: '24:00' }, { ...body, notifyTime: '9:00' },
      { ...body, baseDate: '2027-02-30' }, { ...body, baseDate: '0000-01-01' }, { ...body, perDay: 0 }, { ...body, sendMode: 'x' },
    ]) {
      const r = await post(app, auth, t, bad)
      expect(r.statusCode).toBe(400)
      expect(r.json()).toEqual({ error: 'invalid_start' })
    }
  })

  it('없는·숨긴·uuid 아닌 템플릿은 404', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const { auth } = await createTestUser(pool)
    const t = await tplId('travel-abroad')
    await pool.query('update templates set hidden_at = now() where id = $1', [t])
    expect((await post(app, auth, t, body)).statusCode).toBe(404)
    expect((await post(app, auth, '00000000-0000-0000-0000-000000000000', body)).statusCode).toBe(404)
    expect((await post(app, auth, 'nope', body)).statusCode).toBe(404)
  })
})
