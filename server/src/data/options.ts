import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type pg from 'pg'
import { withTx } from '../db.js'
import { DataFetchError } from './http.js'
import { enabledSources } from './registry.js'
import { airStations } from './sources/air.js'
import { fuelRegions } from './sources/fuel.js'
import { stockList } from './sources/stock.js'
import type { DataEnv, InputSpec, Source, SourceId } from './types.js'

type Row = { code: string; name: string; extra?: Record<string, unknown> }
export type Option = { code: string; name: string }

// fromParent 입력의 선택지: 부모 코드 행의 extra[필드] 배열({id, name}). id·name이 문자열인 객체만 쓴다.
export async function fromParentOptions(q: pg.Pool | pg.PoolClient, source: Source, spec: InputSpec, parent: string): Promise<Option[]> {
  if (!spec.parent || typeof spec.options !== 'object') return []
  const { rows } = await q.query<{ extra: Record<string, unknown> }>(
    'select extra from data_options where source = $1 and input = $2 and code = $3',
    [source.id, spec.parent, parent],
  )
  const list = rows[0]?.extra[spec.options.fromParent]
  return (Array.isArray(list) ? list : [])
    .filter((o): o is { id: string; name: string } => typeof o?.id === 'string' && typeof o?.name === 'string')
    .map((o) => ({ code: o.id, name: o.name }))
}

// 코드가 그 입력의 선택지에 있으면 그 선택지를, 없으면 null. parent는 부모 입력의 코드(부모가 없으면 null).
export async function findOption(
  q: pg.Pool | pg.PoolClient, source: Source, spec: InputSpec, parent: string | null, code: string,
): Promise<Option | null> {
  if (spec.options === 'static') return source.staticOptions?.(spec.name, parent).find((o) => o.code === code) ?? null
  if (spec.options === 'table') {
    const { rows } = await q.query<Option>(
      `select code, name from data_options where source = $1 and input = $2 and code = $3 and ($4::boolean is false or parent = $5)`,
      [source.id, spec.name, code, spec.parent !== undefined, parent],
    )
    return rows[0] ?? null
  }
  if (parent === null) return null
  return (await fromParentOptions(q, source, spec, parent)).find((o) => o.code === code) ?? null
}

// (source, input)에 행들을 upsert한다. replace면 목록에 없는 기존 행을 지운다.
async function save(pool: pg.Pool, source: string, input: string, list: Row[], replace: boolean): Promise<void> {
  // 같은 코드가 두 번 오면 한 upsert에서 같은 행을 두 번 바꿀 수 없으므로 마지막 것만 쓴다.
  const rows = [...new Map(list.map((r) => [r.code, r])).values()]
  await withTx(pool, async (c) => {
    await c.query(
      `insert into data_options (source, input, code, name, extra)
       select $1, $2, code, name, extra from unnest($3::text[], $4::text[], $5::jsonb[]) as t(code, name, extra)
       on conflict (source, input, code) do update set name = excluded.name, extra = data_options.extra || excluded.extra
       where data_options.name is distinct from excluded.name or not (data_options.extra @> excluded.extra)`,
      [source, input, rows.map((r) => r.code), rows.map((r) => r.name), rows.map((r) => JSON.stringify(r.extra ?? {}))],
    )
    if (replace) {
      await c.query('delete from data_options where source = $1 and input = $2 and code <> all($3::text[])', [
        source, input, rows.map((r) => r.code),
      ])
    }
  })
}

// content/data의 날씨 지역(extra {nx, ny}), 지하철 역(extra {lines}), 버스 정류장, 자외선·꽃가루 지역을 넣는다.
// 다시 넣어도 기존 extra의 다른 키(예: 정류장 노선 목록 routes)는 남는다.
// refresh fromParent 입력: 부모 행의 목록이 24시간 안에 받은 것이 아니면 제공처에서 다시 받아 저장한다.
// 결과가 비었거나 실패하면 기존 목록을 그대로 두고 10분간 다시 받지 않는다(<필드>FailedAt). 예외를 던지지 않는다.
const CHILD_TTL_MS = 24 * 3600_000
const FAIL_BACKOFF_MS = 10 * 60_000
export async function refreshChildren(pool: pg.Pool, env: DataEnv, source: Source, spec: InputSpec, parent: string, now: Date): Promise<void> {
  if (!spec.parent || typeof spec.options !== 'object' || !spec.options.refresh || !source.listChildren) return
  const field = spec.options.fromParent
  try {
    const { rows } = await pool.query<{ extra: Record<string, unknown> }>(
      'select extra from data_options where source = $1 and input = $2 and code = $3',
      [source.id, spec.parent, parent],
    )
    if (!rows[0]) return
    const at = Date.parse(String(rows[0].extra[`${field}At`]))
    if (Array.isArray(rows[0].extra[field]) && Number.isFinite(at) && now.getTime() - at < CHILD_TTL_MS) return
    // 최근 10분 안에 비었거나 실패했으면 제공처를 다시 부르지 않는다(공용 키 호출 한도).
    const failedAt = Date.parse(String(rows[0].extra[`${field}FailedAt`]))
    if (Number.isFinite(failedAt) && now.getTime() - failedAt < FAIL_BACKOFF_MS) return
    const failed = () => pool.query(
      `update data_options set extra = extra || $4::jsonb where source = $1 and input = $2 and code = $3`,
      [source.id, spec.parent, parent, JSON.stringify({ [`${field}FailedAt`]: now.toISOString() })],
    )
    let children: Awaited<ReturnType<NonNullable<Source['listChildren']>>>
    try {
      children = await source.listChildren(env, spec.name, parent)
    } catch (err) {
      await failed()
      throw err
    }
    if (children.length === 0) {
      await failed()
      return
    }
    await pool.query(
      `update data_options set extra = extra || $4::jsonb where source = $1 and input = $2 and code = $3`,
      [source.id, spec.parent, parent, JSON.stringify({ [field]: children, [`${field}At`]: now.toISOString() })],
    )
  } catch (err) {
    // DataFetchError 메시지에는 URL·키가 없다. 그 밖의 오류는 메시지를 남기지 않는다.
    console.error(`options: ${source.id} ${spec.name} refresh failed`, err instanceof DataFetchError ? err.message : 'unknown')
  }
}

export async function seedOptions(pool: pg.Pool, dir = 'content/data'): Promise<{ regions: number; stations: number; busStops: number }> {
  const read = async (f: string) => JSON.parse(await readFile(join(dir, f), 'utf8'))
  const regions: { code: string; name: string; nx: number; ny: number }[] = await read('weather-regions.json')
  const stations: { code: string; name: string; lines: { id: string; name: string }[] }[] = await read('subway-stations.json')
  await save(pool, 'weather', 'region', regions.map((r) => ({ code: r.code, name: r.name, extra: { nx: r.nx, ny: r.ny } })), false)
  await save(pool, 'subway', 'station', stations.map((s) => ({ code: s.code, name: s.name, extra: { lines: s.lines } })), false)
  const busStops: Row[] = await read('bus-stops.json')
  await save(pool, 'bus', 'stop', busStops, false)
  // 자외선·꽃가루는 날씨와 같은 지역 목록을 쓴다(extra 없음).
  for (const source of ['uv', 'pollen']) await save(pool, source, 'region', regions.map((r) => ({ code: r.code, name: r.name })), false)
  return { regions: regions.length, stations: stations.length, busStops: busStops.length }
}

const SYNC: Partial<Record<SourceId, { input: string; list: (env: DataEnv, now: Date) => Promise<{ code: string; name: string }[]> }>> = {
  air: { input: 'station', list: (env) => airStations(env) },
  stock: { input: 'stock', list: stockList },
  fuel: { input: 'region', list: fuelRegions },
}

// 켜진 소스의 선택지를 제공처 목록으로 바꾼다. 실패하거나 빈 목록이면 기존 목록을 그대로 둔다. 예외를 던지지 않는다.
export async function syncOptions(pool: pg.Pool, env: DataEnv, now: Date): Promise<Partial<Record<SourceId, number | 'failed'>>> {
  const result: Partial<Record<SourceId, number | 'failed'>> = {}
  for (const source of enabledSources(env)) {
    const sync = SYNC[source.id]
    if (!sync) continue
    try {
      const rows = await sync.list(env, now)
      if (rows.length === 0) throw new DataFetchError('empty list')
      await save(pool, source.id, sync.input, rows, true)
      result[source.id] = rows.length
    } catch (err) {
      // DataFetchError 메시지에는 URL·키가 없다. 그 밖의 오류는 메시지를 남기지 않는다.
      console.error(`options: ${source.id} sync failed`, err instanceof DataFetchError ? err.message : 'unknown')
      result[source.id] = 'failed'
    }
  }
  return result
}
