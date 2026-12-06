import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type pg from 'pg'
import { loadConfig } from './config.js'
import { createPool, withTx } from './db.js'

export async function runMigrations(pool: pg.Pool, dir: string): Promise<string[]> {
  await pool.query(
    'create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())',
  )
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()
  const applied: string[] = []
  for (const name of files) {
    const sql = await readFile(join(dir, name), 'utf8')
    const didApply = await withTx(pool, async (c) => {
      const res = await c.query('insert into schema_migrations (name) values ($1) on conflict do nothing', [name])
      if (res.rowCount === 0) return false
      await c.query(sql)
      return true
    })
    if (didApply) applied.push(name)
  }
  return applied
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const config = loadConfig(process.env)
  const pool = createPool(config.databaseUrl)
  try {
    const applied = await runMigrations(pool, 'migrations')
    console.log(applied.length > 0 ? `applied: ${applied.join(', ')}` : 'no new migrations')
  } finally {
    await pool.end()
  }
}
