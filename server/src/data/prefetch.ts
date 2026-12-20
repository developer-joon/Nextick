import type pg from 'pg'
import type { WorkerDeps } from '../push/worker.js'
import { inputKey, refresh } from './cache.js'
import { enabledSources } from './registry.js'
import type { Inputs, Source } from './types.js'
import type { Workflow } from './workflow.js'

type Q = pg.Pool | pg.PoolClient

const PREFETCH_MS = 5 * 60_000
const CONCURRENCY = 4

// 알림 단위의 워크플로우: item:<id>면 그 단계, cycle:<n>이면 루틴. 그 밖(목록형·옛 행)은 null.
const WORKFLOW_SQL = `
  case when d.unit_key like 'cycle:%' then r.workflow
       when d.unit_key like 'item:%' then (select i.workflow from routine_items i
                                            where i.routine_id = d.routine_id and i.id::text = substr(d.unit_key, 6))
  end`

export async function workflowForDelivery(q: Q, routineId: string, unitKey: string | null): Promise<Workflow | null> {
  const { rows } = await q.query<{ workflow: Workflow | null }>(
    `select ${WORKFLOW_SQL} as workflow from (select $1::uuid as routine_id, $2::text as unit_key) d join routines r on r.id = d.routine_id`,
    [routineId, unitKey],
  )
  const w = rows[0]?.workflow ?? null
  // 주기형 상세 설명의 {{회차}}는 회차 번호로 바꾼다(제목·본문은 계획할 때 바꿨다).
  const round = unitKey?.startsWith('cycle:') ? unitKey.slice(6) : null
  return w && round ? { ...w, detail: w.detail.replaceAll('{{회차}}', round) } : w
}

// 워크플로우의 입력값(입력 이름 → 코드). 코드가 빠진 입력이 있으면 null.
export function workflowInputs(w: Workflow): Inputs | null {
  const out: Inputs = {}
  for (const [name, s] of Object.entries(w.inputs)) {
    if (s.value === null) return null
    out[name] = s.value
  }
  return out
}

// next_attempt_at이 범위에 있는 대기 알림들의 (소스, 입력값)을 모아 ttl보다 오래된 캐시를 동시에 4개까지 받는다.
async function refreshFor(deps: WorkerDeps, now: Date, range: string, params: Date[], prefetchOnly: boolean): Promise<void> {
  const { rows } = await deps.pool.query<{ workflow: Workflow }>(
    `select distinct w.workflow from (
       select ${WORKFLOW_SQL} as workflow
         from deliveries d join routines r on r.id = d.routine_id
        where d.status = 'pending' and ${range}) w
      where w.workflow is not null`,
    params,
  )
  const sources = enabledSources(deps.data).filter((s) => !prefetchOnly || s.prefetch)
  const jobs = new Map<string, [Source, Inputs]>()
  for (const { workflow: w } of rows) {
    const source = sources.find((s) => s.id === w.source)
    const inputs = workflowInputs(w)
    if (source && inputs) jobs.set(`${source.id}?${inputKey(inputs)}`, [source, inputs])
  }
  const queue = [...jobs.values()]
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      await refresh(deps.pool, deps.data, job[0], job[1], now, job[0].ttlMs)
    }
  }))
}

// 5분 안에 나갈 알림 중 미리 받는 소스(지하철 제외)
export const prefetchData = (deps: WorkerDeps, now: Date) =>
  refreshFor(deps, now, 'd.next_attempt_at > $1 and d.next_attempt_at <= $2', [now, new Date(now.getTime() + PREFETCH_MS)], true)

// 지금 나갈 알림의 모든 소스
export const resolveDue = (deps: WorkerDeps, now: Date) =>
  refreshFor(deps, now, 'd.next_attempt_at <= $1', [now], false)
