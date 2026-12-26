import type { Pool, PoolClient } from 'pg'
import type { DataEnv, Fetched, Inputs, Source, SourceId } from './types.js'

type Q = Pool | PoolClient

const FAILURE_BACKOFF_MS = 60_000

export function inputKey(inputs: Inputs): string {
  return Object.keys(inputs).sort().map((k) => `${k}=${inputs[k]}`).join('&')
}

// 캐시가 olderThanMs보다 오래됐고 60초 안에 실패한 적이 없으면 받아서 저장한다. 예외를 밖으로 던지지 않는다.
// 제공처가 값 없음(null)을 주거나 실패하면 failed_at만 남기고 이전 값은 그대로 둔다.
export async function refresh(pool: Q, env: DataEnv, source: Source, inputs: Inputs, now: Date, olderThanMs: number): Promise<void> {
  const key = inputKey(inputs)
  try {
    const { rows } = await pool.query<{ fetched_at: Date | null; failed_at: Date | null }>(
      'select fetched_at, failed_at from data_cache where source = $1 and input_key = $2',
      [source.id, key],
    )
    const r = rows[0]
    if (r?.fetched_at && now.getTime() - r.fetched_at.getTime() < olderThanMs) return
    if (r?.failed_at && now.getTime() - r.failed_at.getTime() < FAILURE_BACKOFF_MS) return
    const values = await fetchValues(pool, env, source, inputs, now)
    if (values === null) throw new Error('no data')
    await saveValues(pool, source.id, inputs, values, now)
  } catch {
    await pool
      .query(
        `insert into data_cache (source, input_key, failed_at) values ($1, $2, $3)
         on conflict (source, input_key) do update set failed_at = excluded.failed_at`,
        [source.id, key, now],
      )
      .catch(() => {})
  }
}

// 제공처에서 받는다. null은 정상 응답이지만 값이 없다는 뜻이고, 실패는 던진다.
export async function fetchValues(q: Q, env: DataEnv, source: Source, inputs: Inputs, now: Date): Promise<Fetched | null> {
  // 'table' 입력은 고른 코드의 data_options.extra를 함께 넘긴다. 행이 없으면 실패로 본다.
  const table = source.inputs.filter((i) => i.options === 'table').map((i) => i.name)
  const extras: Record<string, Record<string, unknown>> = {}
  if (table.length > 0) {
    const found = await q.query<{ input: string; extra: Record<string, unknown> }>(
      `select input, extra from data_options
       where source = $1 and (input, code) in (select * from unnest($2::text[], $3::text[]))`,
      [source.id, table, table.map((n) => inputs[n] ?? '')],
    )
    for (const row of found.rows) extras[row.input] = row.extra
    if (table.some((n) => !extras[n])) throw new Error('unknown option')
  }
  return source.fetch(env, inputs, now, extras)
}

export async function saveValues(q: Q, sourceId: SourceId, inputs: Inputs, values: Fetched, now: Date): Promise<void> {
  await q.query(
    `insert into data_cache (source, input_key, values, fetched_at, failed_at) values ($1, $2, $3, $4, null)
     on conflict (source, input_key) do update set values = excluded.values, fetched_at = excluded.fetched_at, failed_at = null`,
    [sourceId, inputKey(inputs), JSON.stringify(values), now],
  )
}

export async function readCache(q: Q, sourceId: SourceId, inputs: Inputs): Promise<{ values: Fetched; fetchedAt: Date } | null> {
  const { rows } = await q.query<{ values: Fetched; fetched_at: Date }>(
    'select values, fetched_at from data_cache where source = $1 and input_key = $2 and values is not null',
    [sourceId, inputKey(inputs)],
  )
  const r = rows[0]
  return r ? { values: r.values, fetchedAt: r.fetched_at } : null
}
