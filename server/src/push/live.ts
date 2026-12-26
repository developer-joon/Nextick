import { DateTime } from 'luxon'
import type pg from 'pg'
import type { Config } from '../config.js'
import { fetchValues, inputKey, readCache, saveValues } from '../data/cache.js'
import { enabledSources } from '../data/registry.js'
import type { DataEnv, Fetched, Inputs, Source, SourceId } from '../data/types.js'
import type { ApnsClient } from './apns.js'
import { fit } from './payload.js'

export type LiveDeps = { pool: pg.Pool; apns: ApnsClient; data: DataEnv; live: Config['live'] }
// 앱의 RoutineActivityAttributes.ContentState와 같아야 한다.
// live면 숫자가 지금 값이라는 뜻이고, stale-date가 지나면 앱이 숫자를 감춘다.
export type CardState = { text: string; short: string | null; asOf: string | null; live: boolean }

const MIN_MS = 60_000
const TRANSIT_CARD_MS = 30 * MIN_MS
const CARD_MS = 8 * 60 * MIN_MS
const UPDATE_MS = MIN_MS
const RESEND_MS = 110_000 // '기준' 시각이 2분 넘게 묵지 않게 한다
const STALE_MS = 3 * MIN_MS
const RETRY_MS = 10_000
const MAX_ATTEMPTS = 5
const BATCH = 100
const CONCURRENCY = 4

export const isTransit = (s: SourceId | undefined): boolean => s === 'bus' || s === 'subway'

const clock = (at: Date, zone: string | null) => DateTime.fromJSDate(at, { zone: zone ?? 'Asia/Seoul' }).toFormat('HH:mm')
const arrival = (min: number) => (min <= 0 ? '곧 도착' : `${min}분 뒤`)

// 시각을 못 박은 문장. 갱신이 오지 않아도 틀리지 않는다.
export function fixedState(next: number, at: Date, zone: string | null): CardState {
  const text = next <= 0 ? `${clock(at, zone)}에 곧 도착` : `${clock(at, zone)}에 ${next}분 뒤 도착`
  return { text, short: null, asOf: null, live: false }
}

// values가 null이면 제공처가 정상으로 답했지만 도착 예정이 없는 것이다.
export function liveState(values: Fetched | null, at: Date, zone: string | null): CardState {
  const asOf = clock(at, zone)
  if (typeof values?.next !== 'number') return { text: '지금은 도착 예정 정보가 없어요', short: null, asOf, live: true }
  const second = typeof values.second === 'number' ? ` · 그다음 ${values.second}분` : ''
  return { text: arrival(values.next) + second, short: values.next <= 0 ? '곧' : `${values.next}분`, asOf, live: true }
}

// 알림 제목에 루틴 이름이 없으면 이름을 머리글로 쓰고 제목은 내용으로 내린다.
const heading = (name: string, title: string) => (title.startsWith(name) ? title : name)
const plainText = (name: string, title: string, body: string) =>
  title.startsWith(name) ? body : [title, body].filter(Boolean).join('\n')

// 알림을 보낸 트랜잭션에서 카드 행만 넣는다. 푸시는 runCards가 보낸다.
// 버스·지하철은 도착 정보가 있을 때만 띄운다. transit은 발송 때 쓴 값이다.
export async function openCards(
  c: pg.PoolClient,
  d: { id: string; userId: string; routineName: string; title: string; body: string; zone: string | null },
  transit: { source: SourceId; inputs: Inputs; next: number; fetchedAt: Date } | null, now: Date,
): Promise<void> {
  const state: CardState = transit
    ? fixedState(transit.next, transit.fetchedAt, d.zone)
    : { text: plainText(d.routineName, d.title, d.body), short: null, asOf: null, live: false }
  await c.query(
    `insert into live_activities (delivery_id, device_id, created_at, expires_at, state, source, inputs, next_at)
     select $1, id, $3, $4, $5, $6, $7, $3 from devices where user_id = $2 and live_start_token is not null
     on conflict (delivery_id, device_id) do nothing`,
    [d.id, d.userId, now, new Date(now.getTime() + (transit ? TRANSIT_CARD_MS : CARD_MS)), JSON.stringify(state),
      transit?.source ?? null, transit && JSON.stringify(transit.inputs)])
}

const JOINS = `live_activities a join deliveries d on d.id = a.delivery_id
  join routines r on r.id = d.routine_id join devices v on v.id = a.device_id`

// 카드를 없애야 하는 경우: 시간 지남, 루틴 끝·끔, 다른 사용자 기기가 됨, 완료, 내일 다시, 같은 루틴의 새 카드.
const DONE = `(a.expires_at <= $1 or r.status <> 'active' or not r.live or v.user_id <> d.user_id
  or exists (select 1 from completions k join deliveries x on x.id = k.delivery_id
              where k.delivery_id = d.id or (d.unit_key is not null and x.routine_id = d.routine_id and x.unit_key = d.unit_key))
  or exists (select 1 from deliveries s where s.snoozed_from = d.id)
  or exists (select 1 from live_activities n join deliveries nd on nd.id = n.delivery_id
              where n.device_id = a.device_id and nd.routine_id = d.routine_id and n.created_at > a.created_at))`

type Env = 'sandbox' | 'production'
const seconds = (d: Date) => Math.floor(d.getTime() / 1000)
const remove = (deps: LiveDeps, id: string) => deps.pool.query('delete from live_activities where id = $1', [id])

// 끝낼 카드를 끝내고 새 카드를 띄운다. 외부 데이터 API는 부르지 않는다.
export async function runCards(deps: LiveDeps, now: Date): Promise<void> {
  const ends = await deps.pool.query<{
    id: string; started: boolean; update_token: string | null; attempts: number; state: CardState; environment: Env
  }>(
    `update live_activities l set end_at = $2, attempts = l.attempts + 1 from devices dv
      where dv.id = l.device_id and l.id in (
        select a.id from ${JOINS} where ${DONE} and (a.end_at is null or a.end_at <= $1) limit ${BATCH} for update of a skip locked)
      returning l.id, l.started, l.update_token, l.attempts, l.state, dv.environment`,
    [now, new Date(now.getTime() + RETRY_MS)])
  for (const a of ends.rows) {
    // 토큰이 아직 없으면 행만 지운다. 나중에 토큰이 올라오면 404를 받은 앱이 카드를 끝낸다.
    if (a.started && a.update_token && a.attempts <= MAX_ATTEMPTS) {
      const r = await deps.apns.send(a.update_token, a.environment,
        { aps: { timestamp: seconds(now), event: 'end', 'content-state': a.state, 'dismissal-date': seconds(now) - 1 } },
        { live: true, priority: 10, expiration: new Date(now.getTime() + CARD_MS) })
      if (r.kind === 'retry') continue
      if (r.kind === 'fail') console.error('live: end failed', r.reason)
    }
    await remove(deps, a.id)
  }

  const starts = await deps.pool.query<{
    id: string; attempts: number; state: CardState; expires_at: Date; device_id: string; environment: Env; live_start_token: string | null
    delivery_id: string; routine_id: string; unit_key: string | null; title: string; body: string; button_label: string
    has_data: boolean; name: string; emoji: string
  }>(
    `update live_activities l set next_at = $2, attempts = l.attempts + 1
       from deliveries dl join routines rt on rt.id = dl.routine_id, devices dv
      where dl.id = l.delivery_id and dv.id = l.device_id and l.id in (
        select a.id from ${JOINS} where not a.started and a.next_at <= $1 and not ${DONE} limit ${BATCH} for update of a skip locked)
      returning l.id, l.attempts, l.state, l.expires_at, l.device_id, dv.environment, dv.live_start_token,
        dl.id as delivery_id, dl.routine_id, dl.unit_key, dl.title, dl.body, dl.button_label, dl.data_values is not null as has_data,
        rt.name, rt.emoji`,
    [now, new Date(now.getTime() + RETRY_MS)])
  for (const a of starts.rows) {
    if (!a.live_start_token) { await remove(deps, a.id); continue }
    const r = await deps.apns.send(a.live_start_token, a.environment, startPayload(a, now),
      { live: true, priority: 10, expiration: a.expires_at })
    if (r.kind === 'ok') {
      await deps.pool.query('update live_activities set started = true, attempts = 0 where id = $1', [a.id])
      continue
    }
    if (r.kind === 'retry' && a.attempts < MAX_ATTEMPTS) continue
    if (r.kind === 'invalid-token') {
      await deps.pool.query('update devices set live_start_token = null where id = $1 and live_start_token = $2', [a.device_id, a.live_start_token])
    } else console.error('live: start failed', r.reason)
    await remove(deps, a.id)
  }
}

function startPayload(a: {
  state: CardState; expires_at: Date; delivery_id: string; routine_id: string; unit_key: string | null
  title: string; body: string; button_label: string; has_data: boolean; name: string; emoji: string
}, now: Date): object {
  // 제목과 글이 카드와 alert에 두 번씩 들어가므로 함께 줄인다.
  return fit((title, text) => ({
    aps: {
      timestamp: seconds(now), event: 'start',
      'attributes-type': 'RoutineActivityAttributes',
      attributes: {
        deliveryId: a.delivery_id, routineId: a.routine_id, unitKey: a.unit_key, hasData: a.has_data,
        emoji: a.emoji, title, buttonLabel: a.button_label, expiresAt: seconds(a.expires_at),
      },
      'content-state': { ...a.state, text },
      'input-push-token': 1,
      // alert는 필수다. 소리는 일반 알림이 내므로 넣지 않는다.
      alert: { title, body: text },
    },
  }), heading(a.name, a.title), a.state.text)
}

type Due = {
  id: string; update_token: string; state: CardState; source: SourceId; inputs: Inputs
  sent_at: Date | null; urgent_sent: boolean; environment: Env; time_zone: string | null
}

// 버스·지하철 카드의 도착 정보를 갱신한다. 느린 외부 API가 시작·종료를 막지 않게 runCards와 따로 돈다.
export async function runUpdates(deps: LiveDeps, now: Date): Promise<void> {
  const sources = enabledSources(deps.data).filter((s) => isTransit(s.id) && deps.live.sources.includes(s.id))
  if (!sources.length) return
  const { rows } = await deps.pool.query<Due>(
    `update live_activities l set next_at = $2 from deliveries dl join routines rt on rt.id = dl.routine_id, devices dv
      where dl.id = l.delivery_id and dv.id = l.device_id and l.id in (
        select id from live_activities where started and update_token is not null and source = any($3) and next_at <= $1
           and expires_at > $1 order by next_at limit ${BATCH} for update skip locked)
      returning l.id, l.update_token, l.state, l.source, l.inputs, l.sent_at, l.urgent_sent, dv.environment, rt.time_zone`,
    [now, new Date(now.getTime() + UPDATE_MS), sources.map((s) => s.id)])
  const groups = new Map<string, Due[]>()
  for (const r of rows) {
    const key = `${r.source}?${inputKey(r.inputs)}`
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  const queue = [...groups.values()]
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    for (let cards = queue.shift(); cards; cards = queue.shift()) {
      const { inputs, source } = cards[0]!
      const got = await currentValues(deps, sources.find((s) => s.id === source)!, inputs, now)
      if (got === 'error') continue // 보내지 않으면 stale-date가 지나 앱이 숫자를 감춘다
      for (const card of cards) await sendUpdate(deps, card, got, now)
    }
  }))
}

type Current = { values: Fetched | null; at: Date }

// 60초 안에 받은 캐시가 있으면 쓰고, 없으면 하루 상한 안에서 받는다.
// 일반 알림의 실패 기록(failed_at)에는 손대지 않는다.
async function currentValues(deps: LiveDeps, source: Source, inputs: Inputs, now: Date): Promise<Current | 'capped' | 'error'> {
  const cached = await readCache(deps.pool, source.id, inputs)
  if (cached && now.getTime() - cached.fetchedAt.getTime() < source.ttlMs) return { values: cached.values, at: cached.fetchedAt }
  const provider = source.id === 'subway' ? 'subway' : inputs.stop?.startsWith('G') ? 'gyeonggiBus' : 'seoulBus'
  const day = DateTime.fromJSDate(now, { zone: 'Asia/Seoul' }).toISODate()
  const allowed = await deps.pool.query(
    `insert into live_api_calls (provider, day, n) select $1, $2, 1 where $3 > 0
     on conflict (provider, day) do update set n = live_api_calls.n + 1 where live_api_calls.n < $3 returning n`,
    [provider, day, deps.live.limits[provider]])
  if (!allowed.rowCount) return 'capped'
  try {
    const values = await fetchValues(deps.pool, deps.data, source, inputs, now)
    if (values) await saveValues(deps.pool, source.id, inputs, values, now)
    return { values, at: now }
  } catch {
    return 'error'
  }
}

async function sendUpdate(deps: LiveDeps, card: Due, got: Current | 'capped', now: Date): Promise<void> {
  let state: CardState
  let staleAt: Date | null = null
  let urgent = false
  if (got === 'capped') {
    // 더 갱신하지 않으므로 마지막으로 받은 값을 시각과 함께 못 박는다.
    await deps.pool.query('update live_activities set source = null where id = $1', [card.id])
    const last = card.state.live ? await readCache(deps.pool, card.source, card.inputs) : null
    if (typeof last?.values.next !== 'number') return
    state = fixedState(last.values.next, last.fetchedAt, card.time_zone)
  } else {
    state = liveState(got.values, got.at, card.time_zone)
    const same = card.state.live && card.state.text === state.text
    if (same && card.sent_at && now.getTime() - card.sent_at.getTime() < RESEND_MS) return
    staleAt = new Date(got.at.getTime() + STALE_MS)
    urgent = !card.urgent_sent && typeof got.values?.next === 'number' && got.values.next <= 3
  }
  const r = await deps.apns.send(card.update_token, card.environment, {
    aps: {
      timestamp: seconds(now), event: 'update', 'content-state': state,
      ...(staleAt ? { 'stale-date': seconds(staleAt) } : {}),
    },
  }, { live: true, priority: urgent ? 10 : 5, expiration: staleAt ?? new Date(now.getTime() + TRANSIT_CARD_MS) })
  if (r.kind === 'ok') {
    await deps.pool.query('update live_activities set state = $2, sent_at = $3, urgent_sent = urgent_sent or $4 where id = $1',
      [card.id, JSON.stringify(state), now, urgent])
  } else if (r.kind === 'retry') {
    await deps.pool.query('update live_activities set next_at = $2 where id = $1', [card.id, new Date(now.getTime() + RETRY_MS)])
  } else if (r.kind === 'invalid-token') {
    await deps.pool.query('update live_activities set update_token = null where id = $1 and update_token = $2', [card.id, card.update_token])
  } else console.error('live: update failed', r.reason)
}

// 시작·종료와 갱신을 서로 막지 않는 두 루프로 돌린다.
export function startLive(deps: LiveDeps, intervalMs = 3000): { stop(): Promise<void> } {
  let stopping = false
  const wakes = new Set<() => void>()
  const loop = async (name: string, run: (deps: LiveDeps, now: Date) => Promise<void>) => {
    while (!stopping) {
      try {
        await run(deps, new Date())
      } catch (err) {
        console.error(`live: ${name} failed`, err instanceof Error ? err.message : 'unknown')
      }
      if (stopping) break
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, intervalMs)
        function done() { clearTimeout(timer); wakes.delete(done); resolve() }
        wakes.add(done)
      })
    }
  }
  const loops = [loop('cards', runCards), loop('updates', runUpdates)]
  return {
    async stop() {
      stopping = true
      for (const w of [...wakes]) w()
      await Promise.all(loops)
    },
  }
}
