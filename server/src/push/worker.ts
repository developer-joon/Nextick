import type pg from 'pg'
import { withTx } from '../db.js'
import type { ApnsClient } from './apns.js'
import { finishRoutines } from '../routines/finish.js'
import { buildPayload, type DeliveryRow } from './payload.js'

export type WorkerDeps = { pool: pg.Pool; apns: ApnsClient }
export type RunResult = { sent: number; expired: number; retried: number; failed: number }

const HOUR_MS = 3600_000
const MAX_AGE_MS = 6 * HOUR_MS
const MAX_ATTEMPTS = 5
const BASE_BACKOFF_MS = 30_000

type DueRow = {
  id: string
  routine_id: string
  user_id: string
  title: string
  body: string
  button_label: string
  send_at: Date
  attempts: number
  unit_key: string | null
  routine_name: string
  routine_status: string
  completed: boolean
}

type Outcome = keyof RunResult | 'cancelled'

// 발송 한 건을 자기 트랜잭션에서 잡고 보내고 기록한다. 잡을 행이 없으면 undefined.
// 한 건씩 커밋하므로 이미 보낸 알림이 뒤 행의 실패로 롤백되어 다시 나가지 않는다.
// FOR NO KEY UPDATE는 completions의 외래키 확인(KEY SHARE)을 막지 않는다.
async function processOne(deps: WorkerDeps, now: Date): Promise<Outcome | undefined> {
  return withTx(deps.pool, async (c): Promise<Outcome | undefined> => {
    const due = await c.query<DueRow>(
      `select d.id, d.routine_id, d.user_id, d.title, d.body, d.button_label, d.send_at, d.attempts, d.unit_key,
              r.name as routine_name, r.status as routine_status,
              exists (select 1 from completions k join deliveries x on x.id = k.delivery_id
                       where k.delivery_id = d.id
                          or (d.unit_key is not null and x.routine_id = d.routine_id and x.unit_key = d.unit_key)) as completed
         from deliveries d join routines r on r.id = d.routine_id
        where d.status = 'pending' and d.next_attempt_at <= $1
        order by d.next_attempt_at
        limit 1
          for no key update of d skip locked`,
      [now],
    )
    const d = due.rows[0]
    if (!d) return undefined
    // 같은 단위가 이미 완료됐거나(미루기 행 포함),  활성이 아닌 루틴의 행은 보내지 않고 닫는다.
    if (d.completed || d.routine_status !== 'active') {
      await c.query(`update deliveries set status = 'cancelled' where id = $1`, [d.id])
      return 'cancelled'
    }
    if (d.send_at.getTime() < now.getTime() - MAX_AGE_MS) {
      await c.query(`update deliveries set status = 'expired' where id = $1`, [d.id])
      return 'expired'
    }

    const devices = await c.query<{ id: string; apns_token: string; environment: 'sandbox' | 'production' }>(
      'select id, apns_token, environment from devices where user_id = $1 order by id',
      [d.user_id],
    )
    const row: DeliveryRow = {
      id: d.id, routineId: d.routine_id, title: d.title, body: d.body, buttonLabel: d.button_label, sendAt: d.send_at,
      unitKey: d.unit_key, routineName: d.routine_name,
    }
    const payload = buildPayload(row)
    const expiration = new Date(d.send_at.getTime() + MAX_AGE_MS)

    let ok = 0
    let retry = 0
    let invalid = 0
    let firstFail: string | undefined
    let firstRetry = ''
    // 기기별로 하나씩 보낸다(APNs 클라이언트의 공유 세션이 타임아웃 때 끊기므로).
    for (const dev of devices.rows) {
      const r = await deps.apns.send(dev.apns_token, dev.environment, payload, { collapseId: d.id, expiration })
      if (r.kind === 'ok') ok++
      else if (r.kind === 'retry') {
        retry++
        if (!firstRetry) firstRetry = r.reason
      }
      else if (r.kind === 'invalid-token') {
        invalid++
        await c.query('delete from devices where id = $1', [dev.id])
      } else firstFail ??= r.reason
    }

    if (ok > 0) {
      await c.query(`update deliveries set status = 'sent', sent_at = $2, last_error = null where id = $1`, [d.id, now])
      return 'sent'
    }
    if (retry > 0) {
      const attempts = d.attempts + 1
      if (attempts >= MAX_ATTEMPTS) {
        await c.query(
          `update deliveries set status = 'failed', attempts = $2, last_error = $3 where id = $1`,
          [d.id, attempts, firstRetry],
        )
        return 'failed'
      }
      const next = new Date(now.getTime() + BASE_BACKOFF_MS * 2 ** attempts)
      await c.query(`update deliveries set attempts = $2, next_attempt_at = $3, last_error = $4 where id = $1`, [d.id, attempts, next, firstRetry])
      return 'retried'
    }
    const error = devices.rows.length === invalid ? 'no-device' : (firstFail ?? 'unknown')
    await c.query(`update deliveries set status = 'failed', last_error = $2 where id = $1`, [d.id, error])
    return 'failed'
  })
}

export async function runOnce(
  deps: WorkerDeps,
  now: Date,
  batchSize = 100,
  shouldStop: () => boolean = () => false,
): Promise<RunResult> {
  const result: RunResult = { sent: 0, expired: 0, retried: 0, failed: 0 }
  for (let i = 0; i < batchSize && !shouldStop(); i++) {
    const outcome = await processOne(deps, now)
    if (!outcome) break
    if (outcome !== 'cancelled') result[outcome]++
  }
  return result
}

export function startWorker(
  deps: WorkerDeps,
  intervalMs = 60_000,
  clock: () => Date = () => new Date(),
): { stop(): Promise<void> } {
  let stopping = false
  let wake: (() => void) | undefined
  let timer: NodeJS.Timeout | undefined

  const loop = (async () => {
    while (!stopping) {
      try {
        const r = await runOnce(deps, clock(), undefined, () => stopping)
        if (r.sent + r.expired + r.retried + r.failed > 0) {
          console.log(`worker: sent=${r.sent} expired=${r.expired} retried=${r.retried} failed=${r.failed}`)
        }
      } catch (err) {
        console.error('worker: runOnce failed', err instanceof Error ? err.message : 'unknown')
      }
      try {
        const n = await finishRoutines(deps.pool, clock())
        if (n > 0) console.log(`worker: finished=${n}`)
      } catch (err) {
        console.error('worker: finishRoutines failed', err instanceof Error ? err.message : 'unknown')
      }
      if (stopping) break
      await new Promise<void>((resolve) => {
        wake = resolve
        timer = setTimeout(resolve, intervalMs)
      })
    }
  })()

  return {
    async stop() {
      stopping = true
      clearTimeout(timer)
      wake?.()
      await loop
    },
  }
}
