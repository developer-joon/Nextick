import { DateTime } from 'luxon'
import type { Pool, PoolClient } from 'pg'
import { SOURCES } from '../data/registry.js'
import { describeInputs, type Workflow } from '../data/workflow.js'
import { planUnits, type Unit } from './schedule.js'
import { buildScheduleInput, excludedItemIds, rowsBeforeStart, type ItemRow, type RoutineRow } from './store.js'

type Q = Pool | PoolClient
type Row = RoutineRow & {
  id: string; emoji: string; date_label: string | null; status: string; category_id: string | null
  finished_at: Date | null; deleted_at: Date | null; updated_at: Date; workflow: Workflow | null
  sender: Sender; sound: string | null; live: boolean
}
// 연결로 받은 알림이면 보낸 사람. 일반 루틴은 null.
type Sender = { id: string; nickname: string | null } | null
type Item = ItemRow & { workflow: Workflow | null }
type Delivery = {
  id: string; routine_id: string; unit_key: string | null; status: string; title: string
  body: string; button_label: string; item_ids: string[]; snoozed_from: string | null; send_at: Date; completed_at: Date | null
}

export type UnitState = 'done' | 'upcoming' | 'missed' | 'past' | 'skipped'
export type UnitView = {
  unitKey: string; title: string; body: string; buttonLabel: string; offsetDays: number | null
  sendAt: string | null; state: UnitState; deliveryId: string | null; completedAt: string | null
  hasData: boolean; conditional: boolean
}
type Progress = { done: number; total: number }
export type RoutineSummary = {
  id: string; name: string; emoji: string; kind: 'date' | 'cycle' | 'list'; status: string
  dateLabel: string | null; baseDate: string | null
  next: { title: string; sendAt: string } | null
  ddays: number | null; progress: Progress; streak: number | null; sender: Sender
}

const iso = (d: Date | null) => (d ? d.toISOString() : null)

async function load(q: Q, where: string, params: unknown[]) {
  const routines = (await q.query<Row>(
    `select *, base_date::text as base_date_text, start_date::text as start_date_text,
            (select json_build_object('id', s.id, 'nickname', s.nickname) from users s where s.id = routines.sender_id) as sender
     from routines where kind <> 'test' and ${where}`, params)).rows
  const ids = routines.map((r) => r.id)
  const items = new Map<string, Item[]>()
  const deliveries = new Map<string, Delivery[]>()
  if (ids.length) {
    for (const i of (await q.query<Item & { routine_id: string }>(
      `select routine_id, id, position, title, body, button_label, offset_days, workflow from routine_items
       where routine_id = any($1) order by position`, [ids])).rows)
      (items.get(i.routine_id) ?? items.set(i.routine_id, []).get(i.routine_id)!).push(i)
    for (const d of (await q.query<Delivery>(
      `select d.id, d.routine_id, d.unit_key, d.status, d.title, d.body, d.button_label, d.item_ids, d.snoozed_from, d.send_at, k.completed_at
       from deliveries d left join completions k on k.delivery_id = d.id
       where d.routine_id = any($1)`, [ids])).rows)
      (deliveries.get(d.routine_id) ?? deliveries.set(d.routine_id, []).get(d.routine_id)!).push(d)
  }
  return { routines, items, deliveries }
}

type Built = { row: Row; units: (UnitView & { at: Date })[]; progress: Progress; deliveries: Delivery[] }

function build(row: Row, items: Item[], deliveries: Delivery[]): Built {
  // 목록형 진행 중 수정 뒤에는 rescheduleRoutine과 같은 규칙으로 남은 항목만 계획하고,
  // start_date 전에 쓴 행은 그 행 그대로 단위로 보여 준다.
  const earlier = new Map<string, Unit>()
  for (const d of rowsBeforeStart(row, deliveries).sort((a, b) => +a.send_at - +b.send_at))
    if (d.unit_key && !earlier.has(d.unit_key))
      earlier.set(d.unit_key, { unitKey: d.unit_key, itemPositions: [], title: d.title, body: d.body, buttonLabel: d.button_label, sendAt: d.send_at })
  const planned = [...earlier.values(), ...planUnits(buildScheduleInput(row, items, excludedItemIds(row, deliveries)))]
  const offsetByPos = new Map(items.map((i) => [i.position, i.offset_days]))
  const workflowByPos = new Map(items.map((i) => [i.position, i.workflow]))
  const byKey = new Map<string, Delivery[]>()
  for (const d of deliveries) if (d.unit_key) (byKey.get(d.unit_key) ?? byKey.set(d.unit_key, []).get(d.unit_key)!).push(d)

  const units = planned.map((u) => {
    const rows = byKey.get(u.unitKey) ?? []
    const newest = (a: Delivery, b: Delivery) => +b.send_at - +a.send_at || (a.id < b.id ? 1 : -1)
    // 건너뛴 행은 취소처럼 live에서 뺀다(달성률·끝내기에 들어가지 않는다).
    const live = rows.filter((d) => d.status !== 'cancelled' && d.status !== 'skipped').sort(newest)
    const last = [...rows].sort(newest)[0]
    const skipped = !live.length && last?.status === 'skipped' ? last : null
    const done = rows.find((d) => d.completed_at)
    const state: UnitState = done ? 'done'
      : live.some((d) => d.status === 'pending') ? 'upcoming'
      : live.length ? 'missed' : skipped ? 'skipped' : 'past'
    const latest = live[0] ?? skipped
    const w = row.kind === 'cycle' ? row.workflow : row.kind === 'date' ? workflowByPos.get(u.itemPositions[0]!) ?? null : null
    return {
      unitKey: u.unitKey, title: u.title, body: u.body, buttonLabel: u.buttonLabel,
      offsetDays: row.kind === 'date' ? offsetByPos.get(u.itemPositions[0]!) ?? null : null,
      sendAt: iso(latest?.send_at ?? null), state, deliveryId: latest?.id ?? null,
      completedAt: iso(done?.completed_at ?? null), at: latest?.send_at ?? u.sendAt,
      hasData: w !== null, conditional: w?.condition?.enabled ?? false,
      hasLive: live.length > 0,
    }
  })
  const progress = { done: units.filter((u) => u.state === 'done').length, total: units.filter((u) => u.hasLive || u.state === 'done').length }
  return { row, units: units.map(({ hasLive: _h, ...u }) => u), progress, deliveries }
}

async function streakOf(q: Q, b: Built, now: Date): Promise<number> {
  const zone = b.row.time_zone
  const { rows } = await q.query<{ day: string }>(
    `select distinct to_char(k.completed_at at time zone $2, 'YYYY-MM-DD') as day
     from completions k join deliveries d on d.id = k.delivery_id where d.routine_id = $1`, [b.row.id, zone])
  const days = new Set(rows.map((r) => r.day))
  let day = DateTime.fromJSDate(now, { zone }).startOf('day')
  if (!days.has(day.toISODate()!)) day = day.minus({ days: 1 })
  let n = 0
  while (days.has(day.toISODate()!)) { n++; day = day.minus({ days: 1 }) }
  return n
}

async function summarize(q: Q, b: Built, now: Date): Promise<RoutineSummary> {
  const r = b.row
  const pending = b.deliveries.filter((d) => d.status === 'pending').sort((a, c) => +a.send_at - +c.send_at)[0]
  const today = DateTime.fromJSDate(now, { zone: r.time_zone }).startOf('day')
  return {
    id: r.id, name: r.name, emoji: r.emoji, kind: r.kind, status: r.status,
    dateLabel: r.date_label, baseDate: r.base_date_text,
    next: pending ? { title: pending.title, sendAt: pending.send_at.toISOString() } : null,
    ddays: r.kind === 'date'
      ? Math.round(DateTime.fromISO(r.base_date_text!, { zone: r.time_zone }).startOf('day').diff(today, 'days').days) : null,
    progress: b.progress,
    streak: r.kind === 'list' ? await streakOf(q, b, now) : null,
    sender: r.sender,
  }
}

const buildAll = (l: Awaited<ReturnType<typeof load>>) =>
  l.routines.map((r) => build(r, l.items.get(r.id) ?? [], l.deliveries.get(r.id) ?? []))

export async function listRoutines(q: Q, userId: string, now: Date): Promise<RoutineSummary[]> {
  const l = await load(q, `user_id = $1 and status = 'active'`, [userId])
  const out = await Promise.all(buildAll(l).map((b) => summarize(q, b, now)))
  const t = (s: RoutineSummary) => (s.next ? Date.parse(s.next.sendAt) : Infinity)
  return out.sort((a, b) => (t(a) === t(b) ? 0 : t(a) < t(b) ? -1 : 1))
}

export async function getRoutineDetail(q: Q, userId: string, id: string, now: Date) {
  const l = await load(q, `user_id = $1 and id = $2`, [userId, id])
  const b = buildAll(l)[0]
  if (!b) return null
  const r = b.row
  const m = r.notify_minutes
  return {
    ...(await summarize(q, b, now)),
    categoryId: r.category_id,
    startDate: r.start_date_text,
    notifyTime: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`,
    timeZone: r.time_zone, buttonLabel: r.button_label, sound: r.sound, live: r.live,
    cycle: r.kind === 'cycle'
      ? { unit: r.cycle_unit, interval: r.cycle_interval, count: r.cycle_count, title: r.cycle_title, body: r.cycle_body, weekdays: r.cycle_weekdays, skipHolidays: r.skip_holidays } : null,
    list: r.kind === 'list' ? { perDay: r.list_per_day, sendMode: r.list_send_mode, spacingMinutes: r.list_spacing_minutes } : null,
    units: b.units.map(({ at: _a, ...u }): UnitView => u),
    // 수정 화면용 원본 항목(위치 순). units의 title은 알림 제목이라 단계 이름으로 쓸 수 없다.
    items: (l.items.get(r.id) ?? []).map((i) => ({
      id: i.id, position: i.position, title: i.title, body: i.body, buttonLabel: i.button_label, offsetDays: i.offset_days,
    })),
    // ④ 편집용 워크플로우 설정. 주기형은 'cycle', 기준 날짜형은 단계 id.
    workflows: await Promise.all([
      ...(r.workflow ? [['cycle', r.workflow] as const] : []),
      ...(l.items.get(r.id) ?? []).filter((i) => i.workflow).map((i) => [i.id, i.workflow!] as const),
    ].map(async ([target, w]) => ({
      target, source: w.source, sourceName: SOURCES[w.source].name,
      inputs: await describeInputs(q, w),
      condition: w.condition && { ...w.condition, label: w.values.find((v) => v.key === w.condition!.key)?.label ?? '' },
    }))),
  }
}

export async function listHistory(q: Q, userId: string) {
  const l = await load(q,
    `user_id = $1 and (status in ('finished','stopped')
       or (status = 'deleted' and exists (select 1 from completions k join deliveries d on d.id = k.delivery_id
                                          where d.routine_id = routines.id)))`, [userId])
  return buildAll(l).map((b) => {
    const r = b.row
    const ended = r.status === 'stopped' ? r.updated_at : r.status === 'deleted' ? r.deleted_at : r.finished_at
    const { done, total } = b.progress
    return {
      id: r.id, name: r.name, emoji: r.emoji, kind: r.kind, status: r.status,
      endedAt: iso(ended ?? r.updated_at), progress: b.progress,
      rate: total === 0 ? null : Math.round((done * 100) / total),
    }
  }).sort((a, b) => (a.endedAt! < b.endedAt! ? 1 : a.endedAt! > b.endedAt! ? -1 : 0))
}

export async function listToday(q: Q, userId: string, timeZone: string, now: Date) {
  const l = await load(q, `user_id = $1 and status = 'active'`, [userId])
  const today = DateTime.fromJSDate(now, { zone: timeZone }).toISODate()
  return buildAll(l).flatMap((b) => b.units
    .filter((u) => DateTime.fromJSDate(u.at, { zone: timeZone }).toISODate() === today)
    .map((u) => ({
      routineId: b.row.id, routineName: b.row.name, emoji: b.row.emoji, sender: b.row.sender, unitKey: u.unitKey, title: u.title,
      buttonLabel: u.buttonLabel, sendAt: u.at.toISOString(), state: u.state, deliveryId: u.deliveryId, at: u.at,
    })))
    .sort((a, b) => +a.at - +b.at)
    .map(({ at: _a, ...u }) => u)
}

// 완료 판정용: 활성 루틴을 view와 같은 규칙으로 읽는다(진행률, 마지막 단위 시각, 대기 행).
export async function loadActiveProgress(q: Q) {
  const l = await load(q, `status = 'active'`, [])
  return buildAll(l).map((b) => ({
    routineId: b.row.id,
    progress: b.progress,
    lastAt: b.units.reduce<Date | null>((m, u) => (!m || u.at > m ? u.at : m), null),
    hasOpenPending: b.units.some((u) => u.state === 'upcoming'),
  }))
}
