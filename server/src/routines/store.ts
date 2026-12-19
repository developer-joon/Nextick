import type { PoolClient } from 'pg'
import { planUnits, splitByNow, type ScheduleInput } from './schedule.js'

export type StartOptions = {
  baseDate?: string
  startDate?: string
  notifyMinutes: number
  timeZone: string
  perDay?: number
  sendMode?: 'each' | 'bundle'
}

export class TemplateNotFound extends Error {}

export type RoutineRow = {
  user_id: string; name: string; button_label: string; kind: ScheduleInput['kind']
  base_date_text: string | null; start_date_text: string | null; notify_minutes: number; time_zone: string
  cycle_unit: 'day' | 'week' | 'month' | null; cycle_interval: number | null; cycle_count: number | null
  cycle_title: string | null; cycle_body: string | null
  list_per_day: number | null; list_send_mode: 'each' | 'bundle' | null; list_spacing_minutes: number
}

export async function createRoutineFromTemplate(
  c: PoolClient, userId: string, templateId: string, opts: StartOptions, now: Date,
): Promise<string> {
  const t = (await c.query(
    `select * from templates where id = $1 and hidden_at is null for update`, [templateId])).rows[0]
  if (!t) throw new TemplateNotFound()
  const { rows } = await c.query(
    `insert into routines (user_id, name, emoji, category_id, kind, button_label, date_label, template_id,
       base_date, start_date, notify_minutes, time_zone, cycle_unit, cycle_interval, cycle_count,
       cycle_title, cycle_body, list_per_day, list_send_mode, status)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,'active') returning id`,
    [userId, t.name, t.emoji, t.category_id, t.kind, t.button_label, t.date_label, t.id,
      t.kind === 'date' ? opts.baseDate : null, t.kind === 'date' ? null : opts.startDate,
      opts.notifyMinutes, opts.timeZone, t.cycle_unit, t.cycle_interval, t.cycle_count,
      t.cycle_title, t.cycle_body,
      t.kind === 'list' ? (opts.perDay ?? t.list_per_day) : t.list_per_day,
      t.kind === 'list' ? (opts.sendMode ?? t.list_send_mode) : t.list_send_mode])
  const routineId: string = rows[0].id
  await c.query(
    `insert into routine_items (routine_id, position, title, body, button_label, offset_days)
     select $1, position, title, body, button_label, offset_days from template_items where template_id = $2`,
    [routineId, templateId])
  await c.query('update templates set downloads = downloads + 1 where id = $1', [templateId])
  await rescheduleRoutine(c, routineId, now)
  return routineId
}

export type ItemRow = { id: string; position: number; title: string; body: string; button_label: string | null; offset_days: number | null }

export function buildScheduleInput(r: RoutineRow, items: ItemRow[]): ScheduleInput {
  return {
    kind: r.kind, routineName: r.name, buttonLabel: r.button_label, timeZone: r.time_zone,
    notifyMinutes: r.notify_minutes,
    baseDate: r.base_date_text ?? undefined, startDate: r.start_date_text ?? undefined,
    items: items.map((i) => ({
      key: i.id, position: i.position, title: i.title, body: i.body,
      buttonLabel: i.button_label, offsetDays: i.offset_days,
    })),
    cycle: r.kind === 'cycle'
      ? { unit: r.cycle_unit!, interval: r.cycle_interval!, count: r.cycle_count!, title: r.cycle_title ?? '', body: r.cycle_body ?? '' }
      : undefined,
    list: r.kind === 'list'
      ? { perDay: r.list_per_day!, sendMode: r.list_send_mode!, spacingMinutes: r.list_spacing_minutes }
      : undefined,
  }
}

export async function rescheduleRoutine(c: PoolClient, routineId: string, now: Date): Promise<void> {
  const r = (await c.query<RoutineRow>(
    `select *, base_date::text as base_date_text, start_date::text as start_date_text from routines where id = $1 for update`,
    [routineId])).rows[0]
  if (!r) return
  const items = (await c.query(
    `select id, position, title, body, button_label, offset_days from routine_items
     where routine_id = $1 order by position`, [routineId])).rows
  const byPosition = new Map<number, string>(items.map((i) => [i.position, i.id]))

  const input = buildScheduleInput(r, items)
  const { future } = splitByNow(planUnits(input), now)

  const kept = (await c.query<{ unit_key: string }>(
    `select distinct d.unit_key from deliveries d
     where d.routine_id = $1 and d.unit_key is not null
       and (d.status in ('sent','expired','failed')
            or exists (select 1 from completions k where k.delivery_id = d.id))`, [routineId])).rows.map((x) => x.unit_key)
  await c.query(
    `delete from deliveries d
     where d.routine_id = $1 and d.status = 'pending' and d.snoozed_from is null and d.send_at > $3
       and not exists (select 1 from completions k where k.delivery_id = d.id)
       and (d.unit_key is null or d.unit_key <> all($2::text[]))`, [routineId, kept, now])

  const have = new Set((await c.query<{ unit_key: string }>(
    'select distinct unit_key from deliveries where routine_id = $1 and unit_key is not null', [routineId]))
    .rows.map((x) => x.unit_key))
  for (const u of future) {
    if (have.has(u.unitKey)) continue
    await c.query(
      `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at, unit_key, item_ids)
       values ($1,$2,$3,$4,$5,$6,$6,$7,$8)`,
      [routineId, r.user_id, u.title, u.body, u.buttonLabel, u.sendAt, u.unitKey,
        u.itemPositions.map((p) => byPosition.get(p)!)])
  }
}
