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

async function setup(a: ReturnType<typeof app>) {
  const s = (await a.inject({ method: 'POST', url: '/v1/dev/session' })).json()
  const auth = { authorization: `Bearer ${s.accessToken}` }
  const r = await a.inject({
    method: 'POST',
    url: '/v1/dev/test-routines',
    headers: auth,
    payload: {
      name: '영어 단어',
      buttonLabel: '외웠어요',
      steps: ['apple'],
      firstSendAt: '2026-12-06T00:00:00Z',
      intervalSeconds: 60,
    },
  })
  return { auth, deliveryId: r.json().deliveryIds[0] as string }
}

const count = async () =>
  (await pool.query('select count(*)::int c from completions')).rows[0].c as number

describe('POST /v1/completions', () => {
  it('같은 완료를 두 번 보내면 하나만 남고 두 번째는 첫 기록을 돌려준다', async () => {
    const a = app()
    const { auth, deliveryId } = await setup(a)
    const post = (payload: object) =>
      a.inject({ method: 'POST', url: '/v1/completions', headers: auth, payload })
    const first = await post({ deliveryId, source: 'phone', completedAt: '2026-12-06T01:00:00Z' })
    const second = await post({ deliveryId, source: 'watch', completedAt: '2026-12-06T01:00:05Z' })
    expect(first.statusCode).toBe(201)
    expect(second.statusCode).toBe(200)
    expect(second.json()).toEqual(first.json())
    expect(first.json()).toEqual({
      completionId: expect.any(String),
      deliveryId,
      completedAt: '2026-12-06T01:00:00.000Z',
    })
    expect(await count()).toBe(1)
    expect((await pool.query('select source from completions')).rows[0].source).toBe('phone')
  })

  it('동시에 10번 보내도 하나만 남는다', async () => {
    const a = app()
    const { auth, deliveryId } = await setup(a)
    const res = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        a.inject({
          method: 'POST',
          url: '/v1/completions',
          headers: auth,
          payload: {
            deliveryId,
            source: i % 2 ? 'watch' : 'phone',
            completedAt: `2026-12-06T01:00:0${i}Z`,
          },
        }),
      ),
    )
    expect(res.filter((r) => r.statusCode === 201)).toHaveLength(1)
    expect(res.filter((r) => r.statusCode === 200)).toHaveLength(9)
    for (const r of res) expect(r.json()).toEqual(res[0].json())
    expect(await count()).toBe(1)
  })

  it('다른 사용자의 deliveryId면 404이고 행을 만들지 않는다', async () => {
    const a = app()
    const owner = await setup(a)
    const other = await setup(a)
    const r = await a.inject({
      method: 'POST',
      url: '/v1/completions',
      headers: other.auth,
      payload: { deliveryId: owner.deliveryId, source: 'phone', completedAt: '2026-12-06T01:00:00Z' },
    })
    expect(r.statusCode).toBe(404)
    expect(await count()).toBe(0)
  })

  it('없는 deliveryId면 404', async () => {
    const a = app()
    const { auth } = await setup(a)
    const r = await a.inject({
      method: 'POST',
      url: '/v1/completions',
      headers: auth,
      payload: {
        deliveryId: '00000000-0000-4000-8000-000000000000',
        source: 'app',
        completedAt: '2026-12-06T01:00:00Z',
      },
    })
    expect(r.statusCode).toBe(404)
  })

  it('source가 tablet이면 400', async () => {
    const a = app()
    const { auth, deliveryId } = await setup(a)
    const r = await a.inject({
      method: 'POST',
      url: '/v1/completions',
      headers: auth,
      payload: { deliveryId, source: 'tablet', completedAt: '2026-12-06T01:00:00Z' },
    })
    expect(r.statusCode).toBe(400)
  })

  it('인증이 없으면 401', async () => {
    const a = app()
    const { deliveryId } = await setup(a)
    const r = await a.inject({
      method: 'POST',
      url: '/v1/completions',
      payload: { deliveryId, source: 'app', completedAt: '2026-12-06T01:00:00Z' },
    })
    expect(r.statusCode).toBe(401)
  })
})
