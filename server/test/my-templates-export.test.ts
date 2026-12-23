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

const KEY = 'test-admin-key-0123456789'
type App = ReturnType<typeof buildApp>
type U = Awaited<ReturnType<typeof createTestUser>>
const setup = async () => ({
  app: buildApp({ config: testConfig({ adminApiKey: KEY }), pool }),
  a: await createTestUser(pool),
  b: await createTestUser(pool),
})
const dateBody = (o: Record<string, unknown> = {}) => ({
  kind: 'date', name: '이사 준비', categoryId: 'travel', published: true, dateLabel: '이사일',
  items: [{ title: '업체 예약', offsetDays: 30 }, { title: '짐 싸기', offsetDays: 3 }], ...o,
})
const create = async (app: App, u: U, o: Record<string, unknown> = {}) =>
  (await app.inject({ method: 'POST', url: '/v1/templates', headers: u.auth, payload: dateBody(o) })).json().templateId as string
const start = async (app: App, u: U, tid: string) =>
  (await app.inject({ method: 'POST', url: `/v1/templates/${tid}/start`, headers: u.auth,
    payload: { notifyTime: '09:00', timeZone: 'Asia/Seoul', baseDate: '2099-03-10' } })).json().routineId as string
const patch = (app: App, u: U, id: string, payload: unknown) =>
  app.inject({ method: 'PATCH', url: `/v1/templates/${id}`, headers: u.auth, payload: payload as object })
const put = (app: App, u: U, id: string, payload: unknown) =>
  app.inject({ method: 'PUT', url: `/v1/templates/${id}`, headers: u.auth, payload: payload as object })
const del = (app: App, u: U, id: string) => app.inject({ method: 'DELETE', url: `/v1/templates/${id}`, headers: u.auth })
const hide = (id: string) => pool.query('update templates set hidden_at = now() where id = $1', [id])
const hubNames = async (app: App, u: U) =>
  (await app.inject({ method: 'GET', url: '/v1/templates', headers: u.auth })).json().templates.map((t: { name: string }) => t.name)
const announcements = async () =>
  (await pool.query("select count(*)::int n from push_messages where kind = 'new_routine'")).rows[0].n as number

describe('GET /v1/me/templates', () => {
  it('공개, 비공개, 숨김이 다 나오고 숨긴 것에는 actionId, 댓글 수는 숨긴 댓글을 뺀다', async () => {
    const { app, a, b } = await setup()
    const pub = await create(app, a, { name: '공개' })
    await create(app, a, { name: '비공개', published: false })
    const hidden = await create(app, a, { name: '숨김' })
    await create(app, b, { name: '남의 것' })
    await pool.query('update templates set hidden_at = now() where id = $1', [hidden])
    const { rows } = await pool.query(
      `insert into moderation_actions (target_type, target_id, user_id, action, reason) values ('template', $1, $2, 'hide', '사유') returning id`,
      [hidden, a.userId])
    await pool.query(`insert into comments (template_id, user_id, body) values ($1, $2, '하나'), ($1, $2, '둘')`, [pub, b.userId])
    await pool.query(`update comments set hidden_at = now() where body = '둘'`)
    // 내가 차단한 사용자와 신고한 댓글은 상세(⑪)처럼 세지 않는다.
    const c = await createTestUser(pool)
    await pool.query(`insert into comments (template_id, user_id, body) values ($1, $2, '셋')`, [pub, c.userId])
    await pool.query('insert into blocks (user_id, blocked_id) values ($1, $2)', [a.userId, c.userId])
    const reported = (await pool.query(`insert into comments (template_id, user_id, body) values ($1, $2, '넷') returning id`, [pub, b.userId])).rows[0].id
    await pool.query(`insert into viewer_hides (user_id, target_type, target_id) values ($1, 'comment', $2)`, [a.userId, reported])

    const r = await app.inject({ method: 'GET', url: '/v1/me/templates', headers: a.auth })
    expect(r.statusCode).toBe(200)
    const list = r.json().templates as Record<string, unknown>[]
    expect(list.map((t) => [t.name, t.published, t.hidden])).toEqual(
      expect.arrayContaining([['공개', true, false], ['비공개', false, false], ['숨김', true, true]]))
    expect(list).toHaveLength(3)
    const byName = Object.fromEntries(list.map((t) => [t.name, t]))
    expect(byName['숨김']!.actionId).toBe(rows[0].id)
    expect(byName['공개']).not.toHaveProperty('actionId')
    expect(byName['공개']).toMatchObject({ comments: 1, kind: 'date', summary: '2단계 · 이사일 기준', downloads: 0, likes: 0 })
    expect(list.map((t) => t.name)).toEqual(['숨김', '비공개', '공개'])
  })
})

describe('PATCH /v1/templates/:id', () => {
  it('비공개를 공개로 바꾸면 허브에 보이고 알림이 1회 들어간다. 다시 껐다 켜도 늘지 않는다', async () => {
    const { app, a, b } = await setup()
    await pool.query('insert into follows (user_id, target_id) values ($1, $2)', [b.userId, a.userId])
    const id = await create(app, a, { published: false })
    expect(await hubNames(app, b)).toEqual([])
    expect(await announcements()).toBe(0)
    const r = await patch(app, a, id, { published: true })
    expect(r.statusCode).toBe(200)
    expect(r.json()).toEqual({ published: true })
    expect(await hubNames(app, b)).toEqual(['이사 준비'])
    expect(await announcements()).toBe(1)
    expect((await patch(app, a, id, { published: false })).statusCode).toBe(200)
    expect(await hubNames(app, b)).toEqual([])
    await patch(app, a, id, { published: true })
    expect(await announcements()).toBe(1)
  })

  it('금칙어가 있으면 422, 공개되지 않는다', async () => {
    const { app, a } = await setup()
    const id = await create(app, a, { published: false, name: '씨발 루틴' })
    const r = await patch(app, a, id, { published: true })
    expect(r.statusCode).toBe(422)
    expect(r.json()).toMatchObject({ error: 'banned_word', field: 'name' })
    expect((await pool.query('select published from templates where id = $1', [id])).rows[0].published).toBe(false)
  })

  it('남의 것, 없는 것, 형식이 틀린 id는 404, body가 틀리면 400', async () => {
    const { app, a, b } = await setup()
    const id = await create(app, b)
    expect((await patch(app, a, id, { published: false })).statusCode).toBe(404)
    expect((await patch(app, a, '00000000-0000-4000-8000-000000000000', { published: false })).statusCode).toBe(404)
    expect((await patch(app, a, 'nope', { published: false })).statusCode).toBe(404)
    const mine = await create(app, a)
    expect((await patch(app, a, mine, { published: 'yes' })).statusCode).toBe(400)
  })

  it('숨긴 템플릿은 409', async () => {
    const { app, a } = await setup()
    const id = await create(app, a)
    await hide(id)
    const r = await patch(app, a, id, { published: false })
    expect(r.statusCode).toBe(409)
    expect(r.json()).toEqual({ error: 'hidden' })
  })

  it('정지된 사용자의 공개 전환은 403이고, 비공개 전환은 된다', async () => {
    const { app, a } = await setup()
    const id = await create(app, a, { published: false })
    await pool.query('update users set suspended_at = now() where id = $1', [a.userId])
    const r = await patch(app, a, id, { published: true })
    expect(r.statusCode).toBe(403)
    expect(r.json()).toEqual({ error: 'suspended' })
    expect((await pool.query('select published from templates where id = $1', [id])).rows[0].published).toBe(false)
    const pub = await (async () => {
      await pool.query('update users set suspended_at = null where id = $1', [a.userId])
      const t = await create(app, a)
      await pool.query('update users set suspended_at = now() where id = $1', [a.userId])
      return t
    })()
    expect((await patch(app, a, pub, { published: false })).statusCode).toBe(200)
  })
})

describe('PUT /v1/templates/:id', () => {
  it('전체 수정 뒤 상세가 바뀌고 기존 사본은 그대로, 다운로드·좋아요·댓글은 유지된다', async () => {
    const { app, a, b } = await setup()
    const id = await create(app, a)
    const rid = await start(app, b, id)
    await app.inject({ method: 'PUT', url: `/v1/templates/${id}/like`, headers: b.auth })
    await pool.query(`insert into comments (template_id, user_id, body) values ($1, $2, '댓글')`, [id, b.userId])
    const before = (await pool.query('select created_at, downloads, likes, author_id from templates where id = $1', [id])).rows[0]

    const r = await put(app, a, id, dateBody({ name: '새 이름', dateLabel: '입주일', items: [{ title: '새 단계', offsetDays: 1 }] }))
    expect(r.statusCode).toBe(200)
    expect(r.json()).toEqual({ templateId: id })
    const d = (await app.inject({ method: 'GET', url: `/v1/templates/${id}`, headers: b.auth })).json()
    expect(d).toMatchObject({ name: '새 이름', dateLabel: '입주일' })
    expect(d.items.map((i: { title: string }) => i.title)).toEqual(['새 단계'])
    const after = (await pool.query('select created_at, downloads, likes, author_id from templates where id = $1', [id])).rows[0]
    expect(after).toEqual(before)
    expect(after.downloads).toBe(1)
    expect(after.likes).toBe(1)
    expect((await pool.query('select count(*)::int n from comments where template_id = $1', [id])).rows[0].n).toBe(1)
    const items = (await pool.query('select title from routine_items where routine_id = $1 order by position', [rid])).rows
    expect(items.map((i) => i.title)).toEqual(['업체 예약', '짐 싸기'])
  })

  it('종류를 바꿔도 이전 종류의 열이 남지 않는다', async () => {
    const { app, a } = await setup()
    const id = await create(app, a)
    const r = await put(app, a, id, { kind: 'cycle', name: '물 주기', categoryId: 'travel', published: true,
      cycle: { unit: 'week', interval: 1, count: 3, title: '물', body: '' } })
    expect(r.statusCode).toBe(200)
    const t = (await pool.query('select kind, date_label, cycle_count from templates where id = $1', [id])).rows[0]
    expect(t).toEqual({ kind: 'cycle', date_label: null, cycle_count: 3 })
    expect((await pool.query('select count(*)::int n from template_items where template_id = $1', [id])).rows[0].n).toBe(0)
  })

  it('잘못된 body 400, 금칙어 422, 숨김 409, 남의 것 404, 정지 중 공개 저장 403 (비공개 수정은 된다)', async () => {
    const { app, a, b } = await setup()
    const id = await create(app, a)
    expect((await put(app, a, id, { kind: 'date' })).statusCode).toBe(400)
    expect((await put(app, a, id, dateBody({ categoryId: 'nope' }))).statusCode).toBe(400)
    const banned = await put(app, a, id, dateBody({ name: '씨발' }))
    expect(banned.statusCode).toBe(422)
    expect((await pool.query('select name from templates where id = $1', [id])).rows[0].name).toBe('이사 준비')
    expect((await put(app, b, id, dateBody())).statusCode).toBe(404)
    await pool.query('update users set suspended_at = now() where id = $1', [a.userId])
    expect((await put(app, a, id, dateBody())).statusCode).toBe(403)
    expect((await put(app, a, id, dateBody({ published: false, name: '비공개로' }))).statusCode).toBe(200)
    await hide(id)
    const h = await put(app, a, id, dateBody({ published: false }))
    expect(h.statusCode).toBe(409)
    expect(h.json()).toEqual({ error: 'hidden' })
  })

  it('비공개를 공개로 저장하면 알림이 1회 들어간다', async () => {
    const { app, a, b } = await setup()
    await pool.query('insert into follows (user_id, target_id) values ($1, $2)', [b.userId, a.userId])
    const id = await create(app, a, { published: false })
    await put(app, a, id, dateBody({ published: true }))
    await put(app, a, id, dateBody({ published: true }))
    expect(await announcements()).toBe(1)
  })
})

describe('GET /v1/templates/:id (수정 화면용)', () => {
  it('작성자에게만 항목 전체와 본문·버튼, 주기 제목·본문, 공개 여부를 준다', async () => {
    const { app, a, b } = await setup()
    const items = Array.from({ length: 7 }, (_, i) => [`w${i}`, `뜻${i}`, ''])
    const list = (await app.inject({ method: 'POST', url: '/v1/templates', headers: a.auth, payload: {
      kind: 'list', name: '단어', categoryId: 'travel', published: true,
      list: { format: 'vocab', perDay: 2, sendMode: 'each', items: items.map((fields) => ({ fields })) } } })).json().templateId
    const get = (u: U, id: string) => app.inject({ method: 'GET', url: `/v1/templates/${id}?edit=1`, headers: u.auth }).then((r) => r.json())
    const plain = (u: U, id: string) => app.inject({ method: 'GET', url: `/v1/templates/${id}`, headers: u.auth }).then((r) => r.json())
    expect((await get(a, list)).items).toHaveLength(7)
    expect((await get(b, list)).items).toHaveLength(5)
    expect((await get(b, list)).published).toBeUndefined()
    // edit=1 없이는 작성자에게도 일반 상세(앞 5개, 공개 여부 없음)다.
    expect((await plain(a, list)).items).toHaveLength(5)
    expect((await plain(a, list)).published).toBeUndefined()

    const date = await create(app, a, { published: false,
      items: [{ title: '업체 예약', body: '견적 비교', buttonLabel: '예약했어요', offsetDays: 30 }] })
    const d = await get(a, date)
    expect(d.published).toBe(false)
    expect(d.items[0]).toMatchObject({ title: '업체 예약', body: '견적 비교', buttonLabel: '예약했어요', offsetDays: 30 })

    expect((await plain(a, date)).items[0].body).toBeUndefined()

    const cycle = await create(app, a, { kind: 'cycle', cycle: { unit: 'week', interval: 1, count: 3, title: '물', body: '{{회차}}회' } })
    expect((await get(a, cycle)).cycle).toMatchObject({ title: '물', body: '{{회차}}회' })
    expect((await plain(a, cycle)).cycle.title).toBeUndefined()
    expect((await get(b, cycle)).cycle.title).toBeUndefined()
  })
})

describe('DELETE /v1/templates/:id', () => {
  it('삭제 뒤 사본은 active에 template_id만 null, 항목·댓글·좋아요는 사라지고 다른 템플릿의 출처는 null', async () => {
    const { app, a, b } = await setup()
    const id = await create(app, a)
    const rid = await start(app, b, id)
    await app.inject({ method: 'PUT', url: `/v1/templates/${id}/like`, headers: b.auth })
    await pool.query(`insert into comments (template_id, user_id, body) values ($1, $2, '댓글')`, [id, b.userId])
    const derived = await create(app, b, { name: '파생' })
    await pool.query('update templates set origin_template_id = $2 where id = $1', [derived, id])

    expect((await del(app, a, id)).statusCode).toBe(204)
    const r = (await pool.query('select status, template_id from routines where id = $1', [rid])).rows[0]
    expect(r).toEqual({ status: 'active', template_id: null })
    expect((await pool.query('select count(*)::int n from deliveries where routine_id = $1 and status = \'pending\'', [rid])).rows[0].n).toBe(2)
    for (const t of ['template_items', 'comments', 'template_likes']) {
      expect((await pool.query(`select count(*)::int n from ${t} where template_id = $1`, [id])).rows[0].n).toBe(0)
    }
    expect((await pool.query('select origin_template_id from templates where id = $1', [derived])).rows[0].origin_template_id).toBeNull()
    expect((await pool.query('select count(*)::int n from templates where id = $1', [id])).rows[0].n).toBe(0)
  })

  it('남의 것 404, 숨김 409, 정지돼도 삭제는 된다', async () => {
    const { app, a, b } = await setup()
    const id = await create(app, a)
    expect((await del(app, b, id)).statusCode).toBe(404)
    await pool.query('update users set suspended_at = now() where id = $1', [a.userId])
    const other = await create(app, b)
    await hide(other)
    expect((await del(app, b, other)).statusCode).toBe(409)
    expect((await del(app, a, id)).statusCode).toBe(204)
    expect((await del(app, a, id)).statusCode).toBe(404)
  })
})

describe('GET /v1/me/export', () => {
  it('내 데이터가 들어 있고 토큰·기기·공급자 ID는 없다', async () => {
    const { app, a, b } = await setup()
    await pool.query("update users set bio = '소개' where id = $1", [a.userId])
    await pool.query(
      `insert into devices (user_id, apns_token, environment) values ($1, 'SECRET_APNS_TOKEN_VALUE', 'sandbox')`, [a.userId])
    await pool.query(
      `insert into identities (user_id, provider, subject, apple_refresh_token) values ($1, 'apple', 'SECRET_PROVIDER_ID', 'SECRET_APPLE_TOKEN')`,
      [a.userId])
    const mine = await create(app, a, { name: '내 루틴' })
    const tid = await create(app, b, { name: '남의 루틴' })
    const rid = await start(app, a, tid)
    const del1 = (await pool.query(`select id from deliveries where routine_id = $1 order by send_at limit 1`, [rid])).rows[0].id
    await pool.query(`update deliveries set status = 'sent', sent_at = now() where id = $1`, [del1])
    await pool.query(`insert into completions (delivery_id, user_id, source, completed_at) values ($1, $2, 'app', now())`, [del1, a.userId])
    await pool.query(`insert into comments (template_id, user_id, body) values ($1, $2, '내 댓글')`, [tid, a.userId])
    await pool.query('insert into follows (user_id, target_id) values ($1, $2)', [a.userId, b.userId])
    const c = await createTestUser(pool)
    await pool.query('insert into blocks (user_id, blocked_id) values ($1, $2)', [a.userId, c.userId])
    await app.inject({ method: 'PUT', url: `/v1/templates/${tid}/like`, headers: a.auth })

    const r = await app.inject({ method: 'GET', url: '/v1/me/export', headers: a.auth })
    expect(r.statusCode).toBe(200)
    expect(r.headers['content-disposition']).toBe('attachment; filename="nextick-export.json"')
    const j = r.json()
    expect(Object.keys(j)).toEqual(['exportedAt', 'profile', 'settings', 'routines', 'templates', 'comments', 'following', 'blocks', 'likes', 'connections', 'sentReminders', 'receivedReminders'])
    expect(j.profile).toMatchObject({ bio: '소개' })
    expect(j.settings).toMatchObject({ notifyRoutine: true })
    expect(j.routines).toHaveLength(1)
    expect(j.routines[0]).toMatchObject({ id: rid, name: '남의 루틴', status: 'active', templateId: tid })
    expect(j.routines[0].items).toHaveLength(2)
    expect(j.routines[0].deliveries).toHaveLength(2)
    expect(j.routines[0].deliveries.map((d: { status: string }) => d.status).sort()).toEqual(['pending', 'sent'])
    expect(j.routines[0].completions).toHaveLength(1)
    expect(j.templates.map((t: { id: string }) => t.id)).toEqual([mine])
    expect(j.templates[0].items).toHaveLength(2)
    expect(j.comments).toMatchObject([{ templateId: tid, body: '내 댓글' }])
    expect(j.following).toEqual([(await pool.query('select nickname from users where id = $1', [b.userId])).rows[0].nickname])
    expect(j.blocks).toEqual([(await pool.query('select nickname from users where id = $1', [c.userId])).rows[0].nickname])
    expect(j.likes).toEqual([tid])
    for (const s of ['apns_token', 'refresh', 'provider_user_id', 'SECRET_APNS_TOKEN_VALUE', 'SECRET_PROVIDER_ID', 'SECRET_APPLE_TOKEN']) {
      expect(r.body).not.toContain(s)
    }
  })

  it('인증이 없으면 401', async () => {
    const { app } = await setup()
    expect((await app.inject({ method: 'GET', url: '/v1/me/export' })).statusCode).toBe(401)
  })
})
