import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type pg from 'pg'
import { buildApp } from '../src/app.js'
import { endConnectionsBetween, endConnectionsOf } from '../src/connections/store.js'
import { withTx } from '../src/db.js'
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
})

const app = () => buildApp({ config: testConfig(), pool })
type App = ReturnType<typeof app>
type User = Awaited<ReturnType<typeof createTestUser>>

const makeCode = (a: App, u: User) =>
  a.inject({ method: 'POST', url: '/v1/connections/codes', headers: u.auth, payload: { kind: 'couple' } })
const preview = (a: App, u: User, code: string) =>
  a.inject({ method: 'POST', url: '/v1/connections/preview', headers: u.auth, payload: { code } })
const connectWith = (a: App, u: User, code: string) =>
  a.inject({ method: 'POST', url: '/v1/connections', headers: u.auth, payload: { code, agreed: true } })
const list = async (a: App, u: User) =>
  (await a.inject({ method: 'GET', url: '/v1/connections', headers: u.auth })).json()
const remove = (a: App, u: User, id: string) =>
  a.inject({ method: 'DELETE', url: `/v1/connections/${id}`, headers: u.auth })
const nickname = async (u: User) =>
  (await pool.query('select nickname from users where id = $1', [u.userId])).rows[0].nickname as string
const wrong = (code: string) => (code === '000000' ? '000001' : '000000')

async function pair(a: App) {
  const [A, B, C] = [await createTestUser(pool), await createTestUser(pool), await createTestUser(pool)]
  const { code } = (await makeCode(a, A)).json()
  const connectionId = (await connectWith(a, B, code)).json().connectionId as string
  return { A, B, C, connectionId }
}

// 연결로 보낸 알림 루틴과 pending 발송 하나를 직접 넣는다.
async function insertReminder(connectionId: string, sender: User, recipient: User) {
  const { rows } = await pool.query<{ id: string }>(
    `insert into routines (user_id, name, kind, sender_id, connection_id, response_minutes)
     values ($1, '약 먹기', 'cycle', $2, $3, 15) returning id`, [recipient.userId, sender.userId, connectionId])
  const routineId = rows[0]!.id
  await pool.query(
    `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at)
     values ($1, $2, 't', 'b', '했어요', now() + interval '1 day', now() + interval '1 day')`, [routineId, recipient.userId])
  return routineId
}

const reminderState = async (routineId: string) =>
  (await pool.query(
    `select r.status, r.stopped_by, d.status as delivery from routines r join deliveries d on d.routine_id = r.id
     where r.id = $1`, [routineId])).rows[0]

describe('연결 코드와 연결', () => {
  it('코드를 만들면 6자리 숫자이고 30분 뒤 만료된다', async () => {
    const a = app()
    const A = await createTestUser(pool)
    const before = Date.now()
    const r = await makeCode(a, A)
    const after = Date.now()
    expect(r.statusCode).toBe(201)
    expect(r.json().code).toMatch(/^\d{6}$/)
    const expires = Date.parse(r.json().expiresAt)
    expect(expires).toBeGreaterThanOrEqual(before + 30 * 60_000)
    expect(expires).toBeLessThanOrEqual(after + 30 * 60_000)
  })

  it('새 코드를 만들면 이전 코드는 invalid_code', async () => {
    const a = app()
    const [A, B] = [await createTestUser(pool), await createTestUser(pool)]
    const first = (await makeCode(a, A)).json().code
    const second = (await makeCode(a, A)).json().code
    if (first !== second) {
      const r = await connectWith(a, B, first)
      expect(r.statusCode).toBe(404)
      expect(r.json()).toEqual({ error: 'invalid_code' })
    }
    expect((await pool.query('select code from connection_codes')).rows).toEqual([{ code: second }])
  })

  it('B가 A의 코드로 연결하면 양쪽 GET에 상대 닉네임이 보이고 코드는 지워진다', async () => {
    const a = app()
    const [A, B] = [await createTestUser(pool), await createTestUser(pool)]
    const { code } = (await makeCode(a, A)).json()
    const p = await preview(a, B, code)
    expect(p.statusCode).toBe(200)
    expect(p.json()).toEqual({ inviter: { id: A.userId, nickname: await nickname(A) } })
    const r = await connectWith(a, B, code)
    expect(r.statusCode).toBe(201)
    const id = r.json().connectionId
    expect(await list(a, A)).toEqual({
      connections: [{ id, kind: 'couple', partner: { id: B.userId, nickname: await nickname(B) }, createdAt: expect.any(String) }],
      ended: [],
    })
    expect((await list(a, B)).connections[0].partner).toEqual({ id: A.userId, nickname: await nickname(A) })
    const again = await connectWith(a, B, code)
    expect(again.statusCode).toBe(404)
    expect(again.json()).toEqual({ error: 'invalid_code' })
  })

  it('30분 지난 코드는 invalid_code', async () => {
    const a = app()
    const [A, B] = [await createTestUser(pool), await createTestUser(pool)]
    const { code } = (await makeCode(a, A)).json()
    await pool.query(`update connection_codes set expires_at = now() - interval '1 second'`)
    expect((await preview(a, B, code)).statusCode).toBe(404)
    const r = await connectWith(a, B, code)
    expect(r.statusCode).toBe(404)
    expect(r.json()).toEqual({ error: 'invalid_code' })
  })

  it('자기 코드는 self_code', async () => {
    const a = app()
    const A = await createTestUser(pool)
    const { code } = (await makeCode(a, A)).json()
    for (const r of [await preview(a, A, code), await connectWith(a, A, code)]) {
      expect(r.statusCode).toBe(400)
      expect(r.json()).toEqual({ error: 'self_code' })
    }
  })

  it('이미 연인이 있는 사람은 코드 생성·연결 모두 409 already_connected', async () => {
    const a = app()
    const { A, B, C } = await pair(a)
    for (const u of [A, B]) {
      const r = await makeCode(a, u)
      expect(r.statusCode).toBe(409)
      expect(r.json()).toEqual({ error: 'already_connected' })
    }
    const { code } = (await makeCode(a, C)).json()
    const r = await connectWith(a, A, code)
    expect(r.statusCode).toBe(409)
    expect(r.json()).toEqual({ error: 'already_connected' })
  })

  it('코드를 만든 사람이 그새 다른 사람과 연결됐으면 already_connected', async () => {
    const a = app()
    const [A, B, C] = [await createTestUser(pool), await createTestUser(pool), await createTestUser(pool)]
    const codeA = (await makeCode(a, A)).json().code
    const codeB = (await makeCode(a, B)).json().code
    expect((await connectWith(a, A, codeB)).statusCode).toBe(201)
    const r = await connectWith(a, C, codeA)
    expect(r.statusCode).toBe(409)
  })

  it('두 사람이 동시에 같은 코드로 연결해도 하나만 만들어진다', async () => {
    const a = app()
    const [A, B, C] = [await createTestUser(pool), await createTestUser(pool), await createTestUser(pool)]
    const { code } = (await makeCode(a, A)).json()
    const res = await Promise.all([connectWith(a, B, code), connectWith(a, C, code)])
    expect(res.filter((r) => r.statusCode === 201)).toHaveLength(1)
    expect((await pool.query('select 1 from connections')).rowCount).toBe(1)
  })

  it('틀린 코드 5회 뒤 6번째는 정답이어도 429', async () => {
    const a = app()
    const [A, B] = [await createTestUser(pool), await createTestUser(pool)]
    const { code } = (await makeCode(a, A)).json()
    // preview와 연결의 실패를 합쳐 센다.
    for (let i = 0; i < 5; i++) {
      const r = await (i % 2 ? connectWith : preview)(a, B, wrong(code))
      expect(r.statusCode).toBe(404)
    }
    for (const r of [await preview(a, B, code), await connectWith(a, B, code)]) {
      expect(r.statusCode).toBe(429)
      expect(r.json()).toEqual({ error: 'too_many_attempts' })
    }
    await pool.query(`update connection_code_failures set created_at = now() - interval '11 minutes'`)
    expect((await connectWith(a, B, code)).statusCode).toBe(201)
  })

  it('동시에 틀린 코드를 보내도 5번까지만 확인한다', async () => {
    const a = app()
    const B = await createTestUser(pool)
    const res = await Promise.all(Array.from({ length: 10 }, () => preview(a, B, '000000')))
    expect(res.filter((r) => r.statusCode === 404)).toHaveLength(5)
    expect(res.filter((r) => r.statusCode === 429)).toHaveLength(5)
  })

  it('agreed 없이 연결하면 400 invalid_input', async () => {
    const a = app()
    const [A, B] = [await createTestUser(pool), await createTestUser(pool)]
    const { code } = (await makeCode(a, A)).json()
    for (const payload of [{ code }, { code, agreed: false }, { code, agreed: 'true' }]) {
      const r = await a.inject({ method: 'POST', url: '/v1/connections', headers: B.auth, payload })
      expect(r.statusCode).toBe(400)
      expect(r.json()).toEqual({ error: 'invalid_input' })
    }
    expect((await pool.query('select 1 from connections')).rowCount).toBe(0)
  })
})

describe('연결 끊기', () => {
  it('끊으면 양쪽 connections에서 빠지고 ended에 나온다, 상대 루틴의 pending 발송은 cancelled', async () => {
    const a = app()
    const { A, B, connectionId } = await pair(a)
    const toB = await insertReminder(connectionId, A, B)
    const toA = await insertReminder(connectionId, B, A)
    const r = await remove(a, A, connectionId)
    expect(r.statusCode).toBe(204)
    for (const [me, other] of [[A, B], [B, A]] as const) {
      expect(await list(a, me)).toEqual({
        connections: [],
        ended: [{ id: connectionId, partnerNickname: await nickname(other), endedAt: expect.any(String) }],
      })
    }
    for (const id of [toB, toA]) {
      expect(await reminderState(id)).toEqual({ status: 'stopped', stopped_by: 'disconnect', delivery: 'cancelled' })
    }
    expect((await remove(a, B, connectionId)).statusCode).toBe(404)
    await pool.query(`update connections set ended_at = now() - interval '31 days'`)
    expect((await list(a, A)).ended).toEqual([])
  })

  it('연결에 속하지 않은 사람의 DELETE는 404', async () => {
    const a = app()
    const { A, C, connectionId } = await pair(a)
    expect((await remove(a, C, connectionId)).statusCode).toBe(404)
    expect((await remove(a, C, 'nope')).statusCode).toBe(404)
    expect((await list(a, A)).connections).toHaveLength(1)
  })

  it('상대 계정이 지워져도 남은 사람은 ended를 본다', async () => {
    const a = app()
    const { A, B, connectionId } = await pair(a)
    await withTx(pool, (c) => endConnectionsOf(c, B.userId, new Date()))
    await pool.query('delete from users where id = $1', [B.userId])
    expect((await list(a, A)).ended).toEqual([{ id: connectionId, partnerNickname: null, endedAt: expect.any(String) }])
  })

  it('endConnectionsBetween은 두 사람 사이의 연결만 끊는다', async () => {
    const a = app()
    const { A, B, C, connectionId } = await pair(a)
    await withTx(pool, (c) => endConnectionsBetween(c, A.userId, C.userId, new Date()))
    expect((await list(a, A)).connections).toHaveLength(1)
    await withTx(pool, (c) => endConnectionsBetween(c, B.userId, A.userId, new Date()))
    expect((await list(a, A)).ended[0].id).toBe(connectionId)
  })
})
