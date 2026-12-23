import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import type pg from 'pg'
import { DateTime } from 'luxon'
import { exportPKCS8, generateKeyPair } from 'jose'
import { buildApp } from '../src/app.js'
import { createApnsClient } from '../src/push/apns.js'
import { runOnce } from '../src/push/worker.js'
import { responseState } from '../src/connections/reminders.js'
import { endConnection } from '../src/connections/store.js'
import { withTx } from '../src/db.js'
import { categoryIdFor } from '../src/push/category.js'
import { createTestUser, noDataEnv, resetDb, startFakeApns, testConfig, testPool } from './helpers.js'

let pool: pg.Pool
beforeAll(() => { pool = testPool() })
afterAll(async () => { await pool.end() })
beforeEach(async () => { await resetDb(pool) })

const app = () => buildApp({ config: testConfig(), pool })
type App = ReturnType<typeof app>
type User = Awaited<ReturnType<typeof createTestUser>>

const nickname = async (u: User) =>
  (await pool.query('select nickname from users where id = $1', [u.userId])).rows[0].nickname as string

async function pair(a: App) {
  const [A, B, C] = [await createTestUser(pool), await createTestUser(pool), await createTestUser(pool)]
  const { code } = (await a.inject({ method: 'POST', url: '/v1/connections/codes', headers: A.auth, payload: { kind: 'couple' } })).json()
  const connectionId = (await a.inject({ method: 'POST', url: '/v1/connections', headers: B.auth, payload: { code, agreed: true } }))
    .json().connectionId as string
  return { A, B, C, connectionId }
}

const FUTURE = { type: 'once', date: '2030-06-01', minutes: 9 * 60 }
const input = (over: Record<string, unknown> = {}) =>
  ({ title: '약 먹기', body: '저녁 약', buttonLabel: '먹었어요', responseMinutes: 15, schedule: FUTURE, ...over })

const send = (a: App, u: User, connectionId: string, payload: object) =>
  a.inject({ method: 'POST', url: `/v1/connections/${connectionId}/reminders`, headers: u.auth, payload })
const detail = async (a: App, u: User, connectionId: string) =>
  (await a.inject({ method: 'GET', url: `/v1/connections/${connectionId}`, headers: u.auth })).json()
const pendingOf = async (routineId: string) =>
  (await pool.query<{ send_at: Date; status: string }>(
    'select send_at, status from deliveries where routine_id = $1 order by send_at', [routineId])).rows

describe('보낸 알림 만들기', () => {
  it('A가 B에게 매주 월·수·금 15:40 알림을 보내면 B의 루틴이 되고 pending 발송이 B 시간대 15:40이다', async () => {
    const a = app()
    const { A, B, connectionId } = await pair(a)
    await pool.query(`update users set time_zone = 'America/New_York' where id = $1`, [B.userId])
    const r = await send(a, A, connectionId, input({ schedule: { type: 'weekly', weekdays: [1, 3, 5], minutes: 15 * 60 + 40 } }))
    expect(r.statusCode).toBe(201)
    const { routineId } = r.json()
    const row = (await pool.query('select * from routines where id = $1', [routineId])).rows[0]
    expect(row).toMatchObject({
      user_id: B.userId, sender_id: A.userId, connection_id: connectionId, name: '약 먹기', emoji: '💌',
      category_id: 'etc', kind: 'cycle', cycle_unit: 'week', cycle_interval: 1, cycle_count: 1000,
      cycle_title: `${await nickname(A)} · 약 먹기`, cycle_body: '저녁 약', time_zone: 'America/New_York',
      response_minutes: 15, button_label: '먹었어요',
    })
    const rows = await pendingOf(routineId)
    expect(rows.length).toBeGreaterThan(0)
    for (const d of rows.slice(0, 10)) {
      const local = DateTime.fromJSDate(d.send_at, { zone: 'America/New_York' })
      expect(local.toFormat('HH:mm')).toBe('15:40')
      expect([1, 3, 5]).toContain(local.weekday)
      expect(d.status).toBe('pending')
    }
  })

  it('once 날짜가 지난 시각이면 400 in_past', async () => {
    const a = app()
    const { A, connectionId } = await pair(a)
    const yesterday = DateTime.now().setZone('Asia/Seoul').minus({ days: 1 }).toISODate()
    const r = await send(a, A, connectionId, input({ schedule: { type: 'once', date: yesterday, minutes: 600 } }))
    expect(r.statusCode).toBe(400)
    expect(r.json()).toEqual({ error: 'in_past' })
  })

  it('잘못된 입력은 400 invalid_input', async () => {
    const a = app()
    const { A, connectionId } = await pair(a)
    for (const bad of [
      input({ title: '' }), input({ title: 'x'.repeat(101) }), input({ body: 'x'.repeat(501) }),
      input({ buttonLabel: 'x'.repeat(21) }), input({ responseMinutes: 10 }),
      input({ schedule: { type: 'weekly', weekdays: [3, 1], minutes: 600 } }),
      input({ schedule: { type: 'weekly', weekdays: [], minutes: 600 } }),
      input({ schedule: { type: 'once', date: '2030-02-30', minutes: 600 } }),
      input({ schedule: { type: 'once', date: '2030-06-01', minutes: 1440 } }),
    ]) {
      const r = await send(a, A, connectionId, bad)
      expect(r.statusCode, JSON.stringify(bad)).toBe(400)
      expect(r.json()).toEqual({ error: 'invalid_input' })
    }
  })

  it('버튼 글자와 응답 시간을 빼면 확인했어요·15분', async () => {
    const a = app()
    const { A, connectionId } = await pair(a)
    const { routineId } = (await send(a, A, connectionId, { title: '약', schedule: FUTURE })).json()
    const row = (await pool.query('select button_label, response_minutes, cycle_body from routines where id = $1', [routineId])).rows[0]
    expect(row).toEqual({ button_label: '확인했어요', response_minutes: 15, cycle_body: '' })
  })

  it('11번째 활성 알림은 409 limit_reached, 하나 멈추면 다시 된다', async () => {
    const a = app()
    const { A, B, connectionId } = await pair(a)
    const ids: string[] = []
    for (let i = 0; i < 10; i++) {
      const r = await send(a, A, connectionId, input({ title: `알림${i}` }))
      expect(r.statusCode).toBe(201)
      ids.push(r.json().routineId)
    }
    // 받는 쪽이 보낸 알림은 따로 센다.
    expect((await send(a, B, connectionId, input())).statusCode).toBe(201)
    const over = await send(a, A, connectionId, input())
    expect(over.statusCode).toBe(409)
    expect(over.json()).toEqual({ error: 'limit_reached' })
    const del = await a.inject({ method: 'DELETE', url: `/v1/connections/${connectionId}/reminders/${ids[0]}`, headers: A.auth })
    expect(del.statusCode).toBe(204)
    expect((await send(a, A, connectionId, input())).statusCode).toBe(201)
  })

  it('금칙어 제목은 400 banned_word field=title', async () => {
    const a = app()
    const { A, connectionId } = await pair(a)
    const r = await send(a, A, connectionId, input({ title: '씨발' }))
    expect(r.statusCode).toBe(400)
    expect(r.json()).toEqual({ error: 'banned_word', field: 'title' })
  })

  it('C(연결 밖)는 POST 404', async () => {
    const a = app()
    const { C, connectionId } = await pair(a)
    const r = await send(a, C, connectionId, input())
    expect(r.statusCode).toBe(404)
  })

  it('끊긴 연결에는 만들기·바꾸기·멈추기가 404', async () => {
    const a = app()
    const { A, connectionId } = await pair(a)
    const { routineId } = (await send(a, A, connectionId, input())).json()
    expect((await a.inject({ method: 'DELETE', url: `/v1/connections/${connectionId}`, headers: A.auth })).statusCode).toBe(204)
    expect((await send(a, A, connectionId, input())).statusCode).toBe(404)
    const url = `/v1/connections/${connectionId}/reminders/${routineId}`
    expect((await a.inject({ method: 'PUT', url, headers: A.auth, payload: input() })).statusCode).toBe(404)
    expect((await a.inject({ method: 'DELETE', url, headers: A.auth })).statusCode).toBe(404)
  })

  it('만들기·바꾸기와 연결 끊기가 동시에 돌아도 끊긴 연결에 활성 알림이 남지 않는다', async () => {
    const a = app()
    for (let i = 0; i < 5; i++) {
      const { A, connectionId } = await pair(a)
      const { routineId } = (await send(a, A, connectionId, input())).json()
      await Promise.all([
        send(a, A, connectionId, input({ title: '동시' })),
        a.inject({ method: 'PUT', url: `/v1/connections/${connectionId}/reminders/${routineId}`, headers: A.auth, payload: input({ title: '바꿈' }) }),
        withTx(pool, (c) => endConnection(c, connectionId, new Date())),
      ])
      const left = await pool.query(
        `select 1 from routines where connection_id = $1 and status = 'active'
         union all select 1 from deliveries d join routines r on r.id = d.routine_id
          where r.connection_id = $1 and d.status = 'pending'`, [connectionId])
      expect(left.rowCount).toBe(0)
    }
  })

  it('B에게 connection_new push_messages 한 줄이 생긴다', async () => {
    const a = app()
    const { A, B, connectionId } = await pair(a)
    const { routineId } = (await send(a, A, connectionId, input({ schedule: { type: 'weekly', weekdays: [1, 3, 5], minutes: 15 * 60 + 40 } }))).json()
    await send(a, A, connectionId, input({ title: '물', schedule: { type: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7], minutes: 7 * 60 + 5 } }))
    await send(a, A, connectionId, input({ title: '병원', schedule: { type: 'once', date: '2030-06-01', minutes: 9 * 60 } }))
    const { rows } = await pool.query(
      `select user_id, title, body, link, actor_id from push_messages where kind = 'connection_new' order by created_at, body`)
    expect(rows).toHaveLength(3)
    const title = `${await nickname(A)} 님이 알림을 보냈어요`
    expect(rows.every((m) => m.user_id === B.userId && m.actor_id === A.userId && m.title === title)).toBe(true)
    expect(rows.map((m) => m.body).sort()).toEqual(['물 · 매일 07:05', '병원 · 6월 1일 09:00', '약 먹기 · 월·수·금 15:40'].sort())
    expect(rows.find((m) => m.body.startsWith('약 먹기'))!.link).toEqual({ type: 'routine', id: routineId })
  })

  it('보낸 사람 닉네임이 없으면 알림 제목과 안내 푸시에 상대를 쓴다', async () => {
    const a = app()
    const { A, connectionId } = await pair(a)
    await pool.query('update users set nickname = null where id = $1', [A.userId])
    const { routineId } = (await send(a, A, connectionId, input())).json()
    expect((await pool.query('select cycle_title from routines where id = $1', [routineId])).rows[0].cycle_title).toBe('상대 · 약 먹기')
    expect((await pool.query(`select title from push_messages where kind = 'connection_new'`)).rows[0].title).toBe('상대 님이 알림을 보냈어요')
  })
})

describe('받은 알림', () => {
  it('B의 GET /v1/routines 항목에 sender.nickname = A 닉네임', async () => {
    const a = app()
    const { A, B, connectionId } = await pair(a)
    const { routineId } = (await send(a, A, connectionId, input())).json()
    const list = (await a.inject({ method: 'GET', url: '/v1/routines', headers: B.auth })).json().routines
    expect(list.find((r: { id: string }) => r.id === routineId).sender).toEqual({ id: A.userId, nickname: await nickname(A) })
    const one = (await a.inject({ method: 'GET', url: `/v1/routines/${routineId}`, headers: B.auth })).json()
    expect(one.sender.nickname).toBe(await nickname(A))
  })

  it('일반 루틴의 sender는 null', async () => {
    const a = app()
    const { B } = await pair(a)
    await pool.query(
      `insert into routines (user_id, name, kind, start_date, notify_minutes, time_zone, cycle_unit, cycle_interval, cycle_count, cycle_title, cycle_body)
       values ($1, '내 루틴', 'cycle', '2030-01-01', 600, 'Asia/Seoul', 'day', 1, 1, 't', 'b')`, [B.userId])
    const list = (await a.inject({ method: 'GET', url: '/v1/routines', headers: B.auth })).json().routines
    expect(list).toHaveLength(1)
    expect(list[0].sender).toBeNull()
  })

  it('B의 /v1/me/button-labels에 보낸 버튼 글자가 있다', async () => {
    const a = app()
    const { A, B, connectionId } = await pair(a)
    await send(a, A, connectionId, input({ buttonLabel: '출발했어요' }))
    const { labels } = (await a.inject({ method: 'GET', url: '/v1/me/button-labels', headers: B.auth })).json()
    // 받은 알림은 미루기 없는 카테고리(.n)로 따로 등록한다.
    expect(labels).toContainEqual({ label: '출발했어요', categoryId: `${categoryIdFor('출발했어요')}.n`, snooze: false })
    expect(labels).toContainEqual({ label: '완료', categoryId: categoryIdFor('완료'), snooze: true })
    expect(labels.some((l: { categoryId: string }) => l.categoryId === categoryIdFor('출발했어요'))).toBe(false)
  })

  it('B가 PATCH/DELETE/restart/snooze/share 하면 400 sent_reminder', async () => {
    const a = app()
    const { A, B, connectionId } = await pair(a)
    const { routineId } = (await send(a, A, connectionId, input())).json()
    const deliveryId = (await pool.query('select id from deliveries where routine_id = $1', [routineId])).rows[0].id
    const calls = [
      { method: 'PATCH' as const, url: `/v1/routines/${routineId}`, payload: { name: '바꿈' } },
      { method: 'DELETE' as const, url: `/v1/routines/${routineId}` },
      { method: 'POST' as const, url: `/v1/routines/${routineId}/restart`, payload: { notifyTime: '09:00', timeZone: 'Asia/Seoul', startDate: '2030-01-01' } },
      { method: 'POST' as const, url: `/v1/deliveries/${deliveryId}/snooze` },
      { method: 'POST' as const, url: `/v1/routines/${routineId}/share`, payload: {} },
    ]
    for (const c of calls) {
      const r = await a.inject({ ...c, headers: B.auth })
      expect(r.statusCode, c.url).toBe(400)
      expect(r.json()).toEqual({ error: 'sent_reminder' })
    }
    const row = (await pool.query('select name, status from routines where id = $1', [routineId])).rows[0]
    expect(row).toEqual({ name: '약 먹기', status: 'active' })
  })

  it('B가 mute하면 루틴 stopped_by recipient, A의 GET sent 항목 active=false stoppedBy=recipient', async () => {
    const a = app()
    const { A, B, connectionId } = await pair(a)
    const { routineId } = (await send(a, A, connectionId, input())).json()
    // 보낸 사람은 받은 쪽 mute를 쓸 수 없다.
    expect((await a.inject({ method: 'POST', url: `/v1/routines/${routineId}/mute`, headers: A.auth })).statusCode).toBe(404)
    const r = await a.inject({ method: 'POST', url: `/v1/routines/${routineId}/mute`, headers: B.auth })
    expect(r.statusCode).toBe(204)
    expect((await pool.query('select status, stopped_by from routines where id = $1', [routineId])).rows[0])
      .toEqual({ status: 'stopped', stopped_by: 'recipient' })
    expect((await pendingOf(routineId)).map((d) => d.status)).toEqual(['cancelled'])
    const d = await detail(a, A, connectionId)
    expect(d.sent).toEqual([{
      routineId, title: '약 먹기', body: '저녁 약', buttonLabel: '먹었어요', responseMinutes: 15,
      schedule: FUTURE, active: false, stoppedBy: 'recipient',
    }])
    expect(d.partner).toEqual({ id: B.userId, nickname: await nickname(B) })
    expect((await detail(a, B, connectionId)).received[0]).toMatchObject({ routineId, active: false })
  })

  it('A가 PUT으로 바꾸면 이전 루틴 stopped_by sender, 새 루틴 생성, 이전 pending 발송 cancelled', async () => {
    const a = app()
    const { A, B, connectionId } = await pair(a)
    const { routineId } = (await send(a, A, connectionId, input())).json()
    const weekly = { type: 'weekly', weekdays: [2, 4], minutes: 8 * 60 }
    const r = await a.inject({
      method: 'PUT', url: `/v1/connections/${connectionId}/reminders/${routineId}`, headers: A.auth,
      payload: input({ title: '약 두 알', schedule: weekly }),
    })
    expect(r.statusCode).toBe(200)
    const newId = r.json().routineId
    expect(newId).not.toBe(routineId)
    expect((await pool.query('select status, stopped_by from routines where id = $1', [routineId])).rows[0])
      .toEqual({ status: 'stopped', stopped_by: 'sender' })
    expect((await pendingOf(routineId)).map((d) => d.status)).toEqual(['cancelled'])
    const d = await detail(a, A, connectionId)
    expect(d.sent).toEqual([expect.objectContaining({ routineId: newId, title: '약 두 알', schedule: weekly, active: true, stoppedBy: null })])
    expect((await detail(a, B, connectionId)).received.map((x: { routineId: string }) => x.routineId)).toEqual([newId])
  })

  it('PUT이 금칙어로 실패하면 이전 루틴은 그대로 활성', async () => {
    const a = app()
    const { A, connectionId } = await pair(a)
    const { routineId } = (await send(a, A, connectionId, input())).json()
    const r = await a.inject({
      method: 'PUT', url: `/v1/connections/${connectionId}/reminders/${routineId}`, headers: A.auth, payload: input({ title: '씨발' }),
    })
    expect(r.statusCode).toBe(400)
    expect((await pool.query('select status from routines where id = $1', [routineId])).rows[0].status).toBe('active')
    expect((await pendingOf(routineId)).map((x) => x.status)).toEqual(['pending'])
  })

  it('받는 사람은 PUT·DELETE로 바꿀 수 없다(404)', async () => {
    const a = app()
    const { A, B, connectionId } = await pair(a)
    const { routineId } = (await send(a, A, connectionId, input())).json()
    const url = `/v1/connections/${connectionId}/reminders/${routineId}`
    expect((await a.inject({ method: 'PUT', url, headers: B.auth, payload: input() })).statusCode).toBe(404)
    expect((await a.inject({ method: 'DELETE', url, headers: B.auth })).statusCode).toBe(404)
  })

  it('연결 상세 history는 내가 보낸 발송의 응답 상태를 최신순으로 보여 준다', async () => {
    const a = app()
    const { A, B, C, connectionId } = await pair(a)
    const { routineId } = (await send(a, A, connectionId, input())).json()
    const now = Date.now()
    const ins = async (status: string, sendAgoMin: number, sentAgoMin: number | null) =>
      (await pool.query(
        `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at, status, sent_at)
         values ($1, $2, 't', 'b', '먹었어요', $3, $3, $4, $5) returning id`,
        [routineId, B.userId, new Date(now - sendAgoMin * 60_000), status, sentAgoMin === null ? null : new Date(now - sentAgoMin * 60_000)])).rows[0].id
    const done = await ins('sent', 300, 300)
    await pool.query(`insert into completions (delivery_id, user_id, source, completed_at) values ($1, $2, 'app', $3)`,
      [done, B.userId, new Date(now - 290 * 60_000)])
    const missed = await ins('sent', 200, 200)
    const undelivered = await ins('expired', 100, null)
    const waiting = await ins('sent', 5, 5)
    await ins('sent', 31 * 24 * 60, 31 * 24 * 60) // 30일 넘은 것은 빠진다
    const d = await detail(a, A, connectionId)
    expect(d.history.map((h: { deliveryId: string; state: string }) => [h.deliveryId, h.state])).toEqual([
      [waiting, 'waiting'], [undelivered, 'undelivered'], [missed, 'missed'], [done, 'done'],
    ])
    expect(d.history[3]).toMatchObject({ routineId, title: '약 먹기', buttonLabel: '먹었어요' })
    expect(d.history[3].completedAt).not.toBeNull()
    // 받은 쪽에는 보낸 기록이 없다. 연결 밖은 404.
    expect((await detail(a, B, connectionId)).history).toEqual([])
    expect((await a.inject({ method: 'GET', url: `/v1/connections/${connectionId}`, headers: C.auth })).statusCode).toBe(404)
  })
})

describe('워커', () => {
  let fake: Awaited<ReturnType<typeof startFakeApns>>
  let client: ReturnType<typeof createApnsClient>
  beforeEach(async () => {
    const { privateKey } = await generateKeyPair('ES256', { extractable: true })
    fake = await startFakeApns(() => ({ status: 200 }))
    client = createApnsClient({ ...testConfig().apns, keyP8: await exportPKCS8(privateKey), sandboxHost: fake.url, productionHost: fake.url })
  })
  afterEach(async () => {
    await client.close()
    await fake.close()
  })

  it('B의 notify_routine=false여도 보낸 알림은 발송된다', async () => {
    const a = app()
    const { A, B, connectionId } = await pair(a)
    const { routineId } = (await send(a, A, connectionId, input())).json()
    await pool.query(`update users set notify_routine = false where id = $1`, [B.userId])
    await pool.query(`insert into devices (user_id, apns_token, environment) values ($1, 'tok', 'production')`, [B.userId])
    const sendAt = (await pendingOf(routineId))[0]!.send_at
    const r = await runOnce({ pool, apns: client, data: noDataEnv() }, new Date(sendAt.getTime() + 1000))
    expect(r.sent).toBe(1)
    const req = fake.requests.find((x) => x.path.endsWith('/tok'))!
    expect(JSON.stringify(req.body)).toContain(`${await nickname(A)} · 약 먹기`)
    // 받은 알림에는 미루기가 없는 카테고리를 쓴다.
    expect(req.body.aps.category).toBe(`${categoryIdFor('먹었어요')}.n`)
    const row = (await pool.query('select status, last_error from deliveries where routine_id = $1', [routineId])).rows[0]
    expect(row).toEqual({ status: 'sent', last_error: null })
  })
})

describe('responseState', () => {
  const sentAt = new Date('2027-01-01T00:00:00Z')
  const base = { status: 'sent', sentAt, completedAt: null, responseMinutes: 15 }
  it('완료가 있으면 done', () => {
    expect(responseState({ ...base, completedAt: new Date('2027-01-01T01:00:00Z') }, new Date('2027-01-02T00:00:00Z'))).toBe('done')
  })
  it('expired·failed는 undelivered', () => {
    expect(responseState({ ...base, status: 'expired', sentAt: null }, sentAt)).toBe('undelivered')
    expect(responseState({ ...base, status: 'failed', sentAt: null }, sentAt)).toBe('undelivered')
  })
  it('응답 시간 안이면 waiting', () => {
    expect(responseState(base, new Date(sentAt.getTime() + 14 * 60_000))).toBe('waiting')
  })
  it('응답 시간이 지나면 missed', () => {
    expect(responseState(base, new Date(sentAt.getTime() + 15 * 60_000))).toBe('missed')
  })
})
