import pg from 'pg'
import type { Config } from '../src/config.js'
import { createPool } from '../src/db.js'
import { runMigrations } from '../src/migrate.js'

export function testPool(): pg.Pool {
  return createPool(process.env.TEST_DATABASE_URL ?? 'postgres://nextick:nextick@localhost:54329/nextick_test')
}

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    databaseUrl: process.env.TEST_DATABASE_URL ?? 'postgres://nextick:nextick@localhost:54329/nextick_test',
    port: 0,
    role: 'api',
    jwtSecret: 'test-secret',
    devAuthEnabled: true,
    apns: {
      keyP8: '',
      keyId: 'TESTKEYID',
      teamId: 'TESTTEAMID',
      topic: 'ai.breadlab.nextick',
      sandboxHost: 'https://api.sandbox.push.apple.com',
      productionHost: 'https://api.push.apple.com',
    },
    ...overrides,
  }
}

export async function resetDb(pool: pg.Pool): Promise<void> {
  await pool.query('drop schema public cascade; create schema public')
  await runMigrations(pool, 'migrations')
}
