import { describe, it, expect, afterAll } from 'vitest'
import { runMigrations } from '../src/migrate.js'
import { testPool } from './helpers.js'

describe('migrate', () => {
  const pool = testPool()
  afterAll(() => pool.end())

  it('처음에는 001_init.sql을 적용하고 두 번째에는 아무것도 적용하지 않는다', async () => {
    await pool.query('drop schema public cascade; create schema public')
    expect(await runMigrations(pool, 'migrations')).toEqual(['001_init.sql', '002_accounts.sql', '003_refresh_grace.sql', '004_routines.sql', '005_creation.sql'])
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

  it('004 적용 뒤 기존 routines 행의 kind는 test', async () => {
    await pool.query('drop schema public cascade; create schema public')
    await runMigrations(pool, 'migrations')
    // 004 이전에 만들어진 행을 흉내낸다: kind를 지정하지 않고 넣는다.
    const { rows: u } = await pool.query<{ id: string }>('insert into users default values returning id')
    const { rows: r } = await pool.query<{ kind: string; status: string }>(
      `insert into routines (user_id, name) values ($1, '옛 루틴') returning kind, status`,
      [u[0]!.id],
    )
    expect(r[0]).toEqual({ kind: 'test', status: 'active' })
  })

  it('005 적용 뒤 기존 공식 템플릿은 published이고 새 열·테이블이 있다', async () => {
    await pool.query('drop schema public cascade; create schema public')
    await runMigrations(pool, 'migrations')
    const { rows } = await pool.query<{ published: boolean; likes: number; source_note: string }>(
      `insert into templates (slug, is_official, category_id, kind, name) values ('t', true, 'etc', 'list', 't')
       returning published, likes, source_note`,
    )
    expect(rows[0]).toEqual({ published: true, likes: 0, source_note: '' })
    await pool.query('select user_id, template_id from template_likes')
    await pool.query('select fields from template_items')
    await pool.query('select fields from routine_items')
    await pool.query('select list_format, list_columns from routines')
  })
})
