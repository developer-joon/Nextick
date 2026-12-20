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

async function setup() {
  const app = buildApp({ config: testConfig(), pool })
  const u = await createTestUser(pool)
  const patch = (url: string, payload: unknown) => app.inject({ method: 'PATCH', url, headers: u.auth, payload: payload as object })
  const get = (url: string) => app.inject({ method: 'GET', url, headers: u.auth })
  return { app, u, patch, get }
}

describe('프로필', () => {
  it('bio와 color를 저장하고 GET /v1/me가 돌려준다. 기본값과 팔로우 수 포함', async () => {
    const { u, patch, get } = await setup()
    expect((await get('/v1/me')).json()).toMatchObject({ bio: '', color: 0, followers: 0, following: 0 })
    const r = await patch('/v1/me', { bio: '10년째 내집마련 준비 중', color: 3 })
    expect(r.statusCode).toBe(200)
    const other = await createTestUser(pool)
    await pool.query('insert into follows (user_id, target_id) values ($1, $2), ($2, $1)', [u.userId, other.userId])
    const me = (await get('/v1/me')).json()
    expect(me).toMatchObject({ bio: '10년째 내집마련 준비 중', color: 3, followers: 1, following: 1 })
  })

  it('닉네임만 보내도 기존처럼 동작한다', async () => {
    const { patch } = await setup()
    const r = await patch('/v1/me', { nickname: '새이름' })
    expect(r.statusCode).toBe(200)
    expect(r.json().nickname).toBe('새이름')
    expect((await patch('/v1/me', { nickname: '!' })).statusCode).toBe(400)
  })

  it('금칙어가 든 bio는 422 bio, 닉네임은 422 nickname', async () => {
    const { patch } = await setup()
    const r = await patch('/v1/me', { bio: '씨발 오늘도' })
    expect(r.statusCode).toBe(422)
    expect(r.json()).toEqual({ error: 'banned_word', field: 'bio' })
    const n = await patch('/v1/me', { nickname: '씨발놈' })
    expect(n.statusCode).toBe(422)
    expect(n.json()).toEqual({ error: 'banned_word', field: 'nickname' })
  })

  it('정지된 사용자는 닉네임·소개 수정이 403 suspended, 색만 바꾸는 건 된다', async () => {
    const { patch, u } = await setup()
    await pool.query('update users set suspended_at = now() where id = $1', [u.userId])
    for (const body of [{ nickname: '새이름' }, { bio: '소개' }, { bio: '소개', color: 2 }]) {
      const r = await patch('/v1/me', body)
      expect(r.statusCode).toBe(403)
      expect(r.json()).toEqual({ error: 'suspended' })
    }
    expect((await patch('/v1/me', { color: 3 })).statusCode).toBe(200)
    expect((await pool.query('select bio, color from users where id = $1', [u.userId])).rows[0]).toEqual({ bio: '', color: 3 })
  })

  it('61자 bio와 color 8은 400', async () => {
    const { patch } = await setup()
    expect((await patch('/v1/me', { bio: '가'.repeat(61) })).statusCode).toBe(400)
    expect((await patch('/v1/me', { bio: '가'.repeat(60) })).statusCode).toBe(200)
    expect((await patch('/v1/me', { color: 8 })).statusCode).toBe(400)
    expect((await patch('/v1/me', { color: -1 })).statusCode).toBe(400)
  })
})

describe('알림 설정', () => {
  it('기본값', async () => {
    const { get } = await setup()
    expect((await get('/v1/me/settings')).json()).toEqual({
      notifyRoutine: true, dnd: null, notifyFollowNew: true, notifyComment: true, notifyNewFollower: false, timeZone: null,
    })
  })

  it('dnd 저장, 부분 수정, null로 끄기', async () => {
    const { patch, get } = await setup()
    const r = await patch('/v1/me/settings', { dnd: { start: 1320, end: 420 } })
    expect(r.statusCode).toBe(200)
    expect((await get('/v1/me/settings')).json().dnd).toEqual({ start: 1320, end: 420 })
    await patch('/v1/me/settings', { notifyComment: false, timeZone: 'Asia/Seoul' })
    expect((await get('/v1/me/settings')).json()).toMatchObject({
      dnd: { start: 1320, end: 420 }, notifyComment: false, timeZone: 'Asia/Seoul',
    })
    await patch('/v1/me/settings', { dnd: null })
    expect((await get('/v1/me/settings')).json().dnd).toBeNull()
  })

  it('잘못된 timeZone과 범위 밖 dnd는 400', async () => {
    const { patch } = await setup()
    expect((await patch('/v1/me/settings', { timeZone: 'Mars/Base' })).statusCode).toBe(400)
    expect((await patch('/v1/me/settings', { dnd: { start: 1440, end: 0 } })).statusCode).toBe(400)
    expect((await patch('/v1/me/settings', { dnd: { start: 0 } })).statusCode).toBe(400)
  })
})
