import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type pg from 'pg'
import { buildApp } from '../src/app.js'
import { testConfig, testPool, resetDb } from './helpers.js'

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

async function newSession(a: ReturnType<typeof app>) {
  const body = (await a.inject({ method: 'POST', url: '/v1/dev/session' })).json()
  return { ...body, auth: { authorization: `Bearer ${body.accessToken}` } } as {
    accessToken: string
    userId: string
    auth: { authorization: string }
  }
}

describe('dev flow', () => {
  it('세션 → 기기 등록 → 테스트 루틴 → 버튼 문구 목록', async () => {
    const a = app()
    const { auth } = await newSession(a)
    expect(
      (
        await a.inject({
          method: 'POST',
          url: '/v1/devices',
          headers: auth,
          payload: { apnsToken: 'a'.repeat(64), environment: 'sandbox' },
        })
      ).statusCode,
    ).toBe(204)
    const r = await a.inject({
      method: 'POST',
      url: '/v1/dev/test-routines',
      headers: auth,
      payload: {
        name: '영어 단어',
        buttonLabel: '외웠어요',
        steps: ['apple', 'banana'],
        firstSendAt: '2026-12-06T00:00:00Z',
        intervalSeconds: 60,
      },
    })
    expect(r.statusCode).toBe(201)
    expect(r.json().deliveryIds).toHaveLength(2)
    const rows = (
      await pool.query(
        'select body, send_at, next_attempt_at, title from deliveries order by send_at',
      )
    ).rows
    expect(rows.map((x) => x.body)).toEqual(['apple', 'banana'])
    expect(rows[1].send_at.toISOString()).toBe('2026-12-06T00:01:00.000Z')
    expect(rows[1].next_attempt_at.toISOString()).toBe('2026-12-06T00:01:00.000Z')
    expect(rows[0].title).toBe('영어 단어')
    const labels = (await a.inject({ url: '/v1/me/button-labels', headers: auth })).json().labels
    expect(labels).toEqual(
      expect.arrayContaining([
        { label: '완료', categoryId: 'nt.727333ab0740' },
        { label: '외웠어요', categoryId: 'nt.544f59751e2d' },
      ]),
    )
    expect(labels).toHaveLength(2)
  })

  it('버튼 문구 목록: 최근 24시간 안에 보낸 문구도 포함하고 공백만 다른 문구는 하나로 합친다', async () => {
    const a = app()
    const { auth, userId } = await newSession(a)
    const routineId = (await pool.query('insert into routines (user_id, name) values ($1, $2) returning id', [userId, 'r'])).rows[0].id
    const add = (label: string, status: string, sentAt: string | null) =>
      pool.query(
        `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at, status, sent_at)
         values ($1, $2, 't', 'b', $3, now(), now(), $4, $5)`,
        [routineId, userId, label, status, sentAt],
      )
    await add('외웠어요', 'sent', new Date(Date.now() - 60_000).toISOString())
    await add('오래됨', 'sent', new Date(Date.now() - 25 * 3600_000).toISOString())
    await add('읽었어요', 'pending', null)
    await add(' 읽었어요 ', 'pending', null)
    await add('완료 ', 'pending', null)
    const labels = (await a.inject({ url: '/v1/me/button-labels', headers: auth })).json().labels
    expect(labels[0]).toEqual({ label: '완료', categoryId: 'nt.727333ab0740' })
    expect(labels).toHaveLength(3)
    expect(labels.map((l: { label: string }) => l.label.trim()).sort()).toEqual(['완료', '외웠어요', '읽었어요'].sort())
    expect(new Set(labels.map((l: { categoryId: string }) => l.categoryId)).size).toBe(3)
  })

  it('같은 APNs 토큰을 다른 사용자가 등록하면 그 사용자로 옮겨진다', async () => {
    const a = app()
    const u1 = await newSession(a)
    const u2 = await newSession(a)
    const token = 'b'.repeat(64)
    await a.inject({ method: 'POST', url: '/v1/devices', headers: u1.auth, payload: { apnsToken: token, environment: 'sandbox' } })
    const r = await a.inject({ method: 'POST', url: '/v1/devices', headers: u2.auth, payload: { apnsToken: token, environment: 'production' } })
    expect(r.statusCode).toBe(204)
    const rows = (await pool.query('select user_id, environment from devices')).rows
    expect(rows).toHaveLength(1)
    expect(rows[0].user_id).toBe(u2.userId)
    expect(rows[0].environment).toBe('production')
  })

  it('토큰 없이 /v1/devices는 401', async () => {
    const r = await app().inject({
      method: 'POST',
      url: '/v1/devices',
      payload: { apnsToken: 'c'.repeat(64), environment: 'sandbox' },
    })
    expect(r.statusCode).toBe(401)
  })

  it('틀린 토큰은 401', async () => {
    const r = await app().inject({
      method: 'GET',
      url: '/v1/me/button-labels',
      headers: { authorization: 'Bearer nope' },
    })
    expect(r.statusCode).toBe(401)
  })

  it('devAuthEnabled=false면 dev 라우트는 404', async () => {
    const a = buildApp({ config: testConfig({ devAuthEnabled: false }), pool })
    expect((await a.inject({ method: 'POST', url: '/v1/dev/session' })).statusCode).toBe(404)
    expect((await a.inject({ method: 'POST', url: '/v1/dev/test-routines', payload: {} })).statusCode).toBe(404)
  })

  it('steps가 11개면 400', async () => {
    const a = app()
    const { auth } = await newSession(a)
    const r = await a.inject({
      method: 'POST',
      url: '/v1/dev/test-routines',
      headers: auth,
      payload: {
        name: 'n',
        buttonLabel: 'b',
        steps: Array.from({ length: 11 }, (_, i) => `s${i}`),
        firstSendAt: '2026-12-06T00:00:00Z',
        intervalSeconds: 60,
      },
    })
    expect(r.statusCode).toBe(400)
  })
})
