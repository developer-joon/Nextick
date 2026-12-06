import { describe, it, expect } from 'vitest'
import { buildApp } from '../src/app.js'
import { createPool } from '../src/db.js'
import { loadConfig } from '../src/config.js'
import { testConfig, testPool } from './helpers.js'

describe('health', () => {
  it('healthz는 DB와 무관하게 200', async () => {
    const app = buildApp({ config: testConfig(), pool: createPool('postgres://x:x@localhost:1/none') })
    expect((await app.inject('/healthz')).statusCode).toBe(200)
  })
  it('readyz는 DB에 연결되면 200', async () => {
    const pool = testPool()
    const app = buildApp({ config: testConfig(), pool })
    expect((await app.inject('/readyz')).statusCode).toBe(200)
    await pool.end()
  })
  it('readyz는 DB에 연결할 수 없으면 503', async () => {
    const app = buildApp({ config: testConfig(), pool: createPool('postgres://x:x@localhost:1/none') })
    expect((await app.inject('/readyz')).statusCode).toBe(503)
  })
  it('loadConfig는 빠진 필수 값을 알려준다', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/)
  })
})
