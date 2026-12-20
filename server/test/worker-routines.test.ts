import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import type pg from 'pg'
import { resolve } from 'node:path'
import { exportPKCS8, generateKeyPair } from 'jose'
import { withTx } from '../src/db.js'
import { buildApp } from '../src/app.js'
import { seedOfficial } from '../src/seed.js'
import { createApnsClient, type ApnsClient } from '../src/push/apns.js'
import { runOnce } from '../src/push/worker.js'
import { finishRoutines } from '../src/routines/finish.js'
import { createRoutineFromTemplate, snoozeDelivery } from '../src/routines/store.js'
import { createTestUser, resetDb, startFakeApns, testConfig, testPool, noDataEnv } from './helpers.js'

let pool: pg.Pool
let fake: Awaited<ReturnType<typeof startFakeApns>>
let client: ApnsClient
const NOW = new Date('2027-02-18T00:00:00Z')

beforeAll(() => { pool = testPool() })
afterAll(async () => { await pool.end() })
beforeEach(async () => {
  await resetDb(pool)
  await seedOfficial(pool, resolve(import.meta.dirname, '../content/official'))
  const { privateKey } = await generateKeyPair('ES256', { extractable: true })
  fake = await startFakeApns(() => ({ status: 200 }))
  client = createApnsClient({ ...testConfig().apns, keyP8: await exportPKCS8(privateKey), sandboxHost: fake.url, productionHost: fake.url })
})
afterEach(async () => {
  await client.close()
  await fake.close()
})

const deps = () => ({ pool, apns: client, data: noDataEnv() })
const app = () => buildApp({ config: testConfig(), pool })

async function newRoutine(userId: string, tz: string | null = 'Asia/Seoul'): Promise<string> {
  return (await pool.query(
    `insert into routines (user_id, name, time_zone) values ($1, '여행', $2) returning id`, [userId, tz])).rows[0].id
}
async function addRow(userId: string, routineId: string, sendAt: Date, unitKey: string | null = 'item:1', status = 'pending'): Promise<string> {
  return (await pool.query(
    `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at, unit_key, status)
     values ($1,$2,'t','b','완료',$3,$3,$4,$5) returning id`, [routineId, userId, sendAt, unitKey, status])).rows[0].id
}
const complete = (id: string, userId: string) =>
  pool.query(`insert into completions (delivery_id, user_id, source, completed_at) values ($1,$2,'app',$3)`, [id, userId, NOW])
const status = async (id: string) => (await pool.query('select status from deliveries where id = $1', [id])).rows[0].status
const snooze = (a: ReturnType<typeof app>, auth: { authorization: string }, id: string) =>
  a.inject({ method: 'POST', url: `/v1/deliveries/${id}/snooze`, headers: auth })

describe('워커: 완료·비활성', () => {
  it('미리 완료한 대기 행은 보내지 않고 cancelled', async () => {
    const { userId } = await createTestUser(pool)
    await pool.query(`insert into devices (user_id, apns_token, environment) values ($1,'tok','production')`, [userId])
    const r = await newRoutine(userId)
    const id = await addRow(userId, r, new Date(NOW.getTime() - 1000))
    await complete(id, userId)
    expect(await runOnce(deps(), NOW)).toEqual({ sent: 0, expired: 0, retried: 0, failed: 0, messages: 0 })
    expect(fake.requests).toHaveLength(0)
    expect(await status(id)).toBe('cancelled')
  })

  it('삭제된 루틴의 대기 행은 보내지 않고 cancelled', async () => {
    const { userId } = await createTestUser(pool)
    await pool.query(`insert into devices (user_id, apns_token, environment) values ($1,'tok','production')`, [userId])
    const r = await newRoutine(userId)
    const id = await addRow(userId, r, new Date(NOW.getTime() - 1000))
    await pool.query(`update routines set status = 'deleted' where id = $1`, [r])
    await runOnce(deps(), NOW)
    expect(fake.requests).toHaveLength(0)
    expect(await status(id)).toBe('cancelled')
  })

  it('중지된 루틴의 대기 행은 보내지 않고 cancelled', async () => {
    const { userId } = await createTestUser(pool)
    await pool.query(`insert into devices (user_id, apns_token, environment) values ($1,'tok','production')`, [userId])
    const r = await newRoutine(userId)
    const id = await addRow(userId, r, new Date(NOW.getTime() - 1000))
    await pool.query(`update routines set status = 'stopped' where id = $1`, [r])
    await runOnce(deps(), NOW)
    expect(fake.requests).toHaveLength(0)
    expect(await status(id)).toBe('cancelled')
  })

  it('미룬 뒤 원래 알림을 완료하면 미루기 행은 보내지 않고 cancelled', async () => {
    const me = await createTestUser(pool)
    await pool.query(`insert into devices (user_id, apns_token, environment) values ($1,'tok','production')`, [me.userId])
    const r = await newRoutine(me.userId)
    const s = await addRow(me.userId, r, new Date(NOW.getTime() - 3600_000), 'item:1', 'sent')
    const res = await snooze(app(), me.auth, s)
    const p = res.json().deliveryId
    await complete(s, me.userId)
    await pool.query(`update deliveries set send_at = $2, next_attempt_at = $2 where id = $1`, [p, new Date(NOW.getTime() - 1000)])
    await runOnce(deps(), NOW)
    expect(fake.requests).toHaveLength(0)
    expect(await status(p)).toBe('cancelled')
  })

  it('payload에 unitKey와 routineName이 들어간다', async () => {
    const { userId } = await createTestUser(pool)
    await pool.query(`insert into devices (user_id, apns_token, environment) values ($1,'tok','production')`, [userId])
    const r = await newRoutine(userId)
    await addRow(userId, r, new Date(NOW.getTime() - 1000), 'item:abc')
    await runOnce(deps(), NOW)
    expect(fake.requests[0]!.body.unitKey).toBe('item:abc')
    expect(fake.requests[0]!.body.routineName).toBe('여행')
  })
})

describe('POST /v1/deliveries/:id/snooze', () => {
  const snoozeAt = (userId: string, id: string, now: Date) =>
    withTx(pool, (c) => snoozeDelivery(c, userId, id, now))
  const rowOf = async (id: string) => (await pool.query('select * from deliveries where id = $1', [id])).rows[0]

  it('Asia/Seoul: 3일 전 09:00 알림을 14:00에 탭하면 내일 09:00(서울), 201', async () => {
    const me = await createTestUser(pool)
    const r = await newRoutine(me.userId, 'Asia/Seoul')
    const id = await addRow(me.userId, r, new Date('2027-03-01T00:00:00Z'), 'item:1', 'sent')
    const res = await snoozeAt(me.userId, id, new Date('2027-03-04T05:00:00Z')) // 14:00 KST
    expect(res.code).toBe(201)
    const row = await rowOf((res.body as { deliveryId: string }).deliveryId)
    expect(row.send_at.toISOString()).toBe('2027-03-05T00:00:00.000Z')
    expect(row.next_attempt_at).toEqual(row.send_at)
    expect(row.snoozed_from).toBe(id)
    expect(row.unit_key).toBe('item:1')
    expect(row.status).toBe('pending')
  })

  it('America/New_York 서머타임 경계: 09:00 EST 알림, 당일 10:00 탭 -> 다음 날 09:00 EDT', async () => {
    const me = await createTestUser(pool)
    const r = await newRoutine(me.userId, 'America/New_York')
    const id = await addRow(me.userId, r, new Date('2027-03-13T14:00:00Z'), 'item:1', 'sent') // 09:00 EST
    const res = await snoozeAt(me.userId, id, new Date('2027-03-13T15:00:00Z')) // 10:00 EST
    const row = await rowOf((res.body as { deliveryId: string }).deliveryId)
    expect(row.send_at.toISOString()).toBe('2027-03-14T13:00:00.000Z')
  })

  it('cancelled 원본은 409 not_active', async () => {
    const me = await createTestUser(pool)
    const r = await newRoutine(me.userId)
    const id = await addRow(me.userId, r, new Date('2027-03-01T00:00:00Z'), 'item:1', 'cancelled')
    const res = await snooze(app(), me.auth, id)
    expect(res.statusCode).toBe(409)
    expect(res.json()).toEqual({ error: 'not_active' })
  })

  it('time_zone이 null인 옛 루틴은 Asia/Seoul', async () => {
    const me = await createTestUser(pool)
    const r = await newRoutine(me.userId, null)
    const id = await addRow(me.userId, r, new Date('2027-03-01T00:00:00Z'), null, 'sent')
    const res = await snooze(app(), me.auth, id)
    expect(res.statusCode).toBe(201)
  })

  it('두 번 미루면 두 번째는 200과 같은 id, 행은 하나', async () => {
    const me = await createTestUser(pool)
    const r = await newRoutine(me.userId)
    const id = await addRow(me.userId, r, new Date('2027-03-01T00:00:00Z'), 'item:1', 'sent')
    const a = app()
    const [x, y] = await Promise.all([snooze(a, me.auth, id), snooze(a, me.auth, id)])
    expect([x.statusCode, y.statusCode].sort()).toEqual([200, 201])
    expect(x.json().deliveryId).toBe(y.json().deliveryId)
    expect((await pool.query('select count(*)::int n from deliveries where snoozed_from = $1', [id])).rows[0].n).toBe(1)
  })

  it('이미 완료한 단위(같은 unit_key의 다른 행 포함)는 409 already_completed', async () => {
    const me = await createTestUser(pool)
    const r = await newRoutine(me.userId)
    const first = await addRow(me.userId, r, new Date('2027-03-01T00:00:00Z'), 'item:1', 'sent')
    const second = await addRow(me.userId, r, new Date('2027-03-02T00:00:00Z'), 'item:1', 'sent')
    await complete(first, me.userId)
    const res = await snooze(app(), me.auth, second)
    expect(res.statusCode).toBe(409)
    expect(res.json()).toEqual({ error: 'already_completed' })
  })

  it('비활성 루틴은 409 not_active', async () => {
    const me = await createTestUser(pool)
    const r = await newRoutine(me.userId)
    const id = await addRow(me.userId, r, new Date('2027-03-01T00:00:00Z'), 'item:1', 'sent')
    await pool.query(`update routines set status = 'stopped' where id = $1`, [r])
    const res = await snooze(app(), me.auth, id)
    expect(res.statusCode).toBe(409)
    expect(res.json()).toEqual({ error: 'not_active' })
  })

  it('남의 행·없는 id·uuid 아님은 404, 인증 없으면 401', async () => {
    const me = await createTestUser(pool)
    const other = await createTestUser(pool)
    const r = await newRoutine(me.userId)
    const id = await addRow(me.userId, r, new Date('2027-03-01T00:00:00Z'), 'item:1', 'sent')
    const a = app()
    expect((await snooze(a, other.auth, id)).statusCode).toBe(404)
    expect((await snooze(a, me.auth, '00000000-0000-4000-8000-000000000000')).statusCode).toBe(404)
    expect((await snooze(a, me.auth, 'nope')).statusCode).toBe(404)
    expect((await a.inject({ method: 'POST', url: `/v1/deliveries/${id}/snooze` })).statusCode).toBe(401)
  })

  it('아직 pending인 원본을 미루면 원본은 cancelled, 미루기 행은 남는다', async () => {
    const me = await createTestUser(pool)
    const r = await newRoutine(me.userId)
    const id = await addRow(me.userId, r, new Date('2099-03-01T00:00:00Z'), 'item:1', 'pending')
    const res = await snooze(app(), me.auth, id)
    expect(res.statusCode).toBe(201)
    expect(await status(id)).toBe('cancelled')
    expect(await status(res.json().deliveryId)).toBe('pending')
  })

  it('pending 원본을 미룬 뒤 rescheduleRoutine이 돌아도 미루기 행은 지워지지 않는다', async () => {
    const me = await createTestUser(pool)
    const tpl = (await pool.query(`select id from templates where slug = 'travel-abroad'`)).rows[0].id
    const c = await pool.connect()
    let routineId: string
    try {
      await c.query('begin')
      routineId = await createRoutineFromTemplate(c, me.userId, tpl, { baseDate: '2099-03-10', notifyMinutes: 540, timeZone: 'Asia/Seoul' }, NOW)
      await c.query('commit')
    } finally { c.release() }
    const orig = (await pool.query(`select id from deliveries where routine_id = $1 order by send_at limit 1`, [routineId])).rows[0].id
    const res = await snooze(app(), me.auth, orig)
    const patch = await app().inject({ method: 'PATCH', url: `/v1/routines/${routineId}`, headers: me.auth, payload: { notifyTime: '08:00' } })
    expect(patch.statusCode).toBe(200)
    expect((await pool.query('select 1 from deliveries where id = $1', [res.json().deliveryId])).rowCount).toBe(1)
  })
})

describe('finishRoutines', () => {
  async function started(userId: string): Promise<{ id: string; rows: { id: string; send_at: Date }[] }> {
    const tpl = (await pool.query(`select id from templates where slug = 'travel-abroad'`)).rows[0].id
    const c = await pool.connect()
    try {
      await c.query('begin')
      const id = await createRoutineFromTemplate(c, userId, tpl, { baseDate: '2027-03-10', notifyMinutes: 540, timeZone: 'Asia/Seoul' }, NOW)
      await c.query('commit')
      const rows = (await pool.query('select id, send_at from deliveries where routine_id = $1 order by send_at', [id])).rows
      return { id, rows }
    } finally { c.release() }
  }
  const state = async (id: string) => (await pool.query('select status, finished_at from routines where id = $1', [id])).rows[0]

  it('(a) 모든 단위를 완료하면 finished, finished_at 기록', async () => {
    const { userId } = await createTestUser(pool)
    const r = await started(userId)
    for (const d of r.rows) { await pool.query(`update deliveries set status = 'sent' where id = $1`, [d.id]); await complete(d.id, userId) }
    expect(await finishRoutines(pool, NOW)).toBe(1)
    const s = await state(r.id)
    expect(s.status).toBe('finished')
    expect(s.finished_at).toEqual(NOW)
  })

  it('대기 행이 남아 있으면 끝내지 않는다(마지막 단위+24시간이 지나도)', async () => {
    const { userId } = await createTestUser(pool)
    const r = await started(userId)
    const late = new Date(r.rows.at(-1)!.send_at.getTime() + 25 * 3600_000)
    expect(await finishRoutines(pool, late)).toBe(0)
    expect((await state(r.id)).status).toBe('active')
  })

  it('(b) 대기 행이 없고 마지막 단위 24시간 뒤면 finished, 일찍은 아님', async () => {
    const { userId } = await createTestUser(pool)
    const r = await started(userId)
    await pool.query(`update deliveries set status = 'sent' where routine_id = $1`, [r.id])
    const last = r.rows.at(-1)!.send_at.getTime()
    expect(await finishRoutines(pool, new Date(last + 23 * 3600_000))).toBe(0)
    expect(await finishRoutines(pool, new Date(last + 24 * 3600_000))).toBe(1)
    expect((await state(r.id)).status).toBe('finished')
  })

  it('(a) 미룬 뒤 원래 행을 완료해도 단위 완료로 끝난다', async () => {
    const me = await createTestUser(pool)
    const r = await started(me.userId)
    const [first, ...rest] = r.rows
    for (const d of rest) { await pool.query(`update deliveries set status = 'sent' where id = $1`, [d.id]); await complete(d.id, me.userId) }
    await pool.query(`update deliveries set status = 'sent' where id = $1`, [first!.id])
    expect((await snooze(app(), me.auth, first!.id)).statusCode).toBe(201)
    await complete(first!.id, me.userId)
    expect(await finishRoutines(pool, NOW)).toBe(1)
    expect((await state(r.id)).status).toBe('finished')
  })

  it('test 루틴은 건드리지 않는다', async () => {
    const { userId } = await createTestUser(pool)
    const r = await newRoutine(userId)
    await addRow(userId, r, new Date('2020-01-01T00:00:00Z'), null, 'sent')
    expect(await finishRoutines(pool, NOW)).toBe(0)
  })
})

describe('GET /v1/me/button-labels: 활성 루틴 문구', () => {
  it('활성 루틴·항목 문구를 포함하고 중복·비활성·test는 뺀다', async () => {
    const me = await createTestUser(pool)
    const mk = async (kind: string, st: string, label: string) => {
      const id = (await pool.query(
        `insert into routines (user_id, name, kind, status, button_label) values ($1,'r',$2,$3,$4) returning id`,
        [me.userId, kind, st, label])).rows[0].id
      await pool.query(`insert into routine_items (routine_id, position, title, button_label) values ($1,1,'i',$2)`, [id, `${label}-단계`])
      await pool.query(`insert into routine_items (routine_id, position, title, button_label) values ($1,2,'i',null)`, [id])
    }
    await mk('list', 'active', '먹었어요')
    await mk('list', 'active', '먹었어요')
    await mk('list', 'stopped', '멈춤문구')
    await mk('test', 'active', '테스트문구')
    const r = await app().inject({ url: '/v1/me/button-labels', headers: me.auth })
    const labels = r.json().labels.map((l: { label: string }) => l.label)
    expect([...labels].sort()).toEqual(['완료', '먹었어요', '먹었어요-단계'].sort())
  })
})
