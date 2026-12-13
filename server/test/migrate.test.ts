import { describe, it, expect, afterAll } from 'vitest'
import { runMigrations } from '../src/migrate.js'
import { testPool } from './helpers.js'

describe('migrate', () => {
  const pool = testPool()
  afterAll(() => pool.end())

  it('처음에는 001_init.sql을 적용하고 두 번째에는 아무것도 적용하지 않는다', async () => {
    await pool.query('drop schema public cascade; create schema public')
    expect(await runMigrations(pool, 'migrations')).toEqual(['001_init.sql', '002_accounts.sql', '003_refresh_grace.sql'])
    expect(await runMigrations(pool, 'migrations')).toEqual([])
  })

  it('002_accounts 적용 후 identities·refresh_tokens가 있고 users에 nickname 열이 있다', async () => {
    await pool.query('drop schema public cascade; create schema public')
    await runMigrations(pool, 'migrations')
    const { rows } = await pool.query<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
       where table_schema = 'public' and table_name in ('users', 'identities', 'refresh_tokens')`,
    )
    const has = (t: string, c: string) => rows.some((r) => r.table_name === t && r.column_name === c)
    for (const c of ['nickname', 'terms_version', 'terms_agreed_at', 'age_confirmed_at']) expect(has('users', c)).toBe(true)
    for (const c of ['provider', 'subject', 'user_id', 'apple_refresh_token']) expect(has('identities', c)).toBe(true)
    for (const c of ['user_id', 'token_hash', 'expires_at', 'revoked_at']) expect(has('refresh_tokens', c)).toBe(true)

    const { rows: u } = await pool.query<{ id: string }>(`insert into users default values returning id`)
    await expect(
      pool.query(`insert into identities (provider, subject, user_id) values ('naver', 'x', $1)`, [u[0].id]),
    ).rejects.toThrow(/check/)
  })
})
