import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { DateTime } from 'luxon'
import type pg from 'pg'
import { buildApp } from '../src/app.js'
import { notifyMissed } from '../src/connections/responses.js'
import { endConnection } from '../src/connections/store.js'
import { withTx } from '../src/db.js'
import type { ApnsClient } from '../src/push/apns.js'
import { runOnce } from '../src/push/worker.js'
import { createTestUser, noDataEnv, resetDb, testConfig, testPool } from './helpers.js'

let pool: pg.Pool
let pool2: pg.Pool
beforeAll(() => { pool = testPool(); pool2 = testPool() })
afterAll(async () => { await pool.end(); await pool2.end() })
beforeEach(async () => { await resetDb(pool) })

const MIN = 60_000
const HOUR = 60 * MIN
// 서울 15:40
const SENT = new Date('2026-12-23T06:40:00Z')

async function setup() {
  const A = await createTestUser(pool)
  const B = await createTestUser(pool)
  await pool.query(`update users set nickname = '민수' where id = $1`, [A.userId])
  await pool.query(`update users set nickname = '지은', time_zone = 'America/New_York' where id = $1`, [B.userId])
  const connectionId = (await pool.query(
    `insert into connections (kind, user_a, user_b) values ('couple', $1, $2) returning id`, [A.userId, B.userId])).rows[0].id as string
  const routineId = (await pool.query(
    `insert into routines (user_id, name, button_label, sender_id, connection_id, response_minutes)
     values ($1, '출근', '출발했어요', $2, $3, 15) returning id`, [B.userId, A.userId, connectionId])).rows[0].id as string
  return { A, B, connectionId, routineId }
}

async function addDelivery(
  s: Awaited<ReturnType<typeof setup>>, sentAt: Date | null, status = 'sent', unitKey: string | null = null,
): Promise<string> {
  const r = await pool.query(
    `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at, status, sent_at, unit_key)
     values ($1, $2, '민수 · 출근', '', '출발했어요', $3, $3, $4, $5, $6) returning id`,
    [s.routineId, s.B.userId, SENT, status, sentAt, unitKey])
  return r.rows[0].id
}

const pushes = async (kind: string) =>
  (await pool.query('select user_id, title, body, link, actor_id from push_messages where kind = $1 order by created_at', [kind])).rows

const complete = (a: ReturnType<typeof buildApp>, s: Awaited<ReturnType<typeof setup>>, deliveryId: string, completedAt: string) =>
  a.inject({ method: 'POST', url: '/v1/completions', headers: s.B.auth, payload: { deliveryId, source: 'app', completedAt } })

describe('응답 푸시', () => {
  it('B가 완료하면 A에게 connection_done 한 번, 같은 완료를 다시 보내도 한 번', async () => {
    const a = buildApp({ config: testConfig(), pool })
    const s = await setup()
    const id = await addDelivery(s, SENT)
    expect((await complete(a, s, id, '2026-12-23T06:42:00Z')).statusCode).toBe(201)
    expect((await complete(a, s, id, '2026-12-23T06:42:00Z')).statusCode).toBe(200)
    expect(await pushes('connection_done')).toEqual([{
      user_id: s.A.userId, title: '지은 님 · 출근', body: '15:42에 출발했어요',
      link: { type: 'connection', id: s.connectionId }, actor_id: s.B.userId,
    }])
    expect((await pool.query('select notified_done_at from deliveries where id = $1', [id])).rows[0].notified_done_at).not.toBeNull()
  })

  it('보낸 사람이 없는 일반 루틴 완료는 푸시가 없다', async () => {
    const a = buildApp({ config: testConfig(), pool })
    const s = await setup()
    await pool.query('update routines set sender_id = null, connection_id = null where id = $1', [s.routineId])
    const id = await addDelivery(s, SENT)
    expect((await complete(a, s, id, '2026-12-23T06:42:00Z')).statusCode).toBe(201)
    expect(await pushes('connection_done')).toEqual([])
  })
})

describe('미응답 푸시', () => {
  it('응답 시간 전에는 미응답 없음, 지나면 connection_missed 한 번', async () => {
    const s = await setup()
    const id = await addDelivery(s, SENT)
    expect(await notifyMissed(pool, new Date(SENT.getTime() + 15 * MIN - 1000))).toBe(0)
    expect(await pushes('connection_missed')).toEqual([])
    expect(await notifyMissed(pool, new Date(SENT.getTime() + 15 * MIN))).toBe(1)
    expect(await notifyMissed(pool, new Date(SENT.getTime() + 20 * MIN))).toBe(0)
    expect(await pushes('connection_missed')).toEqual([{
      user_id: s.A.userId, title: '지은 님 · 출근', body: '15:55까지 응답하지 않았어요',
      link: { type: 'connection', id: s.connectionId }, actor_id: s.B.userId,
    }])
    expect((await pool.query('select notified_missed_at from deliveries where id = $1', [id])).rows[0].notified_missed_at).not.toBeNull()
  })

  it('미응답 뒤 늦게 완료하면 done도 나간다', async () => {
    const a = buildApp({ config: testConfig(), pool })
    const s = await setup()
    const id = await addDelivery(s, SENT)
    expect(await notifyMissed(pool, new Date(SENT.getTime() + 20 * MIN))).toBe(1)
    expect((await complete(a, s, id, '2026-12-23T07:10:00Z')).statusCode).toBe(201)
    expect((await pushes('connection_missed')).length).toBe(1)
    expect((await pushes('connection_done')).map((p) => p.body)).toEqual(['16:10에 출발했어요'])
  })

  it('완료가 있으면(같은 단위의 다른 행 포함) 미응답 없음', async () => {
    const s = await setup()
    const id = await addDelivery(s, SENT, 'sent', 'u1')
    const other = await addDelivery(s, SENT, 'cancelled', 'u1')
    await pool.query(`insert into completions (delivery_id, user_id, source, completed_at) values ($1, $2, 'app', $3)`,
      [other, s.B.userId, SENT])
    expect(await notifyMissed(pool, new Date(SENT.getTime() + HOUR))).toBe(0)
    expect((await pool.query('select notified_missed_at from deliveries where id = $1', [id])).rows[0].notified_missed_at).toBeNull()
  })

  it('방해 금지로 미뤄져 15:50에 실제 발송되면 마감은 16:05', async () => {
    const s = await setup()
    const actual = new Date(SENT.getTime() + 10 * MIN)
    await addDelivery(s, actual)
    expect(await notifyMissed(pool, new Date(SENT.getTime() + 20 * MIN))).toBe(0)
    expect(await notifyMissed(pool, new Date(actual.getTime() + 15 * MIN))).toBe(1)
    expect((await pushes('connection_missed')).map((p) => p.body)).toEqual(['16:05까지 응답하지 않았어요'])
  })

  it('expired 발송에는 미응답 푸시가 없다', async () => {
    const s = await setup()
    await addDelivery(s, null, 'expired')
    await addDelivery(s, null, 'failed')
    expect(await notifyMissed(pool, new Date(SENT.getTime() + HOUR))).toBe(0)
    expect(await pushes('connection_missed')).toEqual([])
  })

  it('sent_at이 25시간 전인 행은 무시', async () => {
    const s = await setup()
    await addDelivery(s, SENT)
    expect(await notifyMissed(pool, new Date(SENT.getTime() + 25 * HOUR))).toBe(0)
    expect(await pushes('connection_missed')).toEqual([])
  })

  it('연결이 끊긴 뒤에는 둘 다 없음', async () => {
    const a = buildApp({ config: testConfig(), pool })
    const s = await setup()
    const id = await addDelivery(s, SENT)
    await withTx(pool, (c) => endConnection(c, s.connectionId, SENT))
    expect(await notifyMissed(pool, new Date(SENT.getTime() + 20 * MIN))).toBe(0)
    expect((await complete(a, s, id, '2026-12-23T06:42:00Z')).statusCode).toBe(201)
    expect(await pushes('connection_missed')).toEqual([])
    expect(await pushes('connection_done')).toEqual([])
  })

  it('방해 금지로 미뤄진 미응답 푸시는 연결을 끊으면 cancelled', async () => {
    const s = await setup()
    const now = new Date()
    // A는 지금 앞뒤 한 시간이 방해 금지라서 워커가 푸시를 미룬다.
    const local = DateTime.fromJSDate(now, { zone: 'Asia/Seoul' })
    const m = local.hour * 60 + local.minute
    await pool.query(`update users set time_zone = 'Asia/Seoul', dnd_start = $2, dnd_end = $3 where id = $1`,
      [s.A.userId, (m + 1380) % 1440, (m + 60) % 1440])
    await addDelivery(s, new Date(now.getTime() - 20 * MIN))
    const apns: ApnsClient = { send: async () => ({ kind: 'ok' }), close: async () => {} }
    await runOnce({ pool, apns, data: noDataEnv() }, now)
    expect((await pool.query(`select status from push_messages where kind = 'connection_missed'`)).rows)
      .toEqual([{ status: 'pending' }])
    // 다른 종류(운영 알림)와 연결 밖 사용자의 푸시는 그대로 둔다.
    await pool.query(`insert into push_messages (user_id, kind, title, body, link) values ($1, 'moderation', 't', 'b', '{}')`, [s.A.userId])
    await withTx(pool, (c) => endConnection(c, s.connectionId, now))
    const rows = (await pool.query('select kind, status from push_messages order by kind')).rows
    expect(rows).toEqual([{ kind: 'connection_missed', status: 'cancelled' }, { kind: 'moderation', status: 'pending' }])
  })

  it('받은 사람 닉네임이 없으면 제목은 상대 님 · 제목', async () => {
    const s = await setup()
    await pool.query('update users set nickname = null where id = $1', [s.B.userId])
    await addDelivery(s, SENT)
    expect(await notifyMissed(pool, new Date(SENT.getTime() + 20 * MIN))).toBe(1)
    expect((await pushes('connection_missed'))[0].title).toBe('상대 님 · 출근')
  })

  it('워커 두 개를 동시에 돌려도 connection_missed는 발송마다 한 줄', async () => {
    const s = await setup()
    for (let i = 0; i < 20; i++) await addDelivery(s, new Date(SENT.getTime() - i * 1000))
    const now = new Date(SENT.getTime() + 20 * MIN)
    const [n1, n2] = await Promise.all([notifyMissed(pool, now), notifyMissed(pool2, now)])
    expect(n1 + n2).toBe(20)
    expect((await pushes('connection_missed')).length).toBe(20)
    expect(await notifyMissed(pool, now)).toBe(0)
  })

  it('runOnce가 미응답을 찾아 같은 회차에 보낸다', async () => {
    const s = await setup()
    // push_messages.created_at은 DB 시각이라 실제 시각 기준으로 만든다.
    const now = new Date()
    await addDelivery(s, new Date(now.getTime() - 20 * MIN))
    await pool.query(`insert into devices (user_id, apns_token, environment) values ($1, 'tok', 'production')`, [s.A.userId])
    const sent: object[] = []
    const apns: ApnsClient = { send: async (_t, _e, payload) => { sent.push(payload); return { kind: 'ok' } }, close: async () => {} }
    const r = await runOnce({ pool, apns, data: noDataEnv() }, now)
    expect(r.messages).toBe(1)
    expect(JSON.stringify(sent)).toContain('까지 응답하지 않았어요')
  })
})
