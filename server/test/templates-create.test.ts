import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type pg from 'pg'
import { buildApp } from '../src/app.js'
import { restartRoutine } from '../src/routines/store.js'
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

const dateBody = (o: Record<string, unknown> = {}) => ({
  kind: 'date', name: '이사 준비', categoryId: 'travel', published: true, dateLabel: '이사일',
  items: [{ title: '업체 예약', offsetDays: 30 }, { title: '짐 싸기', body: '박스', offsetDays: 3 }], ...o,
})
const cycleBody = (o: Record<string, unknown> = {}) => ({
  kind: 'cycle', name: '물 주기', categoryId: 'travel', published: true,
  cycle: { unit: 'week', interval: 1, count: 10, title: '화분 물', body: '듬뿍' }, ...o,
})
const listBody = (o: Record<string, unknown> = {}) => ({
  kind: 'list', name: '영단어', categoryId: 'travel', published: true,
  list: { format: 'vocab', perDay: 2, sendMode: 'each', items: [{ fields: ['deadline', '마감 기한', ''] }, { fields: ['launch', '출시', 'we launch'] }] },
  ...o,
})

async function post(a: ReturnType<typeof app>, auth: object, body: unknown) {
  return a.inject({ method: 'POST', url: '/v1/templates', headers: auth as Record<string, string>, payload: body as object })
}
const startBody = (kind: string) => ({
  notifyTime: '09:00', timeZone: 'Asia/Seoul',
  ...(kind === 'date' ? { baseDate: '2099-03-10' } : { startDate: '2099-03-10' }),
})
const startReq = (a: ReturnType<typeof app>, auth: object, id: string, kind: string) =>
  a.inject({ method: 'POST', url: `/v1/templates/${id}/start`, headers: auth as Record<string, string>, payload: startBody(kind) })

describe('POST /v1/templates', () => {
  it('인증이 없으면 401', async () => {
    expect((await app().inject({ method: 'POST', url: '/v1/templates', payload: dateBody() })).statusCode).toBe(401)
  })

  it.each([['date', dateBody], ['cycle', cycleBody], ['list', listBody]] as const)(
    '%s 만들기 201 후 작성자가 시작하면 일정이 생긴다', async (kind, mk) => {
      const a = app()
      const { userId, auth } = await createTestUser(pool)
      const r = await post(a, auth, mk())
      expect(r.statusCode).toBe(201)
      const id = r.json().templateId as string
      const t = (await pool.query('select * from templates where id = $1', [id])).rows[0]
      expect(t).toMatchObject({ author_id: userId, is_official: false, kind, published: true, button_label: '완료' })
      expect(t.emoji).toBe('✈️')
      const s = await startReq(a, auth, id, kind)
      expect(s.statusCode).toBe(201)
      const n = (await pool.query("select count(*)::int n from deliveries where routine_id = $1", [s.json().routineId])).rows[0].n
      expect(n).toBeGreaterThan(0)
      if (kind === 'date') expect(n).toBe(2)
      if (kind === 'cycle') expect(n).toBe(10)
      if (kind === 'list') expect(n).toBe(2)
    })

  it('list: vocab 제목·본문·fields·list_columns 저장, 루틴에 복사', async () => {
    const a = app()
    const { auth } = await createTestUser(pool)
    const id = (await post(a, auth, listBody())).json().templateId as string
    const it0 = (await pool.query('select * from template_items where template_id = $1 order by position', [id])).rows
    expect(it0[0]).toMatchObject({ title: 'deadline · 마감 기한', body: '', position: 1 })
    expect(it0[0].fields).toEqual(['deadline', '마감 기한', ''])
    const t = (await pool.query('select list_format, list_columns, list_per_day, list_send_mode from templates where id = $1', [id])).rows[0]
    expect(t).toEqual({ list_format: 'vocab', list_columns: ['단어', '뜻', '예문'], list_per_day: 2, list_send_mode: 'each' })
    const rid = (await startReq(a, auth, id, 'list')).json().routineId
    const ri = (await pool.query('select fields from routine_items where routine_id = $1 order by position', [rid])).rows
    expect(ri[1].fields).toEqual(['launch', '출시', 'we launch'])
    const r = (await pool.query('select list_format, list_columns from routines where id = $1', [rid])).rows[0]
    expect(r).toEqual({ list_format: 'vocab', list_columns: ['단어', '뜻', '예문'] })
  })

  it('custom 칸 이름 저장', async () => {
    const a = app()
    const { auth } = await createTestUser(pool)
    const id = (await post(a, auth, listBody({ list: { format: 'custom', columns: ['할 일', '메모'], perDay: 1, sendMode: 'bundle', items: [{ fields: ['a', 'b'] }] } }))).json().templateId
    expect((await pool.query('select list_columns from templates where id = $1', [id])).rows[0].list_columns).toEqual(['할 일', '메모'])
  })

  it('emoji를 주면 그 값을, 출처·설명도 저장', async () => {
    const { auth } = await createTestUser(pool)
    const id = (await post(app(), auth, dateBody({ emoji: '📦', description: '설명', sourceNote: '내 경험' }))).json().templateId
    expect((await pool.query('select emoji, description, source_note from templates where id = $1', [id])).rows[0])
      .toEqual({ emoji: '📦', description: '설명', source_note: '내 경험' })
  })

  const bad: [string, () => Record<string, unknown>][] = [
    ['vocab 뜻 빈칸', () => listBody({ list: { format: 'vocab', perDay: 1, sendMode: 'each', items: [{ fields: ['a', '', ''] }] } })],
    ['custom 칸 4개', () => listBody({ list: { format: 'custom', columns: ['a', 'b', 'c', 'd'], perDay: 1, sendMode: 'each', items: [{ fields: ['a'] }] } })],
    ['항목 칸이 칸 이름보다 많음', () => listBody({ list: { format: 'custom', columns: ['a'], perDay: 1, sendMode: 'each', items: [{ fields: ['a', 'b'] }] } })],
    ['이름 41자', () => dateBody({ name: 'a'.repeat(41) })],
    ['이름 빈칸', () => dateBody({ name: '  ' })],
    ['단계 0개', () => dateBody({ items: [] })],
    ['offsetDays 3651', () => dateBody({ items: [{ title: 'x', offsetDays: 3651 }] })],
    ['없는 카테고리', () => dateBody({ categoryId: 'nope' })],
    ['published 누락', () => { const { published: _p, ...b } = dateBody(); return b }],
    ['kind 이상', () => dateBody({ kind: 'x' })],
    ['cycle interval 366', () => cycleBody({ cycle: { unit: 'day', interval: 366, count: 1, title: 't', body: '' } })],
    ['list perDay 101', () => listBody({ list: { format: 'sentence', perDay: 101, sendMode: 'each', items: [{ fields: ['a'] }] } })],
    ['list 항목 0개', () => listBody({ list: { format: 'sentence', perDay: 1, sendMode: 'each', items: [] } })],
  ]
  it.each(bad)('400 invalid_template: %s', async (_n, mk) => {
    const { auth } = await createTestUser(pool)
    const r = await post(app(), auth, mk())
    expect(r.statusCode).toBe(400)
    expect(r.json()).toEqual({ error: 'invalid_template' })
  })
})

describe('비공개 템플릿', () => {
  it('published:false는 다른 사용자에게 목록·검색·상세·시작 모두 막힌다', async () => {
    const a = app()
    const author = await createTestUser(pool)
    const other = await createTestUser(pool)
    const id = (await post(a, author.auth, dateBody({ published: false, name: '비밀루틴' }))).json().templateId as string
    const list = await a.inject({ method: 'GET', url: '/v1/templates', headers: other.auth })
    expect(list.json().templates.map((t: { id: string }) => t.id)).not.toContain(id)
    const q = await a.inject({ method: 'GET', url: '/v1/templates?q=비밀', headers: other.auth })
    expect(q.json().templates).toHaveLength(0)
    expect((await a.inject({ method: 'GET', url: `/v1/templates/${id}`, headers: other.auth })).statusCode).toBe(404)
    expect((await startReq(a, other.auth, id, 'date')).statusCode).toBe(404)
    expect((await a.inject({ method: 'GET', url: `/v1/templates/${id}`, headers: author.auth })).statusCode).toBe(200)
    const own = await a.inject({ method: 'GET', url: '/v1/templates', headers: author.auth })
    expect(own.json().templates.map((t: { id: string }) => t.id)).not.toContain(id)
  })
})

describe('금칙어', () => {
  it('공개면 422, 비공개면 201', async () => {
    const a = app()
    const { auth } = await createTestUser(pool)
    const r = await post(a, auth, dateBody({ name: '씨발 루틴' }))
    expect(r.statusCode).toBe(422)
    expect(r.json()).toEqual({ error: 'banned_word', field: 'name' })
    expect((await post(a, auth, dateBody({ name: '씨발 루틴', published: false }))).statusCode).toBe(201)
  })
  it('단계·목록 항목에서도 잡고 field를 알려 준다', async () => {
    const a = app()
    const { auth } = await createTestUser(pool)
    const r1 = await post(a, auth, dateBody({ items: [{ title: '씨발', offsetDays: 1 }] }))
    expect(r1.json()).toEqual({ error: 'banned_word', field: 'items' })
    const r2 = await post(a, auth, listBody({ list: { format: 'sentence', perDay: 1, sendMode: 'each', items: [{ fields: ['씨발', ''] }] } }))
    expect(r2.json()).toEqual({ error: 'banned_word', field: 'list' })
  })
  it('이모지에 금칙어가 있으면 422, field는 name', async () => {
    const { auth } = await createTestUser(pool)
    const r = await post(app(), auth, dateBody({ emoji: '씨발' }))
    expect(r.statusCode).toBe(422)
    expect(r.json()).toEqual({ error: 'banned_word', field: 'name' })
  })
})

describe('다운로드 수', () => {
  it('작성자가 시작하면 0, 다른 사용자가 시작하면 1', async () => {
    const a = app()
    const author = await createTestUser(pool)
    const other = await createTestUser(pool)
    const id = (await post(a, author.auth, dateBody())).json().templateId as string
    await startReq(a, author.auth, id, 'date')
    const dl = async () => (await pool.query('select downloads from templates where id = $1', [id])).rows[0].downloads
    expect(await dl()).toBe(0)
    expect((await startReq(a, other.auth, id, 'date')).statusCode).toBe(201)
    expect(await dl()).toBe(1)
  })
})

describe('추가 케이스', () => {
  it('문장 150자 항목도 201', async () => {
    const { auth } = await createTestUser(pool)
    const r = await post(app(), auth, listBody({ list: { format: 'sentence', perDay: 1, sendMode: 'each', items: [{ fields: ['가'.repeat(150), ''] }] } }))
    expect(r.statusCode).toBe(201)
  })

  it('작성자가 자기 비공개 템플릿을 시작하면 201', async () => {
    const a = app()
    const { auth } = await createTestUser(pool)
    const id = (await post(a, auth, dateBody({ published: false }))).json().templateId as string
    expect((await startReq(a, auth, id, 'date')).statusCode).toBe(201)
  })

  it('목록 루틴 다시 하기는 list_format·list_columns·fields를 유지한다', async () => {
    const a = app()
    const { userId, auth } = await createTestUser(pool)
    const id = (await post(a, auth, listBody())).json().templateId as string
    const rid = (await startReq(a, auth, id, 'list')).json().routineId as string
    const c = await pool.connect()
    let newId: string
    try {
      await c.query('begin')
      newId = (await restartRoutine(c, userId, rid, { startDate: '2099-06-01', notifyMinutes: 540, timeZone: 'Asia/Seoul' }, new Date('2099-01-01T00:00:00Z')))!
      await c.query('commit')
    } finally {
      c.release()
    }
    const r = (await pool.query('select list_format, list_columns from routines where id = $1', [newId])).rows[0]
    expect(r).toEqual({ list_format: 'vocab', list_columns: ['단어', '뜻', '예문'] })
    const it = (await pool.query('select fields from routine_items where routine_id = $1 order by position', [newId])).rows
    expect(it[0].fields).toEqual(['deadline', '마감 기한', ''])
  })
})
