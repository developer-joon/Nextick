import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type pg from 'pg'
import { buildApp } from '../src/app.js'
import { applyAction } from '../src/community/moderation.js'
import { createTestUser, resetDb, testConfig, testPool } from './helpers.js'

let pool: pg.Pool
beforeAll(() => { pool = testPool() })
afterAll(async () => { await pool.end() })
beforeEach(async () => { await resetDb(pool) })

const app = () => buildApp({ config: testConfig({ adminApiKey: 'admin-key' }), pool })
type App = ReturnType<typeof app>
type User = Awaited<ReturnType<typeof createTestUser>>
const admin = { 'x-admin-key': 'admin-key' }

const nickname = async (u: User) =>
  (await pool.query('select nickname from users where id = $1', [u.userId])).rows[0].nickname as string

const newCode = async (a: App, u: User) =>
  (await a.inject({ method: 'POST', url: '/v1/connections/codes', headers: u.auth, payload: { kind: 'couple' } })).json().code as string
const connectWith = (a: App, u: User, code: string) =>
  a.inject({ method: 'POST', url: '/v1/connections', headers: u.auth, payload: { code, agreed: true } })
const block = (a: App, u: User, target: User) =>
  a.inject({ method: 'PUT', url: `/v1/users/${target.userId}/block`, headers: u.auth })

async function pair(a: App) {
  const [A, B, C] = [await createTestUser(pool), await createTestUser(pool), await createTestUser(pool)]
  const connectionId = (await connectWith(a, B, await newCode(a, A))).json().connectionId as string
  return { A, B, C, connectionId }
}

async function send(a: App, u: User, connectionId: string, title = '약 먹기') {
  const res = await a.inject({
    method: 'POST', url: `/v1/connections/${connectionId}/reminders`, headers: u.auth,
    payload: { title, body: '저녁 약', buttonLabel: '먹었어요', schedule: { type: 'once', date: '2030-06-01', minutes: 540 } },
  })
  expect(res.statusCode).toBe(201)
  return res.json().routineId as string
}

const report = (a: App, u: User, routineId: string) => a.inject({
  method: 'POST', url: '/v1/reports', headers: u.auth,
  payload: { targetType: 'sent_reminder', targetId: routineId, reason: 'abuse' },
})

const routine = async (id: string) =>
  (await pool.query('select status, stopped_by from routines where id = $1', [id])).rows[0]
const deliveryStatuses = async (id: string) =>
  (await pool.query('select distinct status from deliveries where routine_id = $1', [id])).rows.map((r) => r.status)

describe('보낸 알림 신고', () => {
  it('B가 받은 알림을 신고하면 reports에 sent_reminder, owner는 A, 관리자 목록에 제목이 보인다', async () => {
    const a = app()
    const { A, B, connectionId } = await pair(a)
    const routineId = await send(a, A, connectionId)

    expect((await report(a, B, routineId)).statusCode).toBe(201)
    expect((await report(a, B, routineId)).statusCode).toBe(200)
    const { rows } = await pool.query('select target_type, target_id, reporter_id from reports')
    expect(rows).toEqual([{ target_type: 'sent_reminder', target_id: routineId, reporter_id: B.userId }])

    const list = (await a.inject({ method: 'GET', url: '/admin/reports', headers: admin })).json()
    expect(list).toMatchObject([{ targetType: 'sent_reminder', targetName: '약 먹기', authorId: A.userId, count: 1 }])

    const resolved = await a.inject({
      method: 'POST', url: '/admin/reports/resolve', headers: admin,
      payload: { targetType: 'sent_reminder', targetId: routineId },
    })
    expect(resolved.json()).toEqual({ resolved: 1 })
    await a.close()
  })

  it('받는 사람이 아닌 사람의 신고는 404', async () => {
    const a = app()
    const { A, C, connectionId } = await pair(a)
    const routineId = await send(a, A, connectionId)
    expect((await report(a, A, routineId)).statusCode).toBe(404)
    expect((await report(a, C, routineId)).statusCode).toBe(404)
    expect((await pool.query('select 1 from reports')).rowCount).toBe(0)
    await a.close()
  })
})

describe('신고하면 받은 알림이 꺼진다', () => {
  it('B가 받은 알림을 신고하면 루틴이 recipient로 멈추고 pending 발송이 cancelled', async () => {
    const a = app()
    const { A, B, connectionId } = await pair(a)
    const routineId = await send(a, A, connectionId)
    expect(await deliveryStatuses(routineId)).toEqual(['pending'])
    expect((await report(a, B, routineId)).statusCode).toBe(201)
    expect(await routine(routineId)).toEqual({ status: 'stopped', stopped_by: 'recipient' })
    expect(await deliveryStatuses(routineId)).toEqual(['cancelled'])
    await a.close()
  })
})

describe('정지', () => {
  const suspend = (a: App, u: User) => a.inject({
    method: 'POST', url: `/admin/users/${u.userId}/suspend`, headers: admin, payload: { reason: '욕설' },
  })

  it('A를 정지하면 연결이 끊기고 서로 보낸 알림이 멈추며, A의 보낸 알림 신고도 처리된다', async () => {
    const a = app()
    const { A, B, connectionId } = await pair(a)
    const toB = await send(a, A, connectionId)
    const toA = await send(a, B, connectionId)
    expect((await report(a, B, toB)).statusCode).toBe(201)

    expect((await suspend(a, A)).statusCode).toBe(200)

    expect((await pool.query('select ended_at from connections where id = $1', [connectionId])).rows[0].ended_at).not.toBeNull()
    expect(await routine(toA)).toEqual({ status: 'stopped', stopped_by: 'disconnect' })
    expect(await deliveryStatuses(toA)).toEqual(['cancelled'])
    const open = await pool.query('select target_type from reports where resolved_at is null')
    expect(open.rows).toEqual([])
    await a.close()
  })

  it('정지된 사용자는 코드 만들기·미리보기·연결·알림 만들기·바꾸기가 403 suspended', async () => {
    const a = app()
    const { A, B, C, connectionId } = await pair(a)
    const routineId = await send(a, A, connectionId)
    const code = await newCode(a, B)
    // 연결을 끊지 않고 정지 표시만 해서 경로의 정지 확인만 본다.
    await pool.query('update users set suspended_at = now() where id = any($1::uuid[])', [[A.userId, C.userId]])
    const reminder = { title: '약', schedule: { type: 'once', date: '2030-06-01', minutes: 540 } }
    const res = [
      await a.inject({ method: 'POST', url: '/v1/connections/codes', headers: C.auth, payload: { kind: 'couple' } }),
      await a.inject({ method: 'POST', url: '/v1/connections/preview', headers: C.auth, payload: { code } }),
      await connectWith(a, C, code),
      await a.inject({ method: 'POST', url: `/v1/connections/${connectionId}/reminders`, headers: A.auth, payload: reminder }),
      await a.inject({ method: 'PUT', url: `/v1/connections/${connectionId}/reminders/${routineId}`, headers: A.auth, payload: reminder }),
    ]
    for (const r of res) {
      expect(r.statusCode).toBe(403)
      expect(r.json()).toEqual({ error: 'suspended' })
    }
    expect(await routine(routineId)).toEqual({ status: 'active', stopped_by: null })
    expect((await pool.query('select 1 from connection_code_failures')).rowCount).toBe(0)
    await a.close()
  })

  it('알림 만들기의 외래키 잠금(KEY SHARE)이 걸린 동안에도 정지가 사용자 행에서 기다리지 않는다', async () => {
    const a = app()
    const { A } = await pair(a)
    const other = await pool.connect()
    try {
      // 연결을 먼저 잠그고 routines를 넣는 트랜잭션이 users에 거는 잠금과 같다.
      await other.query('begin')
      await other.query('select 1 from users where id = $1 for key share', [A.userId])
      const c = await pool.connect()
      try {
        await c.query('begin')
        await c.query(`set local lock_timeout = '1s'`)
        expect(await applyAction(c, 'user', A.userId, '욕설', new Date())).toBe('ok')
        await c.query('commit')
      } finally {
        c.release()
      }
    } finally {
      await other.query('rollback')
      other.release()
    }
    await a.close()
  })
})

describe('차단', () => {
  it('A가 B를 차단하면 연결이 끊기고 서로 보낸 알림 pending이 cancelled', async () => {
    const a = app()
    const { A, B, connectionId } = await pair(a)
    const toB = await send(a, A, connectionId)
    const toA = await send(a, B, connectionId)

    expect((await block(a, A, B)).statusCode).toBe(200)

    expect((await pool.query('select ended_at from connections where id = $1', [connectionId])).rows[0].ended_at).not.toBeNull()
    for (const id of [toB, toA]) {
      expect(await routine(id)).toEqual({ status: 'stopped', stopped_by: 'disconnect' })
      expect(await deliveryStatuses(id)).toEqual(['cancelled'])
    }
    await a.close()
  })

  it('차단 관계면 어느 방향이든 코드가 invalid_code이고 실패로 센다', async () => {
    const a = app()
    for (const inviterBlocks of [true, false]) {
      const [A, B] = [await createTestUser(pool), await createTestUser(pool)]
      const code = await newCode(a, A)
      await (inviterBlocks ? block(a, A, B) : block(a, B, A))
      const preview = await a.inject({ method: 'POST', url: '/v1/connections/preview', headers: B.auth, payload: { code } })
      const connected = await connectWith(a, B, code)
      for (const res of [preview, connected]) {
        expect(res.statusCode).toBe(404)
        expect(res.json()).toEqual({ error: 'invalid_code' })
      }
      const failures = await pool.query('select 1 from connection_code_failures where user_id = $1', [B.userId])
      expect(failures.rowCount).toBe(2)
    }
    expect((await pool.query('select 1 from connections')).rowCount).toBe(0)
    await a.close()
  })
})

describe('탈퇴', () => {
  it('A가 탈퇴하면 B의 받은 알림이 멈추고 ended에 나온다', async () => {
    const a = app()
    const { A, B, connectionId } = await pair(a)
    const toB = await send(a, A, connectionId)

    expect((await a.inject({ method: 'DELETE', url: '/v1/me', headers: A.auth })).statusCode).toBe(204)

    expect(await routine(toB)).toEqual({ status: 'stopped', stopped_by: 'disconnect' })
    expect(await deliveryStatuses(toB)).toEqual(['cancelled'])
    const list = (await a.inject({ method: 'GET', url: '/v1/connections', headers: B.auth })).json()
    expect(list.connections).toEqual([])
    expect(list.ended).toMatchObject([{ id: connectionId, partnerNickname: null }])
    await a.close()
  })
})

describe('내 데이터', () => {
  it('export에 connections·sentReminders·receivedReminders', async () => {
    const a = app()
    const { A, B, connectionId } = await pair(a)
    const toB = await send(a, A, connectionId, '약 먹기')
    const toA = await send(a, B, connectionId, '물 마시기')

    const data = (await a.inject({ method: 'GET', url: '/v1/me/export', headers: A.auth })).json()

    expect(data.connections).toEqual([
      { kind: 'couple', partnerNickname: await nickname(B), createdAt: expect.any(String), endedAt: null },
    ])
    const common = {
      body: '저녁 약', buttonLabel: '먹었어요', responseMinutes: 15,
      schedule: { type: 'once', date: '2030-06-01', minutes: 540 }, active: true, stoppedBy: null, createdAt: expect.any(String),
    }
    expect(data.sentReminders).toEqual([{ routineId: toB, title: '약 먹기', ...common }])
    expect(data.receivedReminders).toEqual([{ routineId: toA, title: '물 마시기', ...common }])
    await a.close()
  })
})
