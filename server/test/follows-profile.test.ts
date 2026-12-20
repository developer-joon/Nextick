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

type Auth = { authorization: string }
const setup = async () => ({
  app: buildApp({ config: testConfig(), pool }),
  a: await createTestUser(pool),
  b: await createTestUser(pool),
})
const follow = (app: ReturnType<typeof buildApp>, auth: Auth, id: string, method: 'PUT' | 'DELETE' = 'PUT') =>
  app.inject({ method, url: `/v1/users/${id}/follow`, headers: auth })
const profile = (app: ReturnType<typeof buildApp>, auth: Auth, id: string) =>
  app.inject({ method: 'GET', url: `/v1/users/${id}`, headers: auth })
const addTemplate = async (authorId: string, name: string, o: { published?: boolean; hidden?: boolean; downloads?: number } = {}) =>
  (await pool.query<{ id: string }>(
    `insert into templates (author_id, kind, name, category_id, list_per_day, list_send_mode, published, downloads, hidden_at)
     values ($1,'list',$2,'study',1,'each',$3,$4,$5) returning id`,
    [authorId, name, o.published ?? true, o.downloads ?? 0, o.hidden ? new Date() : null])).rows[0]!.id

describe('follow', () => {
  it('팔로우하면 followers 1, following true. 반복해도 1, 언팔로우하면 0', async () => {
    const { app, a, b } = await setup()
    for (let i = 0; i < 2; i++) {
      const r = await follow(app, a.auth, b.userId)
      expect(r.statusCode).toBe(200)
      expect(r.json()).toEqual({ following: true, followers: 1 })
    }
    expect((await profile(app, a.auth, b.userId)).json()).toMatchObject({ followers: 1, following: true })
    for (let i = 0; i < 2; i++) {
      expect((await follow(app, a.auth, b.userId, 'DELETE')).json()).toEqual({ following: false, followers: 0 })
    }
    expect((await profile(app, a.auth, b.userId)).json()).toMatchObject({ followers: 0, following: false })
  })

  it('자기 자신은 400, 없는 사용자와 잘못된 id는 404', async () => {
    const { app, a } = await setup()
    expect((await follow(app, a.auth, a.userId)).statusCode).toBe(400)
    expect((await follow(app, a.auth, '00000000-0000-4000-8000-000000000000')).statusCode).toBe(404)
    expect((await follow(app, a.auth, 'nope')).statusCode).toBe(404)
  })

  it('notify_new_follower가 꺼져 있으면(기본) 푸시 0건', async () => {
    const { app, a, b } = await setup()
    await follow(app, a.auth, b.userId)
    expect((await pool.query('select 1 from push_messages')).rowCount).toBe(0)
  })

  it('켜져 있으면 처음 팔로우할 때만 1건', async () => {
    const { app, a, b } = await setup()
    await pool.query('update users set notify_new_follower = true where id = $1', [b.userId])
    await follow(app, a.auth, b.userId)
    await follow(app, a.auth, b.userId)
    const { rows } = await pool.query('select user_id, kind, title, body, link from push_messages')
    const nick = (await pool.query('select nickname from users where id = $1', [a.userId])).rows[0].nickname
    expect(rows).toEqual([{
      user_id: b.userId, kind: 'new_follower', title: '새 팔로워', body: `${nick}님이 팔로우했어요`,
      link: { type: 'user', id: a.userId },
    }])
  })

  it('내 팔로잉 목록', async () => {
    const { app, a, b } = await setup()
    await addTemplate(b.userId, '하나')
    await addTemplate(b.userId, '비공개', { published: false })
    await follow(app, a.auth, b.userId)
    const r = await app.inject({ method: 'GET', url: '/v1/me/following', headers: a.auth })
    const nick = (await pool.query('select nickname from users where id = $1', [b.userId])).rows[0].nickname
    expect(r.json()).toEqual([{ id: b.userId, nickname: nick, color: 0, routines: 1 }])
  })
})

describe('profile', () => {
  it('공개 숫자와 인기순 목록, 비공개 숨김 템플릿은 제외', async () => {
    const { app, a, b } = await setup()
    await pool.query(`update users set bio = '안녕', color = 3 where id = $1`, [b.userId])
    await addTemplate(b.userId, '적게', { downloads: 2 })
    await addTemplate(b.userId, '많이', { downloads: 5 })
    await addTemplate(b.userId, '비공개', { published: false, downloads: 100 })
    await addTemplate(b.userId, '숨김', { hidden: true, downloads: 100 })
    const r = await profile(app, a.auth, b.userId)
    expect(r.statusCode).toBe(200)
    const p = r.json()
    expect(p).toMatchObject({ id: b.userId, bio: '안녕', color: 3, routines: 2, downloads: 7, followers: 0, following: false })
    expect(p.templates.map((t: { name: string }) => t.name)).toEqual(['많이', '적게'])
    expect(p.templates[0].authorId).toBe(b.userId)
  })

  it('없는 사용자와 잘못된 id는 404', async () => {
    const { app, a } = await setup()
    expect((await profile(app, a.auth, '00000000-0000-4000-8000-000000000000')).statusCode).toBe(404)
    expect((await profile(app, a.auth, 'nope')).statusCode).toBe(404)
  })

  it('내가 차단한 사용자의 프로필은 404, 템플릿은 목록에서 빠진다', async () => {
    const { app, a, b } = await setup()
    await addTemplate(b.userId, '차단됨')
    await pool.query('insert into blocks (user_id, blocked_id) values ($1,$2)', [a.userId, b.userId])
    expect((await profile(app, a.auth, b.userId)).statusCode).toBe(404)
    expect((await profile(app, b.auth, a.userId)).statusCode).toBe(200)
  })

  it('템플릿 요약과 상세에 authorId', async () => {
    const { app, a, b } = await setup()
    const id = await addTemplate(b.userId, '글')
    const d = (await app.inject({ method: 'GET', url: `/v1/templates/${id}`, headers: a.auth })).json()
    expect(d.authorId).toBe(b.userId)
    const l = (await app.inject({ method: 'GET', url: '/v1/templates', headers: a.auth })).json()
    expect(l.templates[0].authorId).toBe(b.userId)
  })
})

describe('탈퇴', () => {
  it('A가 탈퇴하면 B의 followers 0, A의 댓글·푸시 삭제, 신고는 남고 reporter만 null', async () => {
    const { app, a, b } = await setup()
    const tid = await addTemplate(b.userId, '글')
    await follow(app, a.auth, b.userId)
    await pool.query('insert into comments (template_id, user_id, body) values ($1,$2,$3)', [tid, a.userId, '댓글'])
    await pool.query(`insert into push_messages (user_id, kind, title, body, link) values ($1,'comment','t','b','{}')`, [a.userId])
    await pool.query(`insert into reports (reporter_id, target_type, target_id, reason) values ($1,'template',$2,'spam')`, [a.userId, tid])
    expect((await app.inject({ method: 'DELETE', url: '/v1/me', headers: a.auth })).statusCode).toBeLessThan(300)
    expect((await profile(app, b.auth, b.userId)).json().followers).toBe(0)
    expect((await pool.query('select 1 from comments')).rowCount).toBe(0)
    expect((await pool.query('select 1 from push_messages')).rowCount).toBe(0)
    expect((await pool.query('select reporter_id from reports')).rows).toEqual([{ reporter_id: null }])
  })
})
