import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type pg from 'pg'
import { buildApp } from '../src/app.js'
import type { AppleClient } from '../src/accounts/apple.js'
import { InvalidCredentialError, ProviderUnavailableError } from '../src/accounts/providers.js'
import { issueTokens } from '../src/accounts/tokens.js'
import { createTestUser, resetDb, testConfig, testPool } from './helpers.js'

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

function setup(opts: { revoke?: AppleClient['revoke']; notification?: { type: string; sub: string } | Error } = {}) {
  const revoked: string[] = []
  const apple: AppleClient = {
    exchangeCode: async () => ({ refreshToken: 'unused' }),
    revoke:
      opts.revoke ??
      (async (t) => {
        revoked.push(t)
      }),
    verifyNotification: async () => {
      if (opts.notification instanceof Error) throw opts.notification
      return opts.notification ?? { type: '', sub: '' }
    },
  }
  const app = buildApp({ config: testConfig(), pool, apple })
  return { app, revoked }
}

async function count(table: string, userId: string): Promise<number> {
  const col = table === 'users' ? 'id' : 'user_id'
  const { rows } = await pool.query(`select count(*)::int as n from ${table} where ${col} = $1`, [userId])
  return rows[0].n
}

async function fillRows(userId: string): Promise<void> {
  await pool.query(`insert into identities (provider, subject, user_id) values ('google', $2, $1)`, [userId, `g-${userId}`])
  await pool.query(`insert into devices (user_id, apns_token, environment) values ($1, $2, 'sandbox')`, [userId, `tok-${userId}`])
  const r = await pool.query(`insert into routines (user_id, name) values ($1, 'r') returning id`, [userId])
  const d = await pool.query(
    `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at)
     values ($1, $2, 't', 'b', '완료', now(), now()) returning id`,
    [r.rows[0].id, userId],
  )
  await pool.query(`insert into completions (delivery_id, user_id, source, completed_at) values ($1, $2, 'app', now())`, [
    d.rows[0].id,
    userId,
  ])
  await issueTokens(pool, userId, 'test-secret')
}

describe('GET/PATCH /v1/me', () => {
  it('GET /v1/me는 닉네임과 공급자를 준다', async () => {
    const { app } = setup()
    const u = await createTestUser(pool)
    await pool.query(`insert into identities (provider, subject, user_id) values ('kakao', '1', $1)`, [u.userId])
    const res = await app.inject({ method: 'GET', url: '/v1/me', headers: u.auth })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ id: u.userId, provider: 'kakao' })
    expect(typeof res.json().nickname).toBe('string')
  })

  it('identities가 없는 사용자는 provider가 null', async () => {
    const { app } = setup()
    const u = await createTestUser(pool)
    const res = await app.inject({ method: 'GET', url: '/v1/me', headers: u.auth })
    expect(res.json().provider).toBeNull()
  })

  const patch = (app: ReturnType<typeof setup>['app'], auth: { authorization: string }, nickname: unknown) =>
    app.inject({ method: 'PATCH', url: '/v1/me', headers: auth, payload: { nickname } })

  it('닉네임 앞뒤 공백은 잘라 저장한다', async () => {
    const { app } = setup()
    const u = await createTestUser(pool)
    const res = await patch(app, u.auth, '  새닉네임  ')
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ id: u.userId, nickname: '새닉네임' })
    const { rows } = await pool.query('select nickname from users where id = $1', [u.userId])
    expect(rows[0].nickname).toBe('새닉네임')
  })

  it('이모지는 400 nickname_invalid', async () => {
    const { app } = setup()
    const u = await createTestUser(pool)
    const res = await patch(app, u.auth, '멋쟁이😀')
    expect(res.statusCode).toBe(400)
    expect(res.json()).toEqual({ error: 'nickname_invalid' })
  })

  it('1자, 13자는 400 nickname_invalid', async () => {
    const { app } = setup()
    const u = await createTestUser(pool)
    for (const n of ['가', '가'.repeat(13)]) {
      const res = await patch(app, u.auth, n)
      expect(res.statusCode).toBe(400)
      expect(res.json()).toEqual({ error: 'nickname_invalid' })
    }
  })

  it('이미 쓰는 닉네임은 409 nickname_taken', async () => {
    const { app } = setup()
    const a = await createTestUser(pool)
    const b = await createTestUser(pool)
    await patch(app, a.auth, '중복닉')
    const res = await patch(app, b.auth, '중복닉')
    expect(res.statusCode).toBe(409)
    expect(res.json()).toEqual({ error: 'nickname_taken' })
  })

  it('내 닉네임을 그대로 다시 저장해도 200', async () => {
    const { app } = setup()
    const a = await createTestUser(pool)
    await patch(app, a.auth, '내닉네임')
    expect((await patch(app, a.auth, '내닉네임')).statusCode).toBe(200)
  })
})

describe('DELETE /v1/me', () => {
  it('탈퇴하면 그 사용자 행이 모두 사라지고 다른 사용자 행은 남는다', async () => {
    const { app } = setup()
    const a = await createTestUser(pool)
    const b = await createTestUser(pool)
    await fillRows(a.userId)
    await fillRows(b.userId)
    const res = await app.inject({ method: 'DELETE', url: '/v1/me', headers: a.auth })
    expect(res.statusCode).toBe(204)
    for (const t of ['users', 'identities', 'devices', 'deliveries', 'completions', 'refresh_tokens']) {
      expect(await count(t, a.userId), t).toBe(0)
      expect(await count(t, b.userId), t).toBe(1)
    }
  })

  it('탈퇴하면 비공개 템플릿은 지우고 공개 템플릿은 남기며, 누른 좋아요 수를 되돌린다', async () => {
    const { app } = setup()
    const a = await createTestUser(pool)
    const b = await createTestUser(pool)
    const tpl = async (authorId: string, published: boolean) =>
      (await pool.query<{ id: string }>(
        `insert into templates (author_id, kind, name, category_id, date_label, published, likes)
         values ($1, 'date', 't', 'etc', '날', $2, 1) returning id`, [authorId, published])).rows[0]!.id
    const priv = await tpl(a.userId, false)
    const pub = await tpl(a.userId, true)
    const liked = await tpl(b.userId, true)
    await pool.query('insert into template_likes (user_id, template_id) values ($1, $2)', [a.userId, liked])
    expect((await app.inject({ method: 'DELETE', url: '/v1/me', headers: a.auth })).statusCode).toBe(204)
    const rows = (await pool.query<{ id: string; likes: number }>('select id, likes from templates where id = any($1)', [[priv, pub, liked]])).rows
    expect(rows.find((r) => r.id === priv)).toBeUndefined()
    expect(rows.find((r) => r.id === pub)).toBeDefined()
    expect(rows.find((r) => r.id === liked)!.likes).toBe(0)
  })

  it('Apple 사용자 탈퇴 시 저장된 refresh token으로 revoke를 부른다', async () => {
    const { app, revoked } = setup()
    const u = await createTestUser(pool)
    await pool.query(
      `insert into identities (provider, subject, user_id, apple_refresh_token) values ('apple', 'a1', $1, 'rt-1')`,
      [u.userId],
    )
    const res = await app.inject({ method: 'DELETE', url: '/v1/me', headers: u.auth })
    expect(res.statusCode).toBe(204)
    expect(revoked).toEqual(['rt-1'])
  })

  it('revoke가 실패해도 204이고 행은 지워진다', async () => {
    const { app } = setup({
      revoke: async () => {
        throw new Error('apple down')
      },
    })
    const u = await createTestUser(pool)
    await pool.query(
      `insert into identities (provider, subject, user_id, apple_refresh_token) values ('apple', 'a1', $1, 'rt-1')`,
      [u.userId],
    )
    const res = await app.inject({ method: 'DELETE', url: '/v1/me', headers: u.auth })
    expect(res.statusCode).toBe(204)
    expect(await count('users', u.userId)).toBe(0)
  })

  it('revoke 실패는 상태만 apple_revoke_failed로 기록한다', async () => {
    const { app } = setup({
      revoke: async () => {
        throw new ProviderUnavailableError('apple revoke status 500', 500)
      },
    })
    const logged = vi.spyOn(app.log, 'error').mockImplementation(() => {})
    try {
      const u = await createTestUser(pool)
      await pool.query(
        `insert into identities (provider, subject, user_id, apple_refresh_token) values ('apple', 'a1', $1, 'rt-1')`,
        [u.userId],
      )
      await app.inject({ method: 'DELETE', url: '/v1/me', headers: u.auth })
      expect(logged.mock.calls).toEqual([
        [{ event: 'apple_revoke_failed', userId: u.userId, error: 'ProviderUnavailableError', status: 500 }],
      ])
    } finally {
      logged.mockRestore()
    }
  })

  it('탈퇴 직후 같은 액세스 토큰은 401', async () => {
    const { app } = setup()
    const u = await createTestUser(pool)
    await app.inject({ method: 'DELETE', url: '/v1/me', headers: u.auth })
    const res = await app.inject({ method: 'GET', url: '/v1/me', headers: u.auth })
    expect(res.statusCode).toBe(401)
  })
})

describe('POST /v1/auth/apple/notifications', () => {
  async function appleUser(sub: string) {
    const u = await createTestUser(pool)
    await pool.query(`insert into identities (provider, subject, user_id) values ('apple', $2, $1)`, [u.userId, sub])
    await issueTokens(pool, u.userId, 'test-secret')
    return u
  }
  const post = (app: ReturnType<typeof setup>['app']) =>
    app.inject({ method: 'POST', url: '/v1/auth/apple/notifications', payload: { payload: 'jwt' } })

  it.each(['account-delete', 'account-deleted'])('Apple %s 알림이면 그 사용자를 지운다', async (type) => {
    const u = await appleUser('sub-1')
    const other = await appleUser('sub-2')
    const { app, revoked } = setup({ notification: { type, sub: 'sub-1' } })
    const res = await post(app)
    expect(res.statusCode).toBe(200)
    expect(await count('users', u.userId)).toBe(0)
    expect(await count('users', other.userId)).toBe(1)
    expect(revoked).toEqual([])
  })

  it('같은 알림이 다시 와도 200 (멱등)', async () => {
    await appleUser('sub-1')
    const { app } = setup({ notification: { type: 'account-delete', sub: 'sub-1' } })
    expect((await post(app)).statusCode).toBe(200)
    expect((await post(app)).statusCode).toBe(200)
  })

  it('모르는 sub의 삭제 알림도 200', async () => {
    const { app } = setup({ notification: { type: 'account-delete', sub: 'nobody' } })
    expect((await post(app)).statusCode).toBe(200)
  })

  it('consent-revoked면 리프레시만 무효', async () => {
    const u = await appleUser('sub-1')
    const { app } = setup({ notification: { type: 'consent-revoked', sub: 'sub-1' } })
    expect((await post(app)).statusCode).toBe(200)
    expect(await count('users', u.userId)).toBe(1)
    const { rows } = await pool.query('select count(*)::int as n from refresh_tokens where user_id = $1 and revoked_at is null', [u.userId])
    expect(rows[0].n).toBe(0)
  })

  it('그 밖의 이벤트는 무시하고 200', async () => {
    const u = await appleUser('sub-1')
    const { app } = setup({ notification: { type: 'email-enabled', sub: 'sub-1' } })
    expect((await post(app)).statusCode).toBe(200)
    expect(await count('users', u.userId)).toBe(1)
  })

  it('서명이 틀리면 400', async () => {
    const { app } = setup({ notification: new InvalidCredentialError('bad') })
    expect((await post(app)).statusCode).toBe(400)
  })
})
