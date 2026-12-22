import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type pg from 'pg'
import { buildApp } from '../src/app.js'
import { resolve } from 'node:path'
import { seedOfficial } from '../src/seed.js'
import { templateSummary, UUID } from '../src/routes/catalog.js'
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

const officialDir = resolve(import.meta.dirname, '../content/official')

describe('templateSummary', () => {
  const base = { kind: 'cycle', date_label: null, cycle_unit: null, cycle_interval: null, cycle_count: null, list_per_day: null, item_count: 0 }
  it('cycle 문구 변형', () => {
    const f = (unit: string, interval: number) =>
      templateSummary({ ...base, cycle_unit: unit, cycle_interval: interval, cycle_count: 4 })
    expect(f('day', 1)).toBe('4회 · 매일 반복')
    expect(f('week', 1)).toBe('4회 · 매주 반복')
    expect(f('month', 1)).toBe('4회 · 매월 반복')
    expect(f('day', 3)).toBe('4회 · 3일마다 반복')
    expect(f('week', 2)).toBe('4회 · 2주마다 반복')
    expect(f('month', 6)).toBe('4회 · 6개월마다 반복')
  })
  it('list 문구', () => {
    expect(templateSummary({ ...base, kind: 'list', list_per_day: 3, item_count: 10 })).toBe('4일 · 매일 3개')
    expect(templateSummary({ ...base, kind: 'list', list_per_day: 5, item_count: 5 })).toBe('1일 · 매일 5개')
  })
})

describe('templates', () => {
  async function setup() {
    await seedOfficial(pool, officialDir)
    const app = buildApp({ config: testConfig(), pool })
    const { auth } = await createTestUser(pool)
    return { app, auth }
  }
  const list = async (app: ReturnType<typeof buildApp>, auth: Record<string, string>, qs = '') =>
    app.inject({ method: 'GET', url: `/v1/templates${qs}`, headers: auth })

  it('인증 없으면 401', async () => {
    const app = buildApp({ config: testConfig(), pool })
    expect((await app.inject({ method: 'GET', url: '/v1/templates' })).statusCode).toBe(401)
  })

  it('목록, 카테고리 필터, 요약 문구', async () => {
    const { app, auth } = await setup()
    const all = (await list(app, auth)).json()
    expect(all.templates).toHaveLength(12)
    expect(all.nextCursor).toBeNull()
    const travel = (await list(app, auth, '?category=travel')).json().templates
    expect(travel).toHaveLength(1)
    expect(travel[0].summary).toBe('8단계 · 출국일 기준')
    expect(travel[0]).toMatchObject({ kind: 'date', categoryId: 'travel', isOfficial: true, authorNickname: null, downloads: 0 })
    expect((await list(app, auth, '?category=nope')).json().templates).toEqual([])
    const q = (await list(app, auth, '?q=' + encodeURIComponent('적금'))).json().templates
    expect(q).toHaveLength(1)
    expect(q[0].summary).toBe('120회 · 매월 반복')
  })

  it('잘못된 sort는 400', async () => {
    const { app, auth } = await setup()
    const r = await list(app, auth, '?sort=bogus')
    expect(r.statusCode).toBe(400)
    expect(r.json()).toEqual({ error: 'invalid_query' })
  })

  it('limit 8이면 nextCursor, 다음 페이지에 나머지', async () => {
    const { app, auth } = await setup()
    const p1 = (await list(app, auth, '?limit=8')).json()
    expect(p1.templates).toHaveLength(8)
    expect(p1.nextCursor).toEqual(expect.any(String))
    const p2 = (await list(app, auth, `?limit=8&cursor=${encodeURIComponent(p1.nextCursor)}`)).json()
    expect(p2.templates).toHaveLength(4)
    expect(p2.templates[0].id).not.toBe(p1.templates[0].id)
    expect(p2.nextCursor).toBeNull()
  })

  it('상세: date는 전체 항목, cycle은 항목 없이 cycle 정보', async () => {
    const { app, auth } = await setup()
    const [t, s] = [
      (await list(app, auth, '?category=travel')).json().templates[0],
      (await list(app, auth, '?category=money')).json().templates[0],
    ]
    const d = (await app.inject({ method: 'GET', url: `/v1/templates/${t.id}`, headers: auth })).json()
    expect(d.dateLabel).toBe('출국일')
    expect(d.items).toHaveLength(8)
    expect(d.items[0]).toEqual({ position: 1, title: expect.any(String), offsetDays: expect.any(Number), fields: [], workflow: null })
    expect(d.cycle).toBeNull()
    expect(d.list).toBeNull()
    const c = (await app.inject({ method: 'GET', url: `/v1/templates/${s.id}`, headers: auth })).json()
    expect(c.items).toEqual([])
    expect(c.cycle).toEqual({ unit: 'month', interval: 1, count: 120, weekdays: null, skipHolidays: false, workflow: null })
  })

  it('상세: 공식 템플릿은 slug로도 열린다(id는 UUID)', async () => {
    const { app, auth } = await setup()
    const r = await app.inject({ method: 'GET', url: '/v1/templates/travel-abroad', headers: auth })
    expect(r.statusCode).toBe(200)
    expect(r.json().id).toMatch(UUID)
    expect(r.json().name).toBe('해외여행 준비 체크리스트')
    expect((await app.inject({ method: 'GET', url: '/v1/templates/no-such-slug', headers: auth })).statusCode).toBe(404)
  })

  it('상세: 사용자가 만든 공개 템플릿은 slug로 열리지 않는다', async () => {
    const { app, auth } = await setup()
    const { userId: authorId } = await createTestUser(pool)
    await pool.query(
      `insert into templates (slug, author_id, kind, name, category_id, list_per_day, list_send_mode, published)
       values ('user-made', $1, 'list', '내 단어', 'study', 3, 'each', true)`, [authorId])
    expect((await app.inject({ method: 'GET', url: '/v1/templates/user-made', headers: auth })).statusCode).toBe(404)
  })

  it('list 상세는 앞 5개만', async () => {
    const { app, auth } = await setup()
    const { rows } = await pool.query(
      `insert into templates (kind, name, category_id, list_per_day, list_send_mode) values ('list','단어','study',3,'each') returning id`)
    const id = rows[0].id
    for (let i = 0; i < 8; i++)
      await pool.query(`insert into template_items (template_id, position, title) values ($1,$2,$3)`, [id, i, `w${i}`])
    const d = (await app.inject({ method: 'GET', url: `/v1/templates/${id}`, headers: auth })).json()
    expect(d.items).toHaveLength(5)
    expect(d.list).toEqual({ format: null, columns: null, perDay: 3, sendMode: 'each', itemCount: 8 })
    expect(d.summary).toBe('3일 · 매일 3개')
  })

  it('숨긴 템플릿은 목록 제외·상세 404, 잘못된 id도 404', async () => {
    const { app, auth } = await setup()
    const t = (await list(app, auth, '?category=travel')).json().templates[0]
    await pool.query('update templates set hidden_at = now() where id = $1', [t.id])
    expect((await list(app, auth)).json().templates).toHaveLength(11)
    expect((await app.inject({ method: 'GET', url: `/v1/templates/${t.id}`, headers: auth })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: '/v1/templates/not-a-uuid', headers: auth })).statusCode).toBe(404)
  })
})
