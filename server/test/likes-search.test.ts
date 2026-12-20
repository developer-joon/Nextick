import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type pg from 'pg'
import { resolve } from 'node:path'
import { buildApp } from '../src/app.js'
import { seedOfficial } from '../src/seed.js'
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
  await seedOfficial(pool, resolve(import.meta.dirname, '../content/official'))
})

const get = (app: ReturnType<typeof buildApp>, auth: Record<string, string>, url: string) =>
  app.inject({ method: 'GET', url, headers: auth })
const names = async (app: ReturnType<typeof buildApp>, auth: Record<string, string>, qs: string) =>
  ((await get(app, auth, `/v1/templates?${qs}`)).json().templates as { name: string }[]).map((t) => t.name)
const q = (s: string) => `q=${encodeURIComponent(s)}`

describe('likes', () => {
  async function setup() {
    const app = buildApp({ config: testConfig(), pool })
    const a = await createTestUser(pool)
    const b = await createTestUser(pool)
    const id = (await pool.query<{ id: string }>(`select id from templates where slug = 'travel-abroad'`)).rows[0]!.id
    return { app, a, b, id }
  }
  const like = (app: ReturnType<typeof buildApp>, auth: Record<string, string>, id: string, method: 'PUT' | 'DELETE') =>
    app.inject({ method, url: `/v1/templates/${id}/like`, headers: auth })

  it('PUT/DELETE는 멱등', async () => {
    const { app, a, id } = await setup()
    for (let i = 0; i < 2; i++) {
      const r = await like(app, a.auth, id, 'PUT')
      expect(r.statusCode).toBe(200)
      expect(r.json()).toEqual({ liked: true, likes: 1 })
    }
    for (let i = 0; i < 2; i++) {
      const r = await like(app, a.auth, id, 'DELETE')
      expect(r.statusCode).toBe(200)
      expect(r.json()).toEqual({ liked: false, likes: 0 })
    }
  })

  it('두 사용자 합산, 목록과 상세에 반영', async () => {
    const { app, a, b, id } = await setup()
    await like(app, a.auth, id, 'PUT')
    expect((await like(app, b.auth, id, 'PUT')).json().likes).toBe(2)
    const t = (await get(app, a.auth, '/v1/templates?category=travel')).json().templates[0]
    expect(t.likes).toBe(2)
    const d = (await get(app, a.auth, `/v1/templates/${id}`)).json()
    expect(d).toMatchObject({ likes: 2, liked: true })
    await like(app, a.auth, id, 'DELETE')
    expect((await get(app, a.auth, `/v1/templates/${id}`)).json()).toMatchObject({ likes: 1, liked: false })
  })

  it('보이지 않는 템플릿은 404, 인증 없으면 401', async () => {
    const { app, a, b, id } = await setup()
    const priv = (await pool.query<{ id: string }>(
      `insert into templates (kind, name, category_id, author_id, published, date_label)
       values ('date','비공개','etc',$1,false,'날') returning id`, [a.userId])).rows[0]!.id
    expect((await like(app, b.auth, priv, 'PUT')).statusCode).toBe(404)
    expect((await like(app, b.auth, priv, 'DELETE')).statusCode).toBe(404)
    expect((await like(app, a.auth, priv, 'PUT')).statusCode).toBe(200)
    await pool.query('update templates set hidden_at = now() where id = $1', [id])
    expect((await like(app, b.auth, id, 'PUT')).statusCode).toBe(404)
    expect((await like(app, b.auth, 'nope', 'PUT')).statusCode).toBe(404)
    expect((await app.inject({ method: 'PUT', url: `/v1/templates/${id}/like` })).statusCode).toBe(401)
  })
})

describe('search', () => {
  async function setup() {
    return { app: buildApp({ config: testConfig(), pool }), auth: (await createTestUser(pool)).auth }
  }

  it('공백 낱말 AND, 항목 제목, 카테고리 이름', async () => {
    const { app, auth } = await setup()
    expect(await names(app, auth, q('해외 여행'))).toEqual(['해외여행 준비 체크리스트'])
    expect(await names(app, auth, q('여권'))).toEqual(['해외여행 준비 체크리스트'])
    expect(await names(app, auth, q('돈'))).toEqual(['10년 내집마련 적금'])
    expect(await names(app, auth, q('적금 여행'))).toEqual([])
  })

  it('와일드카드는 이스케이프', async () => {
    const { app, auth } = await setup()
    expect(await names(app, auth, q('%'))).toEqual([])
  })

  it('이름이 맞는 것이 다운로드 많은 설명만 맞는 것보다 먼저', async () => {
    const { app, auth } = await setup()
    await pool.query(
      `insert into templates (kind, name, description, category_id, downloads, date_label)
       values ('date','다른 것','쿠키 레시피','etc',999,'날'), ('date','쿠키 굽기','x','etc',1,'날')`)
    expect(await names(app, auth, q('쿠키'))).toEqual(['쿠키 굽기', '다른 것'])
  })
})

describe('invalid query', () => {
  it('cursor 범위 밖과 반복 파라미터는 400', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const { auth } = await createTestUser(pool)
    for (const qs of ['cursor=MWUzMA', 'sort=popular&sort=latest', 'q=a&q=b', 'limit=1&limit=2', 'cursor=Zm9v']) {
      const r = await get(app, auth, `/v1/templates?${qs}`)
      expect(r.statusCode, qs).toBe(400)
      expect(r.json()).toEqual({ error: 'invalid_query' })
    }
  })

  it('q가 50자를 넘으면 400', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const { auth } = await createTestUser(pool)
    const r = await get(app, auth, `/v1/templates?${q('가'.repeat(51))}`)
    expect(r.statusCode).toBe(400)
    expect(r.json()).toEqual({ error: 'invalid_query' })
    expect((await get(app, auth, `/v1/templates?${q(` ${'가'.repeat(50)} `)}`)).statusCode).toBe(200)
  })
})
