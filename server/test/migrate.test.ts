import { describe, it, expect, afterAll } from 'vitest'
import { runMigrations } from '../src/migrate.js'
import { testPool } from './helpers.js'

describe('migrate', () => {
  const pool = testPool()
  afterAll(() => pool.end())

  it('처음에는 001_init.sql을 적용하고 두 번째에는 아무것도 적용하지 않는다', async () => {
    await pool.query('drop schema public cascade; create schema public')
    expect(await runMigrations(pool, 'migrations')).toEqual(['001_init.sql'])
    expect(await runMigrations(pool, 'migrations')).toEqual([])
  })
})
