import { describe, it, expect, afterAll } from 'vitest'
import { copyFile, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runMigrations } from '../src/migrate.js'
import { withTx } from '../src/db.js'
import { parseTemplateInput, updateTemplate } from '../src/routines/create.js'
import { testPool } from './helpers.js'

describe('migrate', () => {
  const pool = testPool()
  afterAll(() => pool.end())

  it('처음에는 001_init.sql을 적용하고 두 번째에는 아무것도 적용하지 않는다', async () => {
    await pool.query('drop schema public cascade; create schema public')
    expect(await runMigrations(pool, 'migrations')).toEqual(['001_init.sql', '002_accounts.sql', '003_refresh_grace.sql', '004_routines.sql', '005_creation.sql', '006_community.sql', '007_official_data.sql', '008_holidays.sql', '009_connections.sql', '010_sounds.sql', '011_live_activities.sql'])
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

  it('006 적용 뒤 커뮤니티 테이블과 users 기본값이 있다', async () => {
    await pool.query('drop schema public cascade; create schema public')
    await runMigrations(pool, 'migrations')
    for (const t of ['comments', 'follows', 'blocks', 'reports', 'moderation_actions', 'push_messages']) {
      await pool.query(`select 1 from ${t}`)
    }
    await pool.query('select announced_at from templates')
    await pool.query('select deferred_until from deliveries')
    const { rows } = await pool.query(
      `insert into users default values
       returning bio, color, suspended_at, time_zone, notify_routine, dnd_start, dnd_end, notify_follow_new, notify_comment, notify_new_follower`,
    )
    expect(rows[0]).toEqual({
      bio: '', color: 0, suspended_at: null, time_zone: null, notify_routine: true, dnd_start: null, dnd_end: null,
      notify_follow_new: true, notify_comment: true, notify_new_follower: false,
    })
    const { rows: u } = await pool.query<{ id: string }>('insert into users default values returning id')
    await expect(pool.query('insert into follows (user_id, target_id) values ($1, $1)', [u[0]!.id])).rejects.toThrow(/check/)
  })

  it('007 적용 뒤 주기형 요일 칸이 있다', async () => {
    await pool.query('drop schema public cascade; create schema public')
    await runMigrations(pool, 'migrations')
    await pool.query('select cycle_weekdays from templates')
    await pool.query('select cycle_weekdays from routines')
  })

  it('006은 이미 공개된 기존 템플릿에 announced_at을 채워서, 수정해도 팔로워 알림이 나가지 않는다', async () => {
    await pool.query('drop schema public cascade; create schema public')
    const dir = await mkdtemp(join(tmpdir(), 'mig-'))
    for (const f of ['001_init.sql', '002_accounts.sql', '003_refresh_grace.sql', '004_routines.sql', '005_creation.sql']) {
      await copyFile(join('migrations', f), join(dir, f))
    }
    await runMigrations(pool, dir)
    const { rows: u } = await pool.query<{ id: string }>(`insert into users (nickname) values ('작성자'), ('팬') returning id`)
    const [author, fan] = [u[0]!.id, u[1]!.id]
    const insert = (published: boolean) => pool.query<{ id: string }>(
      `insert into templates (author_id, kind, name, category_id, cycle_unit, cycle_interval, cycle_count, cycle_title, published)
       values ($1, 'cycle', '물 주기', 'travel', 'week', 1, 3, '물', $2) returning id`, [author, published])
    const pub = (await insert(true)).rows[0]!.id
    const priv = (await insert(false)).rows[0]!.id
    await runMigrations(pool, 'migrations')

    const announced = async (id: string) =>
      (await pool.query('select announced_at from templates where id = $1', [id])).rows[0].announced_at
    expect(await announced(pub)).not.toBeNull()
    expect(await announced(priv)).toBeNull()

    await pool.query('insert into follows (user_id, target_id) values ($1, $2)', [fan, author])
    const input = parseTemplateInput({ kind: 'cycle', name: '물 주기 2', categoryId: 'travel', published: true,
      cycle: { unit: 'week', interval: 1, count: 3, title: '물' } })!
    expect(await withTx(pool, (c) => updateTemplate(c, pub, input))).toEqual({ templateId: pub })
    expect((await pool.query('select 1 from push_messages')).rowCount).toBe(0)
  })

  it('005는 묶음 발송 키 day:N을 day:<날짜>로 옮긴다', async () => {
    await pool.query('drop schema public cascade; create schema public')
    const dir = await mkdtemp(join(tmpdir(), 'mig-'))
    for (const f of ['001_init.sql', '002_accounts.sql', '003_refresh_grace.sql', '004_routines.sql']) {
      await copyFile(join('migrations', f), join(dir, f))
    }
    await runMigrations(pool, dir)
    const { rows: u } = await pool.query<{ id: string }>('insert into users default values returning id')
    const { rows: r } = await pool.query<{ id: string }>(
      `insert into routines (user_id, name, kind, start_date) values ($1, 'r', 'list', '2026-12-30') returning id`, [u[0]!.id])
    for (const key of ['day:1', 'day:3', 'item:1']) {
      await pool.query(
        `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at, unit_key)
         values ($1, $2, 't', 'b', '완료', now(), now(), $3)`, [r[0]!.id, u[0]!.id, key])
    }
    await runMigrations(pool, 'migrations')
    const { rows } = await pool.query<{ unit_key: string }>('select unit_key from deliveries order by unit_key')
    expect(rows.map((x) => x.unit_key)).toEqual(['day:2026-12-30', 'day:2027-01-01', 'item:1'])
  })
})
