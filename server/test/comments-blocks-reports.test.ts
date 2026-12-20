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

type App = ReturnType<typeof buildApp>
type Auth = { authorization: string }
const setup = async () => ({
  app: buildApp({ config: testConfig(), pool }),
  a: await createTestUser(pool),
  b: await createTestUser(pool),
  c: await createTestUser(pool),
})
const addTemplate = async (authorId: string, name: string, o: { published?: boolean; hidden?: boolean } = {}) =>
  (await pool.query<{ id: string }>(
    `insert into templates (author_id, kind, name, category_id, list_per_day, list_send_mode, published, hidden_at)
     values ($1,'list',$2,'study',1,'each',$3,$4) returning id`,
    [authorId, name, o.published ?? true, o.hidden ? new Date() : null])).rows[0]!.id
const nickname = async (id: string) => (await pool.query('select nickname from users where id = $1', [id])).rows[0].nickname
const post = (app: App, auth: Auth, tid: string, body: unknown) =>
  app.inject({ method: 'POST', url: `/v1/templates/${tid}/comments`, headers: auth, payload: { body } })
const list = (app: App, auth: Auth, tid: string, cursor?: string) =>
  app.inject({ method: 'GET', url: `/v1/templates/${tid}/comments${cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`}`, headers: auth })
const block = (app: App, auth: Auth, id: string, method: 'PUT' | 'DELETE' = 'PUT') =>
  app.inject({ method, url: `/v1/users/${id}/block`, headers: auth })
const report = (app: App, auth: Auth, payload: object) =>
  app.inject({ method: 'POST', url: '/v1/reports', headers: auth, payload })
const detail = (app: App, auth: Auth, tid: string) => app.inject({ method: 'GET', url: `/v1/templates/${tid}`, headers: auth })
const hubNames = async (app: App, auth: Auth, q?: string) =>
  (await app.inject({ method: 'GET', url: `/v1/templates${q ? `?q=${encodeURIComponent(q)}` : ''}`, headers: auth }))
    .json().templates.map((t: { name: string }) => t.name)
const start = (app: App, auth: Auth, tid: string) =>
  app.inject({ method: 'POST', url: `/v1/templates/${tid}/start`, headers: auth,
    payload: { startDate: '2027-01-31', notifyTime: '09:00', timeZone: 'Asia/Seoul' } })
const profile = (app: App, auth: Auth, id: string) => app.inject({ method: 'GET', url: `/v1/users/${id}`, headers: auth })

describe('comments', () => {
  it('쓰고, 목록에서 보고, 내 댓글만 지운다', async () => {
    const { app, a, b } = await setup()
    const tid = await addTemplate(b.userId, '단어')
    await pool.query('update users set color = 4 where id = $1', [a.userId])
    const r = await post(app, a.auth, tid, '  좋아요  ')
    expect(r.statusCode).toBe(201)
    const { id } = r.json()
    const l = await list(app, a.auth, tid)
    expect(l.statusCode).toBe(200)
    const body = l.json()
    expect(body.nextCursor).toBeNull()
    expect(body.comments).toHaveLength(1)
    expect(body.comments[0]).toMatchObject({ id, userId: a.userId, nickname: await nickname(a.userId), color: 4, body: '좋아요', mine: true })
    expect(typeof body.comments[0].createdAt).toBe('string')
    expect((await list(app, b.auth, tid)).json().comments[0].mine).toBe(false)
    expect((await detail(app, b.auth, tid)).json().comments).toBe(1)

    expect((await app.inject({ method: 'DELETE', url: `/v1/comments/${id}`, headers: b.auth })).statusCode).toBe(404)
    expect((await app.inject({ method: 'DELETE', url: '/v1/comments/nope', headers: a.auth })).statusCode).toBe(404)
    expect((await app.inject({ method: 'DELETE', url: `/v1/comments/${id}`, headers: a.auth })).statusCode).toBe(204)
    expect((await list(app, a.auth, tid)).json().comments).toEqual([])
    expect((await detail(app, b.auth, tid)).json().comments).toBe(0)
  })

  it('300자 초과, 빈 댓글, 문자열 아님은 400, 300자는 된다', async () => {
    const { app, a, b } = await setup()
    const tid = await addTemplate(b.userId, '단어')
    for (const body of ['가'.repeat(301), '', '   ', 3, undefined]) {
      const r = await post(app, a.auth, tid, body)
      expect(r.statusCode).toBe(400)
      expect(r.json()).toEqual({ error: 'invalid_input' })
    }
    expect((await post(app, a.auth, tid, '가'.repeat(300))).statusCode).toBe(201)
  })

  it('금칙어는 422 body', async () => {
    const { app, a, b } = await setup()
    const tid = await addTemplate(b.userId, '단어')
    const r = await post(app, a.auth, tid, '이런 씨발')
    expect(r.statusCode).toBe(422)
    expect(r.json()).toEqual({ error: 'banned_word', field: 'body' })
    expect((await pool.query('select 1 from comments')).rowCount).toBe(0)
  })

  it('비공개, 숨김, 없는 템플릿에는 404', async () => {
    const { app, a, b } = await setup()
    for (const tid of [
      await addTemplate(b.userId, '비공개', { published: false }),
      await addTemplate(b.userId, '숨김', { hidden: true }),
      '00000000-0000-4000-8000-000000000000',
    ]) expect((await post(app, a.auth, tid, '안녕')).statusCode).toBe(404)
    expect((await post(app, a.auth, 'nope', '안녕')).statusCode).toBe(404)
    expect((await list(app, a.auth, 'nope')).statusCode).toBe(404)
  })

  it('최신순 30개씩, 커서로 다음 쪽. 잘못된 커서는 400', async () => {
    const { app, a, b } = await setup()
    const tid = await addTemplate(b.userId, '단어')
    for (let i = 0; i < 35; i++) {
      await pool.query(
        `insert into comments (template_id, user_id, body, created_at) values ($1,$2,$3, now() - make_interval(secs => $4))`,
        [tid, a.userId, `c${i}`, 100 - i])
    }
    // 같은 시각 두 개: id로 순서가 정해져 빠지거나 겹치지 않는다.
    await pool.query(`insert into comments (template_id, user_id, body, created_at) select $1, $2, 'same' || g, '2026-01-01' from generate_series(1, 2) g`, [tid, a.userId])
    const p1 = (await list(app, a.auth, tid)).json()
    expect(p1.comments).toHaveLength(30)
    expect(p1.comments[0].body).toBe('c34')
    expect(p1.nextCursor).toEqual(expect.any(String))
    const p2 = (await list(app, a.auth, tid, p1.nextCursor)).json()
    expect(p2.comments).toHaveLength(7)
    expect(p2.nextCursor).toBeNull()
    const ids = [...p1.comments, ...p2.comments].map((c: { id: string }) => c.id)
    expect(new Set(ids).size).toBe(37)
    expect(p2.comments.slice(-2).map((c: { body: string }) => c.body).sort()).toEqual(['same1', 'same2'])
    for (const bad of ['garbage', '', Buffer.from('1:nope').toString('base64url'), Buffer.from('x:00000000-0000-4000-8000-000000000000').toString('base64url')]) {
      const r = await list(app, a.auth, tid, bad)
      expect(r.statusCode).toBe(400)
    }
  })
})

describe('comment push', () => {
  it('작성자의 notify_comment가 켜져 있으면 comment 푸시 1건', async () => {
    const { app, a, b } = await setup()
    const tid = await addTemplate(b.userId, '영어 단어')
    const long = '가'.repeat(70)
    await post(app, a.auth, tid, long)
    const { rows } = await pool.query('select user_id, kind, title, body, link from push_messages')
    expect(rows).toEqual([{
      user_id: b.userId, kind: 'comment', title: '영어 단어', body: `${await nickname(a.userId)}: ${'가'.repeat(60)}`,
      link: { type: 'template', id: tid },
    }])
  })

  it('내 루틴에 내가 단 댓글, 알림을 끈 작성자에게는 넣지 않는다', async () => {
    const { app, a, b } = await setup()
    const tid = await addTemplate(b.userId, '영어 단어')
    await post(app, b.auth, tid, '내 댓글')
    await pool.query('update users set notify_comment = false where id = $1', [b.userId])
    await post(app, a.auth, tid, '남의 댓글')
    expect((await pool.query('select 1 from push_messages')).rowCount).toBe(0)
  })
})

describe('block', () => {
  it('B를 차단한 A에게 B의 템플릿·댓글이 목록, 검색, 상세, 시작, 프로필 어디에도 없다. 풀면 다시 보인다', async () => {
    const { app, a, b, c } = await setup()
    const bt = await addTemplate(b.userId, '비밀 루틴')
    const ct = await addTemplate(c.userId, '다른 루틴')
    await post(app, b.auth, ct, 'B의 댓글')
    await post(app, c.auth, ct, 'C의 댓글')
    await app.inject({ method: 'PUT', url: `/v1/users/${b.userId}/follow`, headers: a.auth })

    const r = await block(app, a.auth, b.userId)
    expect(r.statusCode).toBe(200)
    expect((await pool.query('select 1 from follows where user_id = $1', [a.userId])).rowCount).toBe(0)

    expect(await hubNames(app, a.auth)).toEqual(['다른 루틴'])
    expect(await hubNames(app, a.auth, '비밀')).toEqual([])
    expect((await detail(app, a.auth, bt)).statusCode).toBe(404)
    expect((await start(app, a.auth, bt)).statusCode).toBe(404)
    expect((await profile(app, a.auth, b.userId)).statusCode).toBe(404)
    expect((await list(app, a.auth, ct)).json().comments.map((x: { body: string }) => x.body)).toEqual(['C의 댓글'])
    expect((await detail(app, a.auth, ct)).json().comments).toBe(1)
    expect((await post(app, a.auth, bt, '안녕')).statusCode).toBe(404)
    expect((await list(app, a.auth, bt)).statusCode).toBe(404)
    // 다른 사람에게는 그대로 보인다.
    expect(await hubNames(app, c.auth)).toEqual(expect.arrayContaining(['비밀 루틴', '다른 루틴']))
    expect((await detail(app, c.auth, ct)).json().comments).toBe(2)

    const blocks = (await app.inject({ method: 'GET', url: '/v1/me/blocks', headers: a.auth })).json()
    expect(blocks).toEqual([{ id: b.userId, nickname: await nickname(b.userId), color: 0, blockedAt: expect.any(String) }])

    expect((await block(app, a.auth, b.userId, 'DELETE')).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/v1/me/blocks', headers: a.auth })).json()).toEqual([])
    expect(await hubNames(app, a.auth)).toEqual(expect.arrayContaining(['비밀 루틴', '다른 루틴']))
    expect(await hubNames(app, a.auth, '비밀')).toEqual(['비밀 루틴'])
    expect((await detail(app, a.auth, bt)).statusCode).toBe(200)
    expect((await profile(app, a.auth, b.userId)).statusCode).toBe(200)
    expect((await list(app, a.auth, ct)).json().comments).toHaveLength(2)
    expect((await start(app, a.auth, bt)).statusCode).toBe(201)
  })

  it('이미 시작한 A의 사본은 차단 뒤에도 active', async () => {
    const { app, a, b } = await setup()
    const bt = await addTemplate(b.userId, '루틴')
    await pool.query(`insert into template_items (template_id, position, title) values ($1, 0, '하나')`, [bt])
    const s = await start(app, a.auth, bt)
    expect(s.statusCode).toBe(201)
    await block(app, a.auth, b.userId)
    const rid = s.json().routineId
    expect((await pool.query('select status from routines where id = $1', [rid])).rows[0].status).toBe('active')
    expect((await app.inject({ method: 'GET', url: `/v1/routines/${rid}`, headers: a.auth })).statusCode).toBe(200)
  })

  it('자기 자신은 400, 없는 사용자와 잘못된 id는 404, 반복해도 1건', async () => {
    const { app, a, b } = await setup()
    expect((await block(app, a.auth, a.userId)).statusCode).toBe(400)
    expect((await block(app, a.auth, '00000000-0000-4000-8000-000000000000')).statusCode).toBe(404)
    expect((await block(app, a.auth, 'nope')).statusCode).toBe(404)
    await block(app, a.auth, b.userId)
    expect((await block(app, a.auth, b.userId)).statusCode).toBe(200)
    expect((await pool.query('select 1 from blocks')).rowCount).toBe(1)
  })
})

describe('report', () => {
  it('템플릿을 신고하면 신고자에게만 숨겨지고 다른 사용자에게는 보인다', async () => {
    const { app, a, b, c } = await setup()
    const bt = await addTemplate(b.userId, '신고될 루틴')
    const bt2 = await addTemplate(b.userId, '멀쩡한 루틴')
    await post(app, c.auth, bt, '댓글')
    const r = await report(app, a.auth, { targetType: 'template', targetId: bt, reason: 'spam', detail: '광고예요' })
    expect(r.statusCode).toBe(201)
    expect(await hubNames(app, a.auth)).toEqual(['멀쩡한 루틴'])
    expect((await detail(app, a.auth, bt)).statusCode).toBe(404)
    expect((await start(app, a.auth, bt)).statusCode).toBe(404)
    expect((await list(app, a.auth, bt)).statusCode).toBe(404)
    const p = (await profile(app, a.auth, b.userId)).json()
    expect(p.templates.map((t: { name: string }) => t.name)).toEqual(['멀쩡한 루틴'])
    expect(p.routines).toBe(1)
    expect((await detail(app, a.auth, bt2)).statusCode).toBe(200)
    expect((await detail(app, c.auth, bt)).statusCode).toBe(200)
    expect(await hubNames(app, c.auth)).toEqual(expect.arrayContaining(['신고될 루틴', '멀쩡한 루틴']))
    const { rows } = await pool.query('select reporter_id, target_type, target_id, reason, detail from reports')
    expect(rows).toEqual([{ reporter_id: a.userId, target_type: 'template', target_id: bt, reason: 'spam', detail: '광고예요' }])
  })

  it('댓글을 신고하면 신고자에게만 그 댓글이 빠진다', async () => {
    const { app, a, b, c } = await setup()
    const tid = await addTemplate(b.userId, '루틴')
    const cid = (await post(app, c.auth, tid, '나쁜 댓글')).json().id
    await post(app, c.auth, tid, '괜찮은 댓글')
    expect((await report(app, a.auth, { targetType: 'comment', targetId: cid, reason: 'abuse' })).statusCode).toBe(201)
    expect((await list(app, a.auth, tid)).json().comments.map((x: { body: string }) => x.body)).toEqual(['괜찮은 댓글'])
    expect((await detail(app, a.auth, tid)).json().comments).toBe(1)
    expect((await list(app, b.auth, tid)).json().comments).toHaveLength(2)
  })

  it('사용자를 신고하면 차단과 같은 효과다', async () => {
    const { app, a, b, c } = await setup()
    const bt = await addTemplate(b.userId, '비밀 루틴')
    const ct = await addTemplate(c.userId, '다른 루틴')
    await post(app, b.auth, ct, 'B의 댓글')
    expect((await report(app, a.auth, { targetType: 'user', targetId: b.userId, reason: 'other' })).statusCode).toBe(201)
    expect(await hubNames(app, a.auth)).toEqual(['다른 루틴'])
    expect(await hubNames(app, a.auth, '비밀')).toEqual([])
    expect((await detail(app, a.auth, bt)).statusCode).toBe(404)
    expect((await start(app, a.auth, bt)).statusCode).toBe(404)
    expect((await profile(app, a.auth, b.userId)).statusCode).toBe(404)
    expect((await list(app, a.auth, ct)).json().comments).toEqual([])
    expect((await detail(app, c.auth, bt)).statusCode).toBe(200)
  })

  it('콘텐츠 없는 사용자도 신고할 수 있다', async () => {
    const { app, a, b } = await setup()
    expect((await report(app, a.auth, { targetType: 'user', targetId: b.userId, reason: 'abuse' })).statusCode).toBe(201)
  })

  it('같은 신고를 두 번 하면 1건, 두 번째는 200', async () => {
    const { app, a, b } = await setup()
    const bt = await addTemplate(b.userId, '루틴')
    const payload = { targetType: 'template', targetId: bt, reason: 'spam' }
    expect((await report(app, a.auth, payload)).statusCode).toBe(201)
    expect((await report(app, a.auth, { ...payload, reason: 'abuse' })).statusCode).toBe(200)
    expect((await pool.query('select reason from reports')).rows).toEqual([{ reason: 'spam' }])
  })

  it('자기 자신이나 자기 콘텐츠는 400', async () => {
    const { app, a } = await setup()
    const at = await addTemplate(a.userId, '내 루틴')
    const cid = (await post(app, a.auth, at, '내 댓글')).json().id
    for (const [targetType, targetId] of [['user', a.userId], ['template', at], ['comment', cid]]) {
      expect((await report(app, a.auth, { targetType, targetId, reason: 'spam' })).statusCode).toBe(400)
    }
    expect((await pool.query('select 1 from reports')).rowCount).toBe(0)
  })

  it('없거나 보이지 않는 대상은 404', async () => {
    const { app, a, b } = await setup()
    const none = '00000000-0000-4000-8000-000000000000'
    for (const targetType of ['template', 'comment', 'user']) {
      expect((await report(app, a.auth, { targetType, targetId: none, reason: 'spam' })).statusCode).toBe(404)
    }
    const priv = await addTemplate(b.userId, '비공개', { published: false })
    const hidden = await addTemplate(b.userId, '숨김', { hidden: true })
    for (const t of [priv, hidden]) {
      expect((await report(app, a.auth, { targetType: 'template', targetId: t, reason: 'spam' })).statusCode).toBe(404)
    }
    const pub = await addTemplate(b.userId, '공개')
    const cid = (await post(app, b.auth, pub, '댓글')).json().id
    await pool.query('update comments set hidden_at = now() where id = $1', [cid])
    expect((await report(app, a.auth, { targetType: 'comment', targetId: cid, reason: 'spam' })).statusCode).toBe(404)
    await block(app, a.auth, b.userId)
    expect((await report(app, a.auth, { targetType: 'template', targetId: pub, reason: 'spam' })).statusCode).toBe(404)
  })

  it('잘못된 입력은 400 invalid_input', async () => {
    const { app, a, b } = await setup()
    const ok = { targetType: 'user', targetId: b.userId, reason: 'spam' }
    for (const bad of [
      { ...ok, targetType: 'post' }, { ...ok, targetId: 'nope' }, { ...ok, reason: 'rude' },
      { ...ok, detail: 'x'.repeat(501) }, { ...ok, detail: 3 },
    ]) {
      const r = await report(app, a.auth, bad)
      expect(r.statusCode).toBe(400)
      expect(r.json()).toEqual({ error: 'invalid_input' })
    }
    expect((await report(app, a.auth, { ...ok, detail: 'x'.repeat(500) })).statusCode).toBe(201)
  })
})

describe('fix round 1', () => {
  const followers = async (app: App, auth: Auth) =>
    (await app.inject({ method: 'GET', url: '/v1/me/following', headers: auth })).json().map((u: { id: string }) => u.id)
  const follow = (app: App, auth: Auth, id: string) => app.inject({ method: 'PUT', url: `/v1/users/${id}/follow`, headers: auth })

  it('사용자를 신고하면 팔로우가 지워지고 팔로잉 목록에서 빠진다', async () => {
    const { app, a, b } = await setup()
    await follow(app, a.auth, b.userId)
    expect(await followers(app, a.auth)).toEqual([b.userId])
    expect((await report(app, a.auth, { targetType: 'user', targetId: b.userId, reason: 'abuse' })).statusCode).toBe(201)
    expect(await followers(app, a.auth)).toEqual([])
    expect((await pool.query('select 1 from follows')).rowCount).toBe(0)
  })

  it('차단하거나 신고한 사용자는 팔로잉 목록에 없다', async () => {
    const { app, a, b } = await setup()
    await pool.query('insert into follows (user_id, target_id) values ($1,$2)', [a.userId, b.userId])
    await pool.query('insert into blocks (user_id, blocked_id) values ($1,$2)', [a.userId, b.userId])
    expect(await followers(app, a.auth)).toEqual([])
  })

  it('작성자가 차단한 사람의 댓글은 푸시하지 않는다', async () => {
    const { app, a, b } = await setup()
    const at = await addTemplate(a.userId, '루틴')
    await block(app, a.auth, b.userId)
    expect((await post(app, b.auth, at, '안녕')).statusCode).toBe(201)
    expect((await pool.query('select 1 from push_messages')).rowCount).toBe(0)
  })

  it('신고한 사람이 팔로우하면 new_follower 푸시를 넣지 않는다', async () => {
    const { app, a, b } = await setup()
    await pool.query('update users set notify_new_follower = true where id = $1', [a.userId])
    await report(app, a.auth, { targetType: 'user', targetId: b.userId, reason: 'spam' })
    expect((await follow(app, b.auth, a.userId)).statusCode).toBe(200)
    expect((await pool.query('select 1 from push_messages')).rowCount).toBe(0)
  })

  it('차단하거나 신고한 사용자를 팔로우하면 404', async () => {
    const { app, a, b, c } = await setup()
    await block(app, a.auth, b.userId)
    await report(app, a.auth, { targetType: 'user', targetId: c.userId, reason: 'spam' })
    expect((await follow(app, a.auth, b.userId)).statusCode).toBe(404)
    expect((await follow(app, a.auth, c.userId)).statusCode).toBe(404)
    expect((await pool.query('select 1 from follows')).rowCount).toBe(0)
  })

  it('보이지 않는 템플릿의 좋아요는 404', async () => {
    const { app, a, b } = await setup()
    const bt = await addTemplate(b.userId, '루틴')
    await report(app, a.auth, { targetType: 'template', targetId: bt, reason: 'spam' })
    for (const method of ['PUT', 'DELETE'] as const) {
      expect((await app.inject({ method, url: `/v1/templates/${bt}/like`, headers: a.auth })).statusCode).toBe(404)
    }
    expect((await app.inject({ method: 'PUT', url: `/v1/templates/${bt}/like`, headers: b.auth })).statusCode).toBe(200)
  })
})
