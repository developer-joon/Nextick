import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type pg from 'pg'
import { withTx } from '../db.js'
import { enabledSources } from './registry.js'
import { airStations } from './sources/air.js'
import { stockList } from './sources/stock.js'
import type { DataEnv, SourceId } from './types.js'

type Row = { code: string; name: string; extra?: Record<string, unknown> }

// (source, input)에 행들을 upsert한다. replace면 목록에 없는 기존 행을 지운다.
async function save(pool: pg.Pool, source: SourceId, input: string, list: Row[], replace: boolean): Promise<void> {
  // 같은 코드가 두 번 오면 한 upsert에서 같은 행을 두 번 바꿀 수 없으므로 마지막 것만 쓴다.
  const rows = [...new Map(list.map((r) => [r.code, r])).values()]
  await withTx(pool, async (c) => {
    await c.query(
      `insert into data_options (source, input, code, name, extra)
       select $1, $2, code, name, extra from unnest($3::text[], $4::text[], $5::jsonb[]) as t(code, name, extra)
       on conflict (source, input, code) do update set name = excluded.name, extra = excluded.extra`,
      [source, input, rows.map((r) => r.code), rows.map((r) => r.name), rows.map((r) => JSON.stringify(r.extra ?? {}))],
    )
    if (replace) {
      await c.query('delete from data_options where source = $1 and input = $2 and code <> all($3::text[])', [
        source, input, rows.map((r) => r.code),
      ])
    }
  })
}

// content/data의 날씨 지역(extra {nx, ny})과 지하철 역(extra {lines})을 넣는다.
export async function seedOptions(pool: pg.Pool, dir = 'content/data'): Promise<{ regions: number; stations: number }> {
  const read = async (f: string) => JSON.parse(await readFile(join(dir, f), 'utf8'))
  const regions: { code: string; name: string; nx: number; ny: number }[] = await read('weather-regions.json')
  const stations: { code: string; name: string; lines: { id: string; name: string }[] }[] = await read('subway-stations.json')
  await save(pool, 'weather', 'region', regions.map((r) => ({ code: r.code, name: r.name, extra: { nx: r.nx, ny: r.ny } })), false)
  await save(pool, 'subway', 'station', stations.map((s) => ({ code: s.code, name: s.name, extra: { lines: s.lines } })), false)
  return { regions: regions.length, stations: stations.length }
}

const SYNC: Partial<Record<SourceId, { input: string; list: (env: DataEnv, now: Date) => Promise<{ code: string; name: string }[]> }>> = {
  air: { input: 'station', list: (env) => airStations(env) },
  stock: { input: 'stock', list: stockList },
}

// 켜진 소스의 선택지를 제공처 목록으로 바꾼다. 실패하거나 빈 목록이면 기존 목록을 그대로 둔다. 예외를 던지지 않는다.
export async function syncOptions(pool: pg.Pool, env: DataEnv, now: Date): Promise<Partial<Record<SourceId, number | 'failed'>>> {
  const result: Partial<Record<SourceId, number | 'failed'>> = {}
  for (const source of enabledSources(env)) {
    const sync = SYNC[source.id]
    if (!sync) continue
    try {
      const rows = await sync.list(env, now)
      if (rows.length === 0) throw new Error('empty list')
      await save(pool, source.id, sync.input, rows, true)
      result[source.id] = rows.length
    } catch {
      result[source.id] = 'failed'
    }
  }
  return result
}
