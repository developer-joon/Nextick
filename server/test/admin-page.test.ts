import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type pg from 'pg'
import { buildApp } from '../src/app.js'
import { testConfig, testPool } from './helpers.js'

let pool: pg.Pool
beforeAll(() => { pool = testPool() })
afterAll(async () => { await pool.end() })

describe('admin console page', () => {
  it('키가 설정되면 페이지와 스크립트를 보안 헤더와 함께 준다', async () => {
    const app = buildApp({ config: testConfig({ adminApiKey: 'k-0123456789' }), pool })
    const page = await app.inject({ method: 'GET', url: '/admin' })
    expect(page.statusCode).toBe(200)
    expect(page.headers['content-type']).toContain('text/html')
    expect(page.headers['content-security-policy']).toContain("script-src 'self'")
    expect(page.headers['x-frame-options']).toBe('DENY')
    expect(page.headers['cache-control']).toBe('no-store')
    expect(page.body).toContain('<script src="/admin/app.js">')
    const js = await app.inject({ method: 'GET', url: '/admin/app.js' })
    expect(js.statusCode).toBe(200)
    expect(js.headers['content-type']).toContain('javascript')
    expect(js.body).not.toContain('innerHTML')
  })

  it('키가 설정되지 않으면 404', async () => {
    const app = buildApp({ config: testConfig({ adminApiKey: '' }), pool })
    expect((await app.inject({ method: 'GET', url: '/admin' })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: '/admin/app.js' })).statusCode).toBe(404)
  })
})
