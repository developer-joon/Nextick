import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type pg from 'pg'
import { buildApp } from '../src/app.js'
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

describe('GET /v1/categories', () => {
  it('인증이 없으면 401', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const r = await app.inject({ method: 'GET', url: '/v1/categories' })
    expect(r.statusCode).toBe(401)
  })

  it('20개를 position 순으로 준다', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const { auth } = await createTestUser(pool)
    const r = await app.inject({ method: 'GET', url: '/v1/categories', headers: auth })
    expect(r.statusCode).toBe(200)
    const { categories } = r.json()
    expect(categories).toHaveLength(20)
    expect(categories[0]).toEqual({ id: 'travel', name: '여행', emoji: '✈️' })
    expect(categories[19]).toEqual({ id: 'etc', name: '기타', emoji: '📦' })
  })
})
