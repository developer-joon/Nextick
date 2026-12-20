import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type pg from 'pg'
import { buildApp } from '../src/app.js'
import { purgeResolved } from '../src/community/moderation.js'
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
const ADMIN = { 'x-admin-key': KEY }
type App = ReturnType<typeof buildApp>
type U = Awaited<ReturnType<typeof createTestUser>>
const setup = async () => ({
  app: buildApp({ config: testConfig({ adminApiKey: KEY }), pool }),
  a: await createTestUser(pool),
  b: await createTestUser(pool),
  c: await createTestUser(pool),
})
const dateBody = (o: Record<string, unknown> = {}) => ({
  kind: 'date', name: '이사 준비', categoryId: 'travel', published: true, dateLabel: '이사일',
  items: [{ title: '업체 예약', offsetDays: 30 }, { title: '짐 싸기', offsetDays: 3 }, { title: '이사', offsetDays: 0 }], ...o,
})
const publish = async (app: App, u: U, o: Record<string, unknown> = {}) =>
  (await app.inject({ method: 'POST', url: '/v1/templates', headers: u.auth, payload: dateBody(o) })).json().templateId as string
const start = async (app: App, u: U, tid: string) =>
  (await app.inject({ method: 'POST', url: `/v1/templates/${tid}/start`, headers: u.auth,
    payload: { notifyTime: '09:00', timeZone: 'Asia/Seoul', baseDate: '2099-03-10' } })).json().routineId as string
const hubNames = async (app: App, u: U) =>
  (await app.inject({ method: 'GET', url: '/v1/templates', headers: u.auth })).json().templates.map((t: { name: string }) => t.name)
const report = (app: App, u: U, targetType: string, targetId: string, reason = 'spam') =>
  app.inject({ method: 'POST', url: '/v1/reports', headers: u.auth, payload: { targetType, targetId, reason } })
const admin = (app: App, method: 'GET' | 'POST', url: string, payload?: object) =>
  app.inject({ method, url, headers: ADMIN, ...(payload ? { payload } : {}) })
const myActions = async (app: App, u: U) => (await app.inject({ method: 'GET', url: '/v1/me/actions', headers: u.auth })).json()
const appeal = (app: App, u: U, id: string, text: unknown) =>
  app.inject({ method: 'POST', url: `/v1/me/actions/${id}/appeal`, headers: u.auth, payload: { text } })
const pushes = async (userId: string) =>
  (await pool.query('select kind, title, body, link from push_messages where user_id = $1 order by created_at', [userId])).rows

describe('admin key', () => {
  it('키 없음, 잘못된 키, 길이가 다른 키는 404, 맞는 키는 200', async () => {
    const { app } = await setup()
    expect((await app.inject({ method: 'GET', url: '/admin/reports' })).statusCode).toBe(404)
    for (const k of [KEY.slice(0, -1) + 'x', 'short', '', KEY + 'x']) {
      expect((await app.inject({ method: 'GET', url: '/admin/reports', headers: { 'x-admin-key': k } })).statusCode).toBe(404)
    }
    const { a } = await setup()
    for (const headers of [{}, { 'x-admin-key': 'wrong' }]) {
      expect((await app.inject({ method: 'POST', url: `/admin/users/${a.userId}/suspend`, headers, payload: { reason: 'x' } })).statusCode).toBe(404)
    }
    expect((await pool.query('select suspended_at from users where id = $1', [a.userId])).rows[0].suspended_at).toBeNull()
    expect((await pool.query('select 1 from moderation_actions')).rowCount).toBe(0)
    expect((await pool.query('select 1 from push_messages')).rowCount).toBe(0)
    expect((await admin(app, 'GET', '/admin/reports')).statusCode).toBe(200)
  })

  it('설정이 비어 있으면 키를 보내도 모든 관리자 경로가 404', async () => {
    const app = buildApp({ config: testConfig({ adminApiKey: '' }), pool })
    for (const [method, url] of [['GET', '/admin/reports'], ['GET', '/admin/appeals'],
      ['POST', `/admin/templates/${crypto.randomUUID()}/hide`]] as const) {
      expect((await app.inject({ method, url, headers: { 'x-admin-key': '' }, payload: { reason: 'x' } })).statusCode).toBe(404)
      expect((await app.inject({ method, url, headers: ADMIN, payload: { reason: 'x' } })).statusCode).toBe(404)
    }
  })
})

describe('hide template', () => {
  it('허브에서 사라지고 사본은 중단, pending은 cancelled, sent 완료 기록은 남는다. 이의 제기 후 reverted면 다시 보인다', async () => {
    const { app, a, b, c } = await setup()
    const tid = await publish(app, b)
    const rid = await start(app, a, tid)
    const ds = (await pool.query<{ id: string }>('select id from deliveries where routine_id = $1 order by send_at', [rid])).rows
    expect(ds.length).toBe(3)
    await pool.query(`update deliveries set status = 'sent', sent_at = now() where id = $1`, [ds[0]!.id])
    await pool.query(`insert into completions (delivery_id, user_id, source, completed_at) values ($1, $2, 'app', now())`, [ds[0]!.id, a.userId])
    expect((await report(app, c, 'template', tid)).statusCode).toBe(201)
    expect(await hubNames(app, a)).toContain('이사 준비')

    expect((await admin(app, 'POST', `/admin/templates/${tid}/hide`, { reason: '스팸 광고' })).statusCode).toBe(200)

    expect(await hubNames(app, a)).not.toContain('이사 준비')
    expect((await app.inject({ method: 'GET', url: `/v1/templates/${tid}`, headers: a.auth })).statusCode).toBe(404)
    const r = (await pool.query('select status from routines where id = $1', [rid])).rows[0]
    expect(r.status).toBe('stopped')
    const after = (await pool.query('select id, status from deliveries where routine_id = $1 order by send_at', [rid])).rows
    expect(after.map((d) => d.status)).toEqual(['sent', 'cancelled', 'cancelled'])
    expect((await pool.query('select 1 from completions where delivery_id = $1', [ds[0]!.id])).rowCount).toBe(1)
    expect((await pool.query('select resolved_at from reports where target_id = $1', [tid])).rows[0].resolved_at).not.toBeNull()
    expect(await pushes(b.userId)).toEqual([{
      kind: 'moderation', title: '운영 정책 안내',
      body: '이사 준비 루틴이 운영 정책에 따라 숨겨졌어요. 내 정보 > 내가 올린 루틴에서 사유를 볼 수 있어요.',
      link: { type: 'my_templates' },
    }])
    // 다시 숨기면 409
    expect((await admin(app, 'POST', `/admin/templates/${tid}/hide`, { reason: '또' })).statusCode).toBe(409)

    const acts = await myActions(app, b)
    expect(acts).toHaveLength(1)
    expect(acts[0]).toMatchObject({ targetType: 'template', targetId: tid, targetName: '이사 준비', action: 'hide',
      reason: '스팸 광고', appeal: null, appealedAt: null, resolution: null })
    expect(typeof acts[0].createdAt).toBe('string')
    expect(await myActions(app, a)).toEqual([])

    expect((await appeal(app, b, acts[0].id, '  광고가 아니에요  ')).statusCode).toBe(200)
    expect((await appeal(app, b, acts[0].id, '다시')).statusCode).toBe(409)
    const mine = (await myActions(app, b))[0]
    expect(mine.appeal).toBe('광고가 아니에요')
    expect(typeof mine.appealedAt).toBe('string')
    const appeals = (await admin(app, 'GET', '/admin/appeals')).json()
    expect(appeals).toHaveLength(1)
    expect(appeals[0]).toMatchObject({ id: acts[0].id, targetType: 'template', targetName: '이사 준비', appeal: '광고가 아니에요' })

    expect((await admin(app, 'POST', `/admin/actions/${acts[0].id}/resolve`, { resolution: 'nope' })).statusCode).toBe(400)
    expect((await admin(app, 'POST', `/admin/actions/${acts[0].id}/resolve`, { resolution: 'reverted' })).statusCode).toBe(200)
    expect((await admin(app, 'POST', `/admin/actions/${acts[0].id}/resolve`, { resolution: 'upheld' })).statusCode).toBe(409)
    expect(await hubNames(app, a)).toContain('이사 준비')
    expect((await pool.query('select status from routines where id = $1', [rid])).rows[0].status).toBe('stopped')
    expect((await myActions(app, b))[0].resolution).toBe('reverted')
    expect((await admin(app, 'GET', '/admin/appeals')).json()).toEqual([])
    expect((await appeal(app, b, acts[0].id, '또')).statusCode).toBe(409)
  })

  it('작성자가 없는 템플릿을 숨기면 user_id가 null인 조치만 남고 푸시는 없다', async () => {
    const { app, a } = await setup()
    const tid = (await pool.query<{ id: string }>(
      `insert into templates (author_id, kind, name, category_id, list_per_day, list_send_mode, published)
       values (null, 'list', '주인 없음', 'study', 1, 'each', true) returning id`)).rows[0]!.id
    expect((await admin(app, 'POST', `/admin/templates/${tid}/hide`, { reason: '사유' })).statusCode).toBe(200)
    expect((await pool.query('select user_id, action from moderation_actions where target_id = $1', [tid])).rows)
      .toEqual([{ user_id: null, action: 'hide' }])
    expect((await pool.query('select 1 from push_messages')).rowCount).toBe(0)
    expect(await hubNames(app, a)).not.toContain('주인 없음')
  })

  it('없는 템플릿은 404, 사유가 비면 400', async () => {
    const { app, b } = await setup()
    expect((await admin(app, 'POST', `/admin/templates/${crypto.randomUUID()}/hide`, { reason: 'x' })).statusCode).toBe(404)
    const tid = await publish(app, b)
    for (const reason of ['', '  ', undefined, 3]) {
      expect((await admin(app, 'POST', `/admin/templates/${tid}/hide`, { reason })).statusCode).toBe(400)
    }
  })
})

describe('appeal', () => {
  it('1~1000자만 받고, 남의 조치는 404, upheld로 처리된 조치는 409', async () => {
    const { app, a, b } = await setup()
    const tid = await publish(app, b)
    await admin(app, 'POST', `/admin/templates/${tid}/hide`, { reason: '사유' })
    const id = (await myActions(app, b))[0].id
    for (const text of ['', '   ', '가'.repeat(1001), 3, undefined]) {
      const r = await appeal(app, b, id, text)
      expect(r.statusCode).toBe(400)
      expect(r.json()).toEqual({ error: 'invalid_input' })
    }
    expect((await appeal(app, a, id, '내 것 아님')).statusCode).toBe(404)
    expect((await appeal(app, b, crypto.randomUUID(), '없음')).statusCode).toBe(404)
    expect((await admin(app, 'POST', `/admin/actions/${id}/resolve`, { resolution: 'upheld' })).statusCode).toBe(200)
    expect((await appeal(app, b, id, '가'.repeat(1000))).statusCode).toBe(409)
    expect(await hubNames(app, a)).not.toContain('이사 준비')
  })
})

describe('hide comment', () => {
  it('댓글을 숨기고 작성자에게 사유와 함께 알린다', async () => {
    const { app, a, b, c } = await setup()
    const tid = await publish(app, b)
    const cid = (await app.inject({ method: 'POST', url: `/v1/templates/${tid}/comments`, headers: a.auth, payload: { body: '나쁜 말' } })).json().id
    await report(app, c, 'comment', cid, 'abuse')
    expect((await admin(app, 'POST', `/admin/comments/${cid}/hide`, { reason: '욕설' })).statusCode).toBe(200)
    const list = (await app.inject({ method: 'GET', url: `/v1/templates/${tid}/comments`, headers: b.auth })).json()
    expect(list.comments).toEqual([])
    expect(await pushes(a.userId)).toEqual([{
      kind: 'moderation', title: '운영 정책 안내', body: '내 댓글이 운영 정책에 따라 숨겨졌어요. 사유: 욕설', link: { type: 'my_actions' },
    }])
    expect((await myActions(app, a))[0]).toMatchObject({ targetType: 'comment', targetId: cid, targetName: '나쁜 말', action: 'hide' })
    expect((await admin(app, 'POST', `/admin/comments/${crypto.randomUUID()}/hide`, { reason: 'x' })).statusCode).toBe(404)
  })
})

describe('suspend', () => {
  it('정지된 사용자는 쓰기 6곳에서 403, 읽기와 비공개 저장, 좋아요 취소는 된다. 해제하면 다시 된다', async () => {
    const { app, a, b } = await setup()
    const tid = await publish(app, b)
    const rid = await start(app, a, tid)
    await app.inject({ method: 'PUT', url: `/v1/templates/${tid}/like`, headers: a.auth })
    expect((await admin(app, 'POST', `/admin/users/${a.userId}/suspend`, { reason: '반복 스팸' })).statusCode).toBe(200)
    expect((await admin(app, 'POST', `/admin/users/${a.userId}/suspend`, { reason: '또' })).statusCode).toBe(409)
    expect(await pushes(a.userId)).toEqual([{
      kind: 'moderation', title: '운영 정책 안내', body: '운영 정책에 따라 계정 이용이 제한됐어요. 사유: 반복 스팸', link: { type: 'my_actions' },
    }])

    const writes = () => [
      app.inject({ method: 'POST', url: `/v1/templates/${tid}/comments`, headers: a.auth, payload: { body: '댓글' } }),
      app.inject({ method: 'POST', url: '/v1/templates', headers: a.auth, payload: dateBody({ name: '공개' }) }),
      app.inject({ method: 'POST', url: `/v1/routines/${rid}/share`, headers: a.auth, payload: { name: '공유', categoryId: 'travel' } }),
      app.inject({ method: 'PUT', url: `/v1/templates/${tid}/like`, headers: a.auth }),
      app.inject({ method: 'PUT', url: `/v1/users/${b.userId}/follow`, headers: a.auth }),
      app.inject({ method: 'POST', url: '/v1/reports', headers: a.auth, payload: { targetType: 'template', targetId: tid, reason: 'spam' } }),
    ]
    for (const r of await Promise.all(writes())) {
      expect(r.statusCode).toBe(403)
      expect(r.json()).toEqual({ error: 'suspended' })
    }
    expect((await app.inject({ method: 'GET', url: '/v1/routines', headers: a.auth })).statusCode).toBe(200)
    expect((await app.inject({ method: 'POST', url: '/v1/templates', headers: a.auth, payload: dateBody({ name: '비공개', published: false }) })).statusCode).toBe(201)
    expect((await app.inject({ method: 'DELETE', url: `/v1/templates/${tid}/like`, headers: a.auth })).statusCode).toBe(200)
    expect((await myActions(app, a))[0]).toMatchObject({ targetType: 'user', targetId: a.userId, action: 'suspend', reason: '반복 스팸' })

    expect((await admin(app, 'POST', `/admin/users/${a.userId}/unsuspend`)).statusCode).toBe(200)
    expect((await myActions(app, a))[0].resolution).toBe('reverted')
    for (const r of await Promise.all(writes())) expect(r.statusCode).not.toBe(403)
  })

  it('reverted로 처리하면 정지가 풀린다', async () => {
    const { app, a, b } = await setup()
    await admin(app, 'POST', `/admin/users/${a.userId}/suspend`, { reason: '사유' })
    const id = (await myActions(app, a))[0].id
    await admin(app, 'POST', `/admin/actions/${id}/resolve`, { resolution: 'reverted' })
    expect((await app.inject({ method: 'PUT', url: `/v1/users/${b.userId}/follow`, headers: a.auth })).statusCode).toBe(200)
  })
})

describe('GET /admin/reports', () => {
  it('대상별로 묶고 사유별 수를 센다. open은 처리 안 된 것만', async () => {
    const { app, a, b, c } = await setup()
    const d = await createTestUser(pool)
    const tid = await publish(app, b)
    await report(app, a, 'template', tid, 'spam')
    await app.inject({ method: 'POST', url: '/v1/reports', headers: c.auth,
      payload: { targetType: 'template', targetId: tid, reason: 'abuse', detail: '욕이 들어 있어요' } })
    await report(app, d, 'template', tid, 'spam')
    await report(app, a, 'user', c.userId, 'other')

    const open = (await admin(app, 'GET', '/admin/reports?status=open')).json()
    expect(open).toHaveLength(2)
    const t = open.find((g: { targetType: string }) => g.targetType === 'template')
    expect(t).toMatchObject({ targetId: tid, targetName: '이사 준비', authorId: b.userId, count: 3, open: true,
      reasons: { spam: 2, abuse: 1, false_info: 0, copyright: 0, other: 0 }, details: ['욕이 들어 있어요'] })
    expect(typeof t.latestAt).toBe('string')
    const nick = (await pool.query('select nickname from users where id = $1', [c.userId])).rows[0].nickname
    expect(open.find((g: { targetType: string }) => g.targetType === 'user')).toMatchObject({ targetId: c.userId, targetName: nick, authorId: c.userId, count: 1 })

    await admin(app, 'POST', `/admin/templates/${tid}/hide`, { reason: '스팸' })
    const after = (await admin(app, 'GET', '/admin/reports?status=open')).json()
    expect(after.map((g: { targetType: string }) => g.targetType)).toEqual(['user'])
    const all = (await admin(app, 'GET', '/admin/reports?status=all')).json()
    expect(all).toHaveLength(2)
    expect(all.find((g: { targetType: string }) => g.targetType === 'template').open).toBe(false)
    expect((await admin(app, 'GET', '/admin/reports?status=bad')).statusCode).toBe(400)

    // 처리된 뒤 새로 들어온 신고만 open에서 센다
    await admin(app, 'POST', `/admin/users/${c.userId}/suspend`, { reason: '사유' })
    await admin(app, 'POST', `/admin/users/${c.userId}/unsuspend`)
    await report(app, d, 'user', c.userId, 'spam')
    const reopened = (await admin(app, 'GET', '/admin/reports?status=open')).json()
    expect(reopened).toHaveLength(1)
    expect(reopened[0]).toMatchObject({ targetId: c.userId, count: 1, open: true,
      reasons: { spam: 1, abuse: 0, false_info: 0, copyright: 0, other: 0 } })
    const allUser = (await admin(app, 'GET', '/admin/reports?status=all')).json()
      .find((g: { targetType: string }) => g.targetType === 'user')
    expect(allUser).toMatchObject({ count: 2, open: true, reasons: { spam: 1, other: 1 } })
  })
})

describe('신고 로그', () => {
  it('새 신고는 대상 종류와 ID만 info로 남긴다', async () => {
    const { app, a, b } = await setup()
    const tid = await publish(app, b)
    await app.ready()
    const info = vi.spyOn(app.log, 'info')
    await app.inject({ method: 'POST', url: '/v1/reports', headers: a.auth,
      payload: { targetType: 'template', targetId: tid, reason: 'other', detail: '비밀 내용' } })
    const calls = info.mock.calls.filter((c) => c[1] === 'report_created')
    expect(calls).toEqual([[{ targetType: 'template', targetId: tid }, 'report_created']])
  })
})

describe('POST /admin/reports/resolve', () => {
  it('조치 없이 대상의 열린 신고를 닫는다. 다른 대상은 그대로, 잘못된 입력은 400', async () => {
    const { app, a, b, c } = await setup()
    const tid = await publish(app, b)
    await report(app, a, 'template', tid)
    await report(app, c, 'template', tid)
    await report(app, a, 'user', c.userId)
    const r = await admin(app, 'POST', '/admin/reports/resolve', { targetType: 'template', targetId: tid })
    expect(r.statusCode).toBe(200)
    expect(r.json()).toEqual({ resolved: 2 })
    expect((await admin(app, 'GET', '/admin/reports?status=open')).json().map((g: { targetType: string }) => g.targetType)).toEqual(['user'])
    expect(await hubNames(app, c)).not.toContain('이사 준비') // 신고한 사람에게는 계속 숨겨진다
    expect(await hubNames(app, b)).toContain('이사 준비')
    expect((await pool.query('select 1 from moderation_actions')).rowCount).toBe(0)
    expect((await admin(app, 'POST', '/admin/reports/resolve', { targetType: 'template', targetId: tid })).json()).toEqual({ resolved: 0 })
    for (const payload of [{ targetType: 'post', targetId: tid }, { targetType: 'template', targetId: 'nope' }, {}]) {
      expect((await admin(app, 'POST', '/admin/reports/resolve', payload)).statusCode).toBe(400)
    }
    expect((await app.inject({ method: 'POST', url: '/admin/reports/resolve', payload: { targetType: 'user', targetId: c.userId } })).statusCode).toBe(404)
  })

  it('작성자가 템플릿을 지우면 그 템플릿의 열린 신고가 닫힌다', async () => {
    const { app, a, b } = await setup()
    const tid = await publish(app, b)
    await report(app, a, 'template', tid)
    expect((await app.inject({ method: 'DELETE', url: `/v1/templates/${tid}`, headers: b.auth })).statusCode).toBe(204)
    expect((await pool.query('select resolved_at from reports where target_id = $1', [tid])).rows[0].resolved_at).not.toBeNull()
    expect((await admin(app, 'GET', '/admin/reports?status=open')).json()).toEqual([])
  })
})

describe('이의 제기 처리 알림', () => {
  it('유지·복구 결과를 조치 대상 사용자에게 알린다', async () => {
    const { app, a, b } = await setup()
    const tid = await publish(app, b)
    const cid = (await app.inject({ method: 'POST', url: `/v1/templates/${tid}/comments`, headers: a.auth, payload: { body: '댓글' } })).json().id
    await admin(app, 'POST', `/admin/templates/${tid}/hide`, { reason: '사유' })
    await admin(app, 'POST', `/admin/comments/${cid}/hide`, { reason: '사유' })
    await pool.query('delete from push_messages')
    await admin(app, 'POST', `/admin/actions/${(await myActions(app, b))[0].id}/resolve`, { resolution: 'upheld' })
    await admin(app, 'POST', `/admin/actions/${(await myActions(app, a))[0].id}/resolve`, { resolution: 'reverted' })
    expect(await pushes(b.userId)).toEqual([
      { kind: 'moderation', title: '운영 정책 안내', body: '이의 제기 결과: 유지됐어요', link: { type: 'my_actions' } }])
    expect(await pushes(a.userId)).toEqual([
      { kind: 'moderation', title: '운영 정책 안내', body: '이의 제기 결과: 복구됐어요', link: { type: 'my_actions' } }])
  })

  it('작성자가 없는 조치는 알림 없이 처리된다', async () => {
    const { app } = await setup()
    const tid = (await pool.query<{ id: string }>(
      `insert into templates (author_id, kind, name, category_id, list_per_day, list_send_mode, published)
       values (null, 'list', '주인 없음', 'study', 1, 'each', true) returning id`)).rows[0]!.id
    await admin(app, 'POST', `/admin/templates/${tid}/hide`, { reason: '사유' })
    const id = (await pool.query('select id from moderation_actions')).rows[0].id
    expect((await admin(app, 'POST', `/admin/actions/${id}/resolve`, { resolution: 'upheld' })).statusCode).toBe(200)
    expect((await pool.query('select 1 from push_messages')).rowCount).toBe(0)
  })
})

describe('purgeResolved', () => {
  it('신고 기록이 지워져도 신고한 사람에게는 계속 숨겨진다', async () => {
    const { app, a, b, c } = await setup()
    const tid = await publish(app, b)
    await report(app, c, 'template', tid)
    await admin(app, 'POST', `/admin/templates/${tid}/hide`, { reason: '사유' })
    const id = (await myActions(app, b))[0].id
    await admin(app, 'POST', `/admin/actions/${id}/resolve`, { resolution: 'reverted' })
    await purgeResolved(pool, new Date(Date.now() + 210 * 24 * 3600 * 1000))
    expect((await pool.query('select 1 from reports')).rowCount).toBe(0)
    expect((await pool.query('select 1 from moderation_actions')).rowCount).toBe(0)
    expect(await hubNames(app, a)).toContain('이사 준비')
    expect(await hubNames(app, c)).not.toContain('이사 준비')
    expect((await app.inject({ method: 'GET', url: `/v1/templates/${tid}`, headers: c.auth })).statusCode).toBe(404)
    // 다시 신고해도 새로 만들지 않고 200
    expect((await report(app, c, 'template', tid)).statusCode).toBe(200)
  })

  it('처리 후 6개월이 지난 신고와 조치만 지운다', async () => {
    const { b } = await setup()
    const now = new Date('2027-08-01T00:00:00Z')
    const ago = (months: number) => new Date(Date.UTC(2027, 7 - months, 1))
    const t = crypto.randomUUID()
    const ins = (resolved: Date | null) => pool.query(
      `insert into reports (reporter_id, target_type, target_id, reason, created_at, resolved_at)
       values (null, 'template', $1, 'spam', $2, $3) returning id`, [crypto.randomUUID(), ago(12), resolved])
    const oldR = (await ins(ago(7))).rows[0].id
    const newR = (await ins(ago(5))).rows[0].id
    const openR = (await ins(null)).rows[0].id
    const act = (resolved: Date | null) => pool.query(
      `insert into moderation_actions (target_type, target_id, user_id, action, reason, created_at, resolved_at, resolution)
       values ('template', $1, $2, 'hide', 'x', $3, $4, $5) returning id`, [t, b.userId, ago(12), resolved, resolved ? 'upheld' : null])
    const oldA = (await act(ago(7))).rows[0].id
    const newA = (await act(ago(5))).rows[0].id
    const openA = (await act(null)).rows[0].id

    await purgeResolved(pool, now)
    const ids = async (table: string) => (await pool.query(`select id from ${table}`)).rows.map((r) => r.id).sort()
    expect(await ids('reports')).toEqual([newR, openR].sort())
    expect(await ids('moderation_actions')).toEqual([newA, openA].sort())
    expect(await ids('reports')).not.toContain(oldR)
    expect(await ids('moderation_actions')).not.toContain(oldA)
  })
})
