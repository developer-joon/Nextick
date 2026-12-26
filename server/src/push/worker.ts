import { DateTime } from 'luxon'
import type pg from 'pg'
import { withTx } from '../db.js'
import { readCache } from '../data/cache.js'
import { evaluate } from '../data/evaluate.js'
import { syncOptions } from '../data/options.js'
import { syncHolidays } from '../data/holidays.js'
import { prefetchData, resolveDue, workflowForDelivery, workflowInputs } from '../data/prefetch.js'
import { SOURCES } from '../data/registry.js'
import type { DataEnv } from '../data/types.js'
import type { ApnsClient } from './apns.js'
import { purgeResolved } from '../community/moderation.js'
import { notifyMissed } from '../connections/responses.js'
import { viewerFilter } from '../community/viewer.js'
import { finishRoutines } from '../routines/finish.js'
import { quietUntil } from './dnd.js'
import { isTransit, openCards } from './live.js'
import { buildMessagePayload, buildPayload, type DeliveryRow } from './payload.js'
import { soundFile } from './sounds.js'

export type WorkerDeps = { pool: pg.Pool; apns: ApnsClient; data: DataEnv }
export type RunResult = { sent: number; expired: number; retried: number; failed: number; messages: number }

const HOUR_MS = 3600_000
const MAX_AGE_MS = 6 * HOUR_MS
const SYNC_RETRY_MS = HOUR_MS
const MESSAGE_MAX_AGE_MS = 24 * HOUR_MS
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
  base_at: Date
  attempts: number
  unit_key: string | null
  routine_name: string
  routine_status: string
  completed: boolean
  notify_routine: boolean
  sender_id: string | null
  sound: string | null
  live: boolean
  routine_zone: string | null
  holiday: boolean
} & Quiet

type Quiet = { time_zone: string | null; dnd_start: number | null; dnd_end: number | null }

type Device = { id: string; apns_token: string; environment: 'sandbox' | 'production'; sounds: boolean; custom_sounds: string[] }

type Outcome = Exclude<keyof RunResult, 'messages'> | 'cancelled' | 'deferred' | 'muted' | 'skipped'

// 사용자의 기기마다 보내고, 무효 토큰 기기는 지운다. 결과에 따라 sent / retried / failed를 정한다.
async function sendToDevices(
  c: pg.PoolClient, deps: WorkerDeps, userId: string, attempts: number, now: Date,
  payload: (dev: Device) => object, opts: { collapseId: string; expiration: Date },
): Promise<{ kind: 'sent' } | { kind: 'retried'; attempts: number; next: Date; error: string } | { kind: 'failed'; attempts: number; error: string }> {
  const devices = await c.query<Device>(
    'select id, apns_token, environment, sounds, custom_sounds from devices where user_id = $1 order by id',
    [userId],
  )
  let ok = 0
  let retry = 0
  let invalid = 0
  let firstFail: string | undefined
  let firstRetry = ''
  // 기기별로 하나씩 보낸다(APNs 클라이언트의 공유 세션이 타임아웃 때 끊기므로).
  for (const dev of devices.rows) {
    const r = await deps.apns.send(dev.apns_token, dev.environment, payload(dev), opts)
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

  if (ok > 0) return { kind: 'sent' }
  if (retry > 0) {
    const next = attempts + 1
    if (next >= MAX_ATTEMPTS) return { kind: 'failed', attempts: next, error: firstRetry }
    return { kind: 'retried', attempts: next, next: new Date(now.getTime() + BASE_BACKOFF_MS * 2 ** next), error: firstRetry }
  }
  return { kind: 'failed', attempts, error: devices.rows.length === invalid ? 'no-device' : (firstFail ?? 'unknown') }
}

// 발송 결과를 행에 기록한다. deliveries만 sent_at 칸이 있다.
async function record(
  c: pg.PoolClient, table: 'deliveries' | 'push_messages', id: string, now: Date,
  r: Awaited<ReturnType<typeof sendToDevices>>,
): Promise<'sent' | 'retried' | 'failed'> {
  if (r.kind === 'sent') {
    const sentAt = table === 'deliveries' ? ', sent_at = $2' : ''
    await c.query(`update ${table} set status = 'sent'${sentAt}, last_error = null where id = $1`,
      table === 'deliveries' ? [id, now] : [id])
  } else if (r.kind === 'retried') {
    await c.query(`update ${table} set attempts = $2, next_attempt_at = $3, last_error = $4 where id = $1`,
      [id, r.attempts, r.next, r.error])
  } else {
    await c.query(`update ${table} set status = 'failed', attempts = $2, last_error = $3 where id = $1`, [id, r.attempts, r.error])
  }
  return r.kind
}

// 발송 한 건을 자기 트랜잭션에서 잡고 보내고 기록한다. 잡을 행이 없으면 undefined.
// 한 건씩 커밋하므로 이미 보낸 알림이 뒤 행의 실패로 롤백되어 다시 나가지 않는다.
// FOR NO KEY UPDATE는 completions의 외래키 확인(KEY SHARE)을 막지 않는다.
async function processOne(deps: WorkerDeps, now: Date): Promise<Outcome | undefined> {
  return withTx(deps.pool, async (c): Promise<Outcome | undefined> => {
    const due = await c.query<DueRow>(
      `select d.id, d.routine_id, d.user_id, d.title, d.body, d.button_label, d.send_at, d.attempts, d.unit_key,
              coalesce(d.deferred_until, d.send_at) as base_at,
              r.name as routine_name, r.status as routine_status, r.sender_id, r.sound, r.live, r.time_zone as routine_zone,
              u.notify_routine, u.time_zone, u.dnd_start, u.dnd_end,
              r.skip_holidays and r.kind = 'cycle' and exists (select 1 from holidays h
                where h.day = (d.send_at at time zone coalesce(r.time_zone, u.time_zone, 'Asia/Seoul'))::date) as holiday,
              exists (select 1 from completions k join deliveries x on x.id = k.delivery_id
                       where k.delivery_id = d.id
                          or (d.unit_key is not null and x.routine_id = d.routine_id and x.unit_key = d.unit_key)) as completed
         from deliveries d join routines r on r.id = d.routine_id join users u on u.id = d.user_id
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
    // 공휴일에 쉬는 주기형 루틴: 원래 send_at의 날짜로 판단하므로 방해 금지로 미뤄진 행도 같은 날로 본다.
    if (d.holiday) {
      await c.query(`update deliveries set status = 'skipped', last_error = 'holiday' where id = $1`, [d.id])
      return 'skipped'
    }
    // 루틴 알림을 끈 사용자: 보내지 않고 보낸 것으로 닫아서 앱에서 체크하고 목록형 재계획이 쓴 것으로 본다.
    // 연결로 받은 알림은 이 설정과 상관없이 보낸다(받은 알림은 하나씩 끈다).
    if (!d.notify_routine && d.sender_id === null) {
      await c.query(`update deliveries set status = 'sent', sent_at = $2, last_error = 'muted' where id = $1`, [d.id, now])
      return 'muted'
    }
    // 만료는 방해 금지로 미룬 시각부터 센다.
    if (d.base_at.getTime() < now.getTime() - MAX_AGE_MS) {
      await c.query(`update deliveries set status = 'expired' where id = $1`, [d.id])
      return 'expired'
    }
    const until = quietUntil(now, d.time_zone, d.dnd_start, d.dnd_end)
    if (until) {
      await c.query(`update deliveries set next_attempt_at = $2, deferred_until = $2 where id = $1`, [d.id, until])
      return 'deferred'
    }

    // 워크플로우 알림은 보내는 순간(미룬 뒤·재시도 포함)의 캐시로 판단하고 문구를 채운다. HTTP는 하지 않는다.
    const w = await workflowForDelivery(c, d.routine_id, d.unit_key)
    const inputs = w && workflowInputs(w)
    const cached = inputs && await readCache(c, w.source, inputs)
    const outcome = w && evaluate(w, d.title, d.body, cached, now, SOURCES[w.source])
    if (outcome?.kind === 'skip') {
      await c.query(`update deliveries set status = 'skipped', last_error = $2, data_values = $3 where id = $1`,
        [d.id, outcome.reason, outcome.snapshot && JSON.stringify(outcome.snapshot)])
      return 'skipped'
    }

    const row: DeliveryRow = {
      id: d.id, routineId: d.routine_id, title: outcome?.title ?? d.title, body: outcome?.body ?? d.body,
      buttonLabel: d.button_label, sendAt: d.send_at, unitKey: d.unit_key, routineName: d.routine_name, hasData: w !== null,
      snooze: d.sender_id === null,
    }
    const expiration = new Date(d.base_at.getTime() + MAX_AGE_MS)
    const r = await sendToDevices(c, deps, d.user_id, d.attempts, now,
      (dev) => buildPayload({ ...row, sound: soundFile(dev, d.sound) }), { collapseId: d.id, expiration })
    // 재시도로 남는 행은 {{이름}}이 든 원래 문구를 두어 다음 회차에 다시 채운다.
    if (outcome) {
      await c.query(
        r.kind === 'retried' ? 'update deliveries set data_values = $2 where id = $1'
          : 'update deliveries set data_values = $2, title = $3, body = $4 where id = $1',
        r.kind === 'retried' ? [d.id, JSON.stringify(outcome.snapshot)] : [d.id, JSON.stringify(outcome.snapshot), row.title, row.body])
    }
    if (r.kind === 'sent' && d.live && d.sender_id === null) {
      const fresh = cached && now.getTime() - cached.fetchedAt.getTime() <= SOURCES[w!.source].maxAgeMs
      const next = fresh ? cached.values.next : undefined
      const transit = w && inputs && isTransit(w.source) && typeof next === 'number'
        ? { source: w.source, inputs, next, fetchedAt: cached!.fetchedAt } : null
      // 도착 정보가 없는 버스·지하철은 카드를 띄우지 않는다. 카드 실패가 이미 보낸 알림의 기록을 되돌리지 않게 한다.
      if (transit || !isTransit(w?.source)) {
        await c.query('savepoint live')
        try {
          await openCards(c, { id: d.id, userId: d.user_id, routineName: d.routine_name, title: row.title, body: row.body, zone: d.routine_zone }, transit, now)
        } catch (err) {
          await c.query('rollback to savepoint live')
          console.error('worker: openCards failed', err instanceof Error ? err.message : 'unknown')
        }
      }
    }
    return record(c, 'deliveries', d.id, now, r)
  })
}

type MessageRow = {
  id: string; user_id: string; title: string; body: string; link: object; attempts: number; created_at: Date
  notify: boolean; blocked: boolean
} & Quiet

// 커뮤니티 푸시 한 건을 자기 트랜잭션에서 보낸다. 재시도·기기 무효 처리는 루틴 알림과 같다.
async function processMessage(deps: WorkerDeps, now: Date): Promise<'sent' | 'other' | undefined> {
  return withTx(deps.pool, async (c): Promise<'sent' | 'other' | undefined> => {
    const m = (await c.query<MessageRow>(
      `select m.id, m.user_id, m.title, m.body, m.link, m.attempts, m.created_at, u.time_zone, u.dnd_start, u.dnd_end,
              case m.kind when 'new_routine' then u.notify_follow_new when 'comment' then u.notify_comment
                when 'new_follower' then u.notify_new_follower else true end as notify,
              not (true${viewerFilter({ author: 'm.actor_id' }, 'm.user_id')}) as blocked
         from push_messages m join users u on u.id = m.user_id
        where m.status = 'pending' and m.next_attempt_at <= $1
        order by m.next_attempt_at
        limit 1
          for no key update of m skip locked`,
      [now],
    )).rows[0]
    if (!m) return undefined
    // 넣은 뒤에 알림을 껐으면 루틴 알림처럼 보내지 않고 muted로 닫는다. 운영 알림은 끌 수 없다.
    if (!m.notify) {
      await c.query(`update push_messages set status = 'sent', last_error = 'muted' where id = $1`, [m.id])
      return 'other'
    }
    // 넣은 뒤에 보낸 사람을 차단하거나 신고로 숨겼으면 보내지 않는다.
    if (m.blocked) {
      await c.query(`update push_messages set status = 'cancelled', last_error = 'blocked' where id = $1`, [m.id])
      return 'other'
    }
    if (m.created_at.getTime() < now.getTime() - MESSAGE_MAX_AGE_MS) {
      await c.query(`update push_messages set status = 'cancelled' where id = $1`, [m.id])
      return 'other'
    }
    const until = quietUntil(now, m.time_zone, m.dnd_start, m.dnd_end)
    if (until) {
      await c.query('update push_messages set next_attempt_at = $2 where id = $1', [m.id, until])
      return 'other'
    }
    const payload = buildMessagePayload(m)
    const expiration = new Date(m.created_at.getTime() + MESSAGE_MAX_AGE_MS)
    const r = await sendToDevices(c, deps, m.user_id, m.attempts, now, () => payload, { collapseId: m.id, expiration })
    return (await record(c, 'push_messages', m.id, now, r)) === 'sent' ? 'sent' : 'other'
  })
}

export async function runOnce(
  deps: WorkerDeps,
  now: Date,
  batchSize = 100,
  shouldStop: () => boolean = () => false,
): Promise<RunResult> {
  const result: RunResult = { sent: 0, expired: 0, retried: 0, failed: 0, messages: 0 }
  // 제공처 호출은 이 두 단계에서만 한다(발송 루프는 캐시만 읽는다).
  await prefetchData(deps, now)
  await resolveDue(deps, now)
  // 미응답 푸시를 대기열에 넣어 아래 메시지 루프가 같은 회차에 보낸다.
  await notifyMissed(deps.pool, now)
  for (let i = 0; i < batchSize && !shouldStop(); i++) {
    const outcome = await processOne(deps, now)
    if (!outcome) break
    if (outcome !== 'cancelled' && outcome !== 'deferred' && outcome !== 'muted' && outcome !== 'skipped') result[outcome]++
  }
  for (let i = 0; i < batchSize && !shouldStop(); i++) {
    const outcome = await processMessage(deps, now)
    if (!outcome) break
    if (outcome === 'sent') result.messages++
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
  let purgedOn = '' // 마지막으로 purgeResolved를 돌린 UTC 날짜. 시작할 때 한 번 돈다.
  let syncedOn = '' // 마지막으로 syncOptions를 시작한 서울 날짜. 시작할 때 한 번 돈다.
  let syncRetryAt: number | null = null // 실패한 소스가 있으면 이 시각 뒤에 다시 돈다.
  let syncing: Promise<void> = Promise.resolve()

  const loop = (async () => {
    while (!stopping) {
      try {
        const r = await runOnce(deps, clock(), undefined, () => stopping)
        if (r.sent + r.expired + r.retried + r.failed + r.messages > 0) {
          console.log(`worker: sent=${r.sent} expired=${r.expired} retried=${r.retried} failed=${r.failed} messages=${r.messages}`)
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
      const now = clock()
      const today = now.toISOString().slice(0, 10)
      if (today !== purgedOn) {
        try {
          const p = await purgeResolved(deps.pool, now)
          purgedOn = today
          if (p.reports + p.actions > 0) console.log(`worker: purged reports=${p.reports} actions=${p.actions}`)
        } catch (err) {
          console.error('worker: purgeResolved failed', err instanceof Error ? err.message : 'unknown')
        }
      }
      // 선택지 동기화는 제공처 호출이 길 수 있어 발송을 막지 않게 따로 돌린다. 실패한 소스가 있으면 1시간 뒤에 다시 한다.
      const seoulDay = DateTime.fromJSDate(now, { zone: 'Asia/Seoul' }).toISODate() ?? ''
      if (seoulDay !== syncedOn || (syncRetryAt !== null && now.getTime() >= syncRetryAt)) {
        syncedOn = seoulDay
        syncRetryAt = null
        syncing = syncing.then(async () => {
          try {
            const r = await syncOptions(deps.pool, deps.data, now)
            const parts = Object.entries(r).map(([k, v]) => `${k}=${v}`)
            if (parts.length > 0) console.log(`worker: options ${parts.join(' ')}`)
            if (Object.values(r).includes('failed')) syncRetryAt = now.getTime() + SYNC_RETRY_MS
            const h = await syncHolidays(deps.pool, deps.data, now)
            const hParts = Object.entries(h).map(([k, v]) => `${k}=${v}`)
            if (hParts.length > 0) console.log(`worker: holidays ${hParts.join(' ')}`)
            if (Object.values(h).includes('failed')) syncRetryAt = now.getTime() + SYNC_RETRY_MS
          } catch (err) {
            console.error('worker: syncOptions failed', err instanceof Error ? err.message : 'unknown')
            syncRetryAt = now.getTime() + SYNC_RETRY_MS
          }
        })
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
      await syncing
    },
  }
}
