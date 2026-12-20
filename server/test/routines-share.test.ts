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

const app = () => buildApp({ config: testConfig(), pool })
type U = Awaited<ReturnType<typeof createTestUser>>
const startOn = (a: ReturnType<typeof app>, u: U, templateId: string, kind = 'date') =>
  a.inject({
    method: 'POST', url: `/v1/templates/${templateId}/start`, headers: u.auth,
    payload: { notifyTime: '09:00', timeZone: 'Asia/Seoul', ...(kind === 'date' ? { baseDate: '2099-03-10' } : { startDate: '2099-03-10' }) },
  })
const share = (a: ReturnType<typeof app>, u: U, routineId: string, body: object = {}) =>
  a.inject({ method: 'POST', url: `/v1/routines/${routineId}/share`, headers: u.auth,
    payload: { name: '내 여행 루틴', categoryId: 'travel', ...body } })
const detail = async (a: ReturnType<typeof app>, u: U, id: string) =>
  (await a.inject({ method: 'GET', url: `/v1/templates/${id}`, headers: u.auth })).json()
const officialId = async () =>
  (await pool.query("select id from templates where slug = 'travel-abroad'")).rows[0].id as string

describe('POST /v1/routines/:id/share', () => {
  it('공식 템플릿 루틴을 공유: 구조만 복사, 날짜·알림 없음, 원작자 Nextick 공식', async () => {
    const a = app()
    const u = await createTestUser(pool)
    const rid = (await startOn(a, u, await officialId())).json().routineId as string
    const del = (await pool.query('select id from deliveries where routine_id = $1 limit 1', [rid])).rows[0]
    await pool.query("insert into completions (delivery_id, user_id, source, completed_at) values ($1,$2,'app',now())", [del.id, u.userId])

    const r = await share(a, u, rid, { description: '설명' })
    expect(r.statusCode).toBe(201)
    const tid = r.json().templateId as string
    const t = (await pool.query('select * from templates where id = $1', [tid])).rows[0]
    expect(t).toMatchObject({ author_id: u.userId, is_official: false, published: true, kind: 'date', origin_template_id: await officialId() })
    const orig = (await pool.query('select * from template_items where template_id = $1 order by position', [await officialId()])).rows
    const copy = (await pool.query('select * from template_items where template_id = $1 order by position', [tid])).rows
    expect(copy).toHaveLength(8)
    expect(copy.map((i) => i.offset_days)).toEqual(orig.map((i) => i.offset_days))
    expect(copy.map((i) => i.title)).toEqual(orig.map((i) => i.title))
    const cols = (await pool.query(
      "select table_name, column_name from information_schema.columns where table_name in ('templates','template_items')")).rows
    const names = cols.map((c) => c.column_name as string)
    for (const bad of ['base_date', 'start_date', 'notify_minutes', 'time_zone']) expect(names).not.toContain(bad)
    expect((await detail(a, u, tid)).originAuthorNickname).toBe('Nextick 공식')
  })

  it('B가 A의 공개 템플릿을 받아 공유: 출처 유지, 원작자는 A', async () => {
    const a = app()
    const A = await createTestUser(pool)
    const B = await createTestUser(pool)
    const body = { kind: 'cycle', name: '물 주기', categoryId: 'travel', published: true, sourceNote: 'NGSL, CC BY-SA 4.0',
      cycle: { unit: 'week', interval: 1, count: 10, title: '화분 물', body: '듬뿍' } }
    const aid = (await a.inject({ method: 'POST', url: '/v1/templates', headers: A.auth, payload: body })).json().templateId
    const rid = (await startOn(a, B, aid, 'cycle')).json().routineId
    const r = await share(a, B, rid)
    expect(r.statusCode).toBe(201)
    const d = await detail(a, B, r.json().templateId)
    expect(d.sourceNote).toBe('NGSL, CC BY-SA 4.0')
    const nick = (await pool.query('select nickname from users where id = $1', [A.userId])).rows[0].nickname
    expect(d.originAuthorNickname).toBe(nick)
    expect(d.cycle).toMatchObject({ unit: 'week', interval: 1, count: 10 })
    const own = await share(a, B, rid, { sourceNote: '내 출처' })
    expect((await detail(a, B, own.json().templateId)).sourceNote).toBe('NGSL, CC BY-SA 4.0 · 내 출처')
    const blank = await share(a, B, rid, { sourceNote: '   ' })
    expect((await detail(a, B, blank.json().templateId)).sourceNote).toBe('NGSL, CC BY-SA 4.0')

    await pool.query('delete from users where id = $1', [A.userId])
    expect((await detail(a, B, r.json().templateId)).originAuthorNickname).toBe('탈퇴한 사용자')
  })

  it('템플릿 상한보다 긴 단계 제목(150자)도 잘라서 공유된다', async () => {
    const a = app()
    const A = await createTestUser(pool)
    const rid = (await startOn(a, A, await officialId())).json().routineId
    await pool.query("update routine_items set title = repeat('가', 150) where routine_id = $1 and position = 1", [rid])
    const r = await share(a, A, rid)
    expect(r.statusCode).toBe(201)
    const t = (await pool.query('select title from template_items where template_id = $1 and position = 1', [r.json().templateId])).rows[0]
    expect(t.title).toBe('가'.repeat(100))
  })

  it('목록형 공유: 형식·칸·항목 fields 복사, 상세에 list.format/columns, items.fields', async () => {
    const a = app()
    const A = await createTestUser(pool)
    const body = { kind: 'list', name: '영단어', categoryId: 'travel', published: false,
      list: { format: 'vocab', perDay: 2, sendMode: 'each', items: [{ fields: ['a', '에이', ''] }, { fields: ['b', '비', 'bee'] }] } }
    const aid = (await a.inject({ method: 'POST', url: '/v1/templates', headers: A.auth, payload: body })).json().templateId
    const rid = (await startOn(a, A, aid, 'list')).json().routineId
    const r = await share(a, A, rid)
    expect(r.statusCode).toBe(201)
    const d = await detail(a, A, r.json().templateId)
    expect(d.list).toMatchObject({ format: 'vocab', columns: ['단어', '뜻', '예문'], perDay: 2, sendMode: 'each', itemCount: 2 })
    expect(d.items[1].fields).toEqual(['b', '비', 'bee'])
    expect(d.originAuthorNickname).toBeNull()
    expect(d.likes).toBe(0)
    expect(d.liked).toBe(false)
  })

  it('자기 비공개 템플릿으로 시작한 루틴을 공유하면 originAuthorNickname null', async () => {
    const a = app()
    const A = await createTestUser(pool)
    const body = { kind: 'cycle', name: '물 주기', categoryId: 'travel', published: false,
      cycle: { unit: 'day', interval: 1, count: 3, title: '물' } }
    const aid = (await a.inject({ method: 'POST', url: '/v1/templates', headers: A.auth, payload: body })).json().templateId
    const rid = (await startOn(a, A, aid, 'cycle')).json().routineId
    const r = await share(a, A, rid)
    expect((await detail(a, A, r.json().templateId)).originAuthorNickname).toBeNull()
  })

  it('남의 루틴, 삭제한 루틴, 없는 id는 404', async () => {
    const a = app()
    const A = await createTestUser(pool)
    const B = await createTestUser(pool)
    const rid = (await startOn(a, A, await officialId())).json().routineId
    expect((await share(a, B, rid)).statusCode).toBe(404)
    expect((await share(a, A, '00000000-0000-0000-0000-000000000000')).statusCode).toBe(404)
    expect((await share(a, A, 'nope')).statusCode).toBe(404)
    await pool.query("update routines set status = 'deleted' where id = $1", [rid])
    expect((await share(a, A, rid)).statusCode).toBe(404)
  })

  it('원본 템플릿이 숨김이면 409 hidden, 풀리면 다시 된다', async () => {
    const a = app()
    const A = await createTestUser(pool)
    const tid = await officialId()
    const rid = (await startOn(a, A, tid)).json().routineId
    await pool.query('update templates set hidden_at = now() where id = $1', [tid])
    const r = await share(a, A, rid)
    expect(r.statusCode).toBe(409)
    expect(r.json()).toEqual({ error: 'hidden' })
    expect((await pool.query('select count(*)::int n from templates where author_id = $1', [A.userId])).rows[0].n).toBe(0)
    await pool.query('update templates set hidden_at = null where id = $1', [tid])
    expect((await share(a, A, rid)).statusCode).toBe(201)
  })

  it('kind test 루틴은 404', async () => {
    const A = await createTestUser(pool)
    const { rows } = await pool.query("insert into routines (user_id, name) values ($1, 'x') returning id", [A.userId])
    expect((await share(app(), A, rows[0].id)).statusCode).toBe(404)
  })

  it('금칙어는 422, 모양이 틀리면 400, 인증 없으면 401', async () => {
    const a = app()
    const A = await createTestUser(pool)
    const rid = (await startOn(a, A, await officialId())).json().routineId
    const bad = await share(a, A, rid, { name: '씨발 루틴' })
    expect(bad.statusCode).toBe(422)
    expect(bad.json()).toMatchObject({ error: 'banned_word', field: 'name' })
    expect((await share(a, A, rid, { name: '' })).statusCode).toBe(400)
    expect((await share(a, A, rid, { categoryId: 'nope' })).statusCode).toBe(400)
    expect((await a.inject({ method: 'POST', url: `/v1/routines/${rid}/share`, payload: {} })).statusCode).toBe(401)
  })
})
