import type { PoolClient } from 'pg'
import { DateTime } from 'luxon'
import { viewerFilter } from '../community/viewer.js'
import type { SourceId } from '../data/types.js'
import { fillPicks, pickInputs, tokensAllowed, validateInputs, validThreshold, type Workflow } from '../data/workflow.js'
import { isTransit } from '../push/live.js'
import { pickSound, type CustomSound, type SoundId } from '../push/sounds.js'
import { planUnits, splitByNow, type ScheduleInput } from './schedule.js'

export type StartOptions = {
  baseDate?: string
  startDate?: string
  notifyMinutes: number
  timeZone: string
  perDay?: number
  sendMode?: 'each' | 'bundle'
  // 워크플로우 대상('cycle' 또는 단계 위치) → 입력 이름 → 코드. 옛 앱은 보내지 않는다(undefined).
  dataInputs?: Record<string, Record<string, string>>
}

export class TemplateNotFound extends Error {}

// 시작할 때 워크플로우 입력이 모자라거나 잘못됐다. status·body 그대로 응답한다.
export class DataInputError extends Error {
  constructor(readonly status: 400 | 422, readonly body: Record<string, string>) { super(body.error) }
}

// 템플릿의 워크플로우(대상 → workflow)에 받은 입력을 채운다. 꺼진 소스, 빠진 입력, 선택지에 없는 코드는 DataInputError.
async function fillWorkflows(
  c: PoolClient, workflows: [string, Workflow][], dataInputs: StartOptions['dataInputs'], enabled: SourceId[],
): Promise<Record<string, Workflow>> {
  if (!workflows.length) return {}
  if (dataInputs === undefined) throw new DataInputError(422, { error: 'data_inputs_required' })
  if (workflows.some(([, w]) => !enabled.includes(w.source))) throw new DataInputError(422, { error: 'data_source_unavailable' })
  for (const [target, w] of workflows) {
    const given = dataInputs[target] ?? {}
    if (pickInputs(w).some((n) => given[n] === undefined)) throw new DataInputError(422, { error: 'data_inputs_required', target })
  }
  const out: Record<string, Workflow> = {}
  for (const [target, w] of workflows) {
    const given = dataInputs[target] ?? {}
    if (!(await validateInputs(c, w, given))) throw new DataInputError(400, { error: 'invalid_input' })
    out[target] = fillPicks(w, given)
  }
  return out
}

export type RoutineRow = {
  user_id: string; name: string; button_label: string; kind: ScheduleInput['kind']
  base_date_text: string | null; start_date_text: string | null; notify_minutes: number; time_zone: string
  cycle_unit: 'day' | 'week' | 'month' | null; cycle_interval: number | null; cycle_count: number | null
  cycle_title: string | null; cycle_body: string | null; cycle_weekdays: number[] | null; skip_holidays: boolean
  list_per_day: number | null; list_send_mode: 'each' | 'bundle' | null; list_spacing_minutes: number
}

export async function createRoutineFromTemplate(
  c: PoolClient, userId: string, templateId: string, opts: StartOptions, now: Date, enabled: SourceId[] = [],
): Promise<string> {
  const t = (await c.query(
    `select t.* from templates t where t.id = $1 and t.hidden_at is null and (t.published or t.author_id = $2)
     ${viewerFilter({ template: 't.id', author: 't.author_id' }, '$2')} for update of t`,
    [templateId, userId])).rows[0]
  if (!t) throw new TemplateNotFound()
  const itemWorkflows = (await c.query<{ position: number; workflow: Workflow }>(
    'select position, workflow from template_items where template_id = $1 and workflow is not null order by position',
    [templateId])).rows.map((i): [string, Workflow] => [String(i.position), i.workflow])
  const filled = await fillWorkflows(c, t.workflow ? [['cycle', t.workflow], ...itemWorkflows] : itemWorkflows, opts.dataInputs, enabled)
  const { rows } = await c.query(
    `insert into routines (user_id, name, emoji, category_id, kind, button_label, date_label, template_id,
       base_date, start_date, notify_minutes, time_zone, cycle_unit, cycle_interval, cycle_count,
       cycle_title, cycle_body, cycle_weekdays, skip_holidays, list_per_day, list_send_mode, list_format, list_columns, workflow, sound, live, status)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,'active') returning id`,
    [userId, t.name, t.emoji, t.category_id, t.kind, t.button_label, t.date_label, t.id,
      t.kind === 'date' ? opts.baseDate : null, t.kind === 'date' ? null : opts.startDate,
      opts.notifyMinutes, opts.timeZone, t.cycle_unit, t.cycle_interval, t.cycle_count,
      t.cycle_title, t.cycle_body, t.cycle_weekdays, t.skip_holidays,
      t.kind === 'list' ? (opts.perDay ?? t.list_per_day) : t.list_per_day,
      t.kind === 'list' ? (opts.sendMode ?? t.list_send_mode) : t.list_send_mode,
      t.list_format, t.list_columns, filled.cycle ?? null, await pickSound(c, userId),
      Object.values(filled).some((w) => isTransit(w.source))]) // 버스·지하철이면 실시간 현황을 켜고 시작한다
  const routineId: string = rows[0].id
  // 단계의 workflow는 위치로 찾은 채운 workflow다.
  await c.query(
    `insert into routine_items (routine_id, position, title, body, button_label, offset_days, fields, workflow)
     select $1, position, title, body, button_label, offset_days, fields, ($3::jsonb)->(position::text)
     from template_items where template_id = $2`,
    [routineId, templateId, JSON.stringify(filled)])
  if (t.author_id !== userId) await c.query('update templates set downloads = downloads + 1 where id = $1', [templateId])
  await rescheduleRoutine(c, routineId, now)
  return routineId
}

export type ItemRow = { id: string; position: number; title: string; body: string; button_label: string | null; offset_days: number | null }

// exclude: 목록형에서 이미 쓴 항목(routine_items.id). 시작·다시 하기 경로에서는 비어 있다.
export function buildScheduleInput(r: RoutineRow, items: ItemRow[], exclude: Set<string> = new Set()): ScheduleInput {
  if (r.kind === 'list') items = items.filter((i) => !exclude.has(i.id))
  return {
    kind: r.kind, routineName: r.name, buttonLabel: r.button_label, timeZone: r.time_zone,
    notifyMinutes: r.notify_minutes,
    baseDate: r.base_date_text ?? undefined, startDate: r.start_date_text ?? undefined,
    items: items.map((i) => ({
      key: i.id, position: i.position, title: i.title, body: i.body,
      buttonLabel: i.button_label, offsetDays: i.offset_days,
    })),
    cycle: r.kind === 'cycle'
      ? { unit: r.cycle_unit!, interval: r.cycle_interval!, count: r.cycle_count!, title: r.cycle_title ?? '', body: r.cycle_body ?? '', weekdays: r.cycle_weekdays }
      : undefined,
    list: r.kind === 'list'
      ? { perDay: r.list_per_day!, sendMode: r.list_send_mode!, spacingMinutes: r.list_spacing_minutes }
      : undefined,
  }
}

export type PlanRow = {
  item_ids: string[]; status: string; send_at: Date; completed_at: Date | null; snoozed_from: string | null
}

// 쓴 행: 이미 보냈거나(발송·만료·실패·완료) 아직 보낼 행(지난 대기 행·미루기 행).
// 미래의 일반 대기 행은 다시 계획할 때 지우고 새로 만들므로 쓴 행이 아니다.
// now 없이(view) 부르면 대기 행을 모두 쓴 행으로 본다. 재계획 뒤 start_date 전 날짜에는 미래 일반 대기 행이 남지 않는다.
function isUsed(d: PlanRow, now?: Date): boolean {
  if (d.completed_at || ['sent', 'expired', 'failed'].includes(d.status)) return true
  return d.status === 'pending' && (!now || d.send_at <= now || d.snoozed_from !== null)
}

const localDate = (d: PlanRow, zone: string) => DateTime.fromJSDate(d.send_at, { zone }).toISODate()!

// 목록형을 진행 중에 다시 계획하면 start_date가 쓴 행들의 날짜 뒤로 옮겨진다(editRoutine).
// 그래서 start_date 전 현지 날짜의 쓴 행이 새 계획 밖으로 빠진 단위이고, 그 항목은 계획에서 뺀다.
// rescheduleRoutine과 view가 같은 규칙으로 계획하도록 둘 다 이 함수를 쓴다.
export function rowsBeforeStart<T extends PlanRow>(r: RoutineRow, rows: T[], now?: Date): T[] {
  if (r.kind !== 'list' || !r.start_date_text) return []
  return rows.filter((d) => isUsed(d, now) && localDate(d, r.time_zone) < r.start_date_text!)
}

export const excludedItemIds = (r: RoutineRow, rows: PlanRow[], now?: Date): Set<string> =>
  new Set(rowsBeforeStart(r, rows, now).flatMap((d) => d.item_ids))

const loadPlanRows = async (c: PoolClient, routineId: string) => (await c.query<PlanRow>(
  `select d.item_ids, d.status, d.send_at, d.snoozed_from, k.completed_at
   from deliveries d left join completions k on k.delivery_id = d.id where d.routine_id = $1`, [routineId])).rows

export async function rescheduleRoutine(c: PoolClient, routineId: string, now: Date): Promise<void> {
  const r = (await c.query<RoutineRow>(
    `select *, base_date::text as base_date_text, start_date::text as start_date_text from routines where id = $1 for update`,
    [routineId])).rows[0]
  if (!r) return
  const items = (await c.query(
    `select id, position, title, body, button_label, offset_days from routine_items
     where routine_id = $1 order by position`, [routineId])).rows
  const byPosition = new Map<number, string>(items.map((i) => [i.position, i.id]))

  const input = buildScheduleInput(r, items, excludedItemIds(r, await loadPlanRows(c, routineId), now))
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

export class InvalidEdit extends Error {}

export type EditPatch = {
  name?: string; emoji?: string; buttonLabel?: string
  sound?: SoundId | CustomSound | null // null이면 기본음
  live?: boolean // 실시간 현황 보기
  baseDate?: string; startDate?: string; notifyMinutes?: number; timeZone?: string
  items?: { id?: string; title: string; body?: string; offsetDays: number; buttonLabel?: string | null }[]
  cycle?: { unit?: 'day' | 'week' | 'month'; interval?: number; count?: number; title?: string; body?: string; weekdays?: number[] | null; skipHolidays?: boolean }
  list?: { perDay?: number; sendMode?: 'each' | 'bundle' }
  // target: 'cycle' 또는 routine_items.id. 받는 사람이 고르는 입력, 조건 기준값, 조건 켜기·끄기만 바꾼다.
  workflows?: { target: string; inputs?: Record<string, string>; threshold?: number; conditionEnabled?: boolean }[]
}

export type EditResult = 'ok' | 'not_found' | 'not_active'

export async function editRoutine(
  c: PoolClient, userId: string, routineId: string, p: EditPatch, now: Date,
): Promise<EditResult> {
  const r = (await c.query<{ kind: string; status: string }>(
    "select kind, status from routines where id = $1 and user_id = $2 and kind <> 'test' for update", [routineId, userId])).rows[0]
  if (!r || r.status === 'deleted') return 'not_found'
  if (r.status !== 'active') return 'not_active'
  if (p.baseDate !== undefined && r.kind !== 'date') throw new InvalidEdit()
  if (p.startDate !== undefined && r.kind === 'date') throw new InvalidEdit()
  if (p.items !== undefined && r.kind !== 'date') throw new InvalidEdit()
  if (p.cycle !== undefined && r.kind !== 'cycle') throw new InvalidEdit()
  if (p.list !== undefined && r.kind !== 'list') throw new InvalidEdit()

  const sets: string[] = []
  const vals: unknown[] = []
  const set = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`) }
  if (p.name !== undefined) set('name', p.name)
  if (p.emoji !== undefined) set('emoji', p.emoji)
  if (p.buttonLabel !== undefined) set('button_label', p.buttonLabel)
  if (p.sound !== undefined) set('sound', p.sound)
  if (p.live !== undefined) set('live', p.live)
  if (p.baseDate !== undefined) set('base_date', p.baseDate)
  if (p.startDate !== undefined) set('start_date', p.startDate)
  if (p.notifyMinutes !== undefined) set('notify_minutes', p.notifyMinutes)
  if (p.timeZone !== undefined) set('time_zone', p.timeZone)
  if (p.cycle) {
    // 바꾼 제목·본문의 {{이름}}은 루틴 워크플로우의 값 이름과 회차만 쓸 수 있다.
    const texts = [p.cycle.title, p.cycle.body].filter((x): x is string => x !== undefined)
    if (texts.length) {
      const w = (await c.query<{ workflow: Workflow | null }>('select workflow from routines where id = $1', [routineId])).rows[0]!.workflow
      if (!tokensAllowed(texts, w?.values.map((v) => v.label) ?? [], true)) throw new InvalidEdit()
    }
    if (p.cycle.unit !== undefined) set('cycle_unit', p.cycle.unit)
    if (p.cycle.interval !== undefined) set('cycle_interval', p.cycle.interval)
    if (p.cycle.count !== undefined) set('cycle_count', p.cycle.count)
    if (p.cycle.title !== undefined) set('cycle_title', p.cycle.title)
    if (p.cycle.body !== undefined) set('cycle_body', p.cycle.body)
    // 요일은 주 단위일 때만 둘 수 있다. 단위를 week 밖으로 바꾸면 요일은 지운다.
    const unit = p.cycle.unit ?? (await c.query<{ u: string }>('select cycle_unit as u from routines where id = $1', [routineId])).rows[0]!.u
    if (p.cycle.weekdays !== undefined) {
      if (p.cycle.weekdays !== null && unit !== 'week') throw new InvalidEdit()
      set('cycle_weekdays', p.cycle.weekdays)
    } else if (unit !== 'week') set('cycle_weekdays', null)
    if (p.cycle.skipHolidays !== undefined) set('skip_holidays', p.cycle.skipHolidays)
  }
  if (p.list) {
    if (p.list.perDay !== undefined) set('list_per_day', p.list.perDay)
    if (p.list.sendMode !== undefined) set('list_send_mode', p.list.sendMode)
  }
  set('updated_at', now)
  vals.push(routineId)
  await c.query(`update routines set ${sets.join(', ')} where id = $${vals.length}`, vals)

  let removed: { id: string }[] = []
  if (p.items) {
    const own = new Map((await c.query<{ id: string; workflow: Workflow | null }>(
      'select id, workflow from routine_items where routine_id = $1', [routineId])).rows.map((x) => [x.id, x.workflow]))
    const ids = p.items.map((i) => i.id).filter((x): x is string => x !== undefined)
    if (ids.some((x) => !own.has(x)) || new Set(ids).size !== ids.length) throw new InvalidEdit()
    // 문구의 {{이름}}은 그 단계 워크플로우의 값 이름만 쓸 수 있다. 새 단계에는 워크플로우가 없다.
    for (const it of p.items) {
      const w = it.id ? own.get(it.id) : null
      if (!tokensAllowed([it.title, it.body ?? ''], w?.values.map((v) => v.label) ?? [], false)) throw new InvalidEdit()
    }
    // 삭제된 항목의 deliveries는 item_ids가 FK가 아니라서 그대로 남는다.
    removed = (await c.query<{ id: string }>(
      'delete from routine_items where routine_id = $1 and id <> all($2::uuid[]) returning id', [routineId, ids])).rows
    for (const [position, it] of p.items.entries()) {
      if (it.id) {
        await c.query(
          `update routine_items set position = $1, title = $2, body = $3, button_label = $4, offset_days = $5 where id = $6`,
          [position, it.title, it.body ?? '', it.buttonLabel ?? null, it.offsetDays, it.id])
      } else {
        await c.query(
          `insert into routine_items (routine_id, position, title, body, button_label, offset_days) values ($1,$2,$3,$4,$5,$6)`,
          [routineId, position, it.title, it.body ?? '', it.buttonLabel ?? null, it.offsetDays])
      }
    }
  }

  for (const x of p.workflows ?? []) await editWorkflow(c, routineId, x)

  // 소리·실시간 현황·워크플로우 설정은 발송 때 읽으므로 다시 계획하지 않는다.
  const replan = Object.keys(p).some((k) => k !== 'emoji' && k !== 'sound' && k !== 'live' && k !== 'workflows')
  if (replan && r.kind === 'list') {
    // 쓴 행이 있으면 남은 항목만 다시 계획한다. 시작일은 쓴 행의 마지막 현지 날짜 다음 날 이후로,
    // patch에 없으면 그중 알림 시각이 아직 오지 않은 가장 이른 날로 정한다(묶음 날짜 키 충돌 방지).
    const x = (await c.query<{ start: string; m: number; zone: string }>(
      `select start_date::text as start, notify_minutes as m, time_zone as zone from routines where id = $1`,
      [routineId])).rows[0]!
    const last = (await loadPlanRows(c, routineId)).filter((d) => isUsed(d, now))
      .reduce<string | null>((m, d) => { const l = localDate(d, x.zone); return !m || l > m ? l : m }, null)
    if (last) {
      const after = DateTime.fromISO(last).plus({ days: 1 }).toISODate()!
      const today = DateTime.fromJSDate(now, { zone: x.zone }).startOf('day')
      const first = p.startDate !== undefined ? x.start
        : (today.set({ hour: Math.floor(x.m / 60), minute: x.m % 60 }) > DateTime.fromJSDate(now) ? today : today.plus({ days: 1 })).toISODate()!
      await c.query('update routines set start_date = $1 where id = $2', [first > after ? first : after, routineId])
    }
  }
  if (replan) await rescheduleRoutine(c, routineId, now)
  // 지난 대기 행·미루기 행은 rescheduleRoutine이 일부러 남기므로 여기서 취소한다.
  if (removed.length) {
    await c.query(
      `update deliveries d set status = 'cancelled'
       where d.routine_id = $1 and d.status = 'pending' and d.unit_key = any($2::text[])
         and not exists (select 1 from completions k where k.delivery_id = d.id)`,
      [routineId, removed.map((x) => `item:${x.id}`)])
  }
  return 'ok'
}

async function editWorkflow(c: PoolClient, routineId: string, x: NonNullable<EditPatch['workflows']>[number]): Promise<void> {
  const cycle = x.target === 'cycle'
  const w = (await c.query<{ workflow: Workflow | null }>(
    cycle ? 'select workflow from routines where id = $1' : 'select workflow from routine_items where routine_id = $1 and id = $2',
    cycle ? [routineId] : [routineId, x.target])).rows[0]?.workflow
  if (!w) throw new InvalidEdit()
  if (x.inputs) {
    if (Object.keys(x.inputs).some((n) => !Object.hasOwn(w.inputs, n) || w.inputs[n]!.mode !== 'pick')) throw new InvalidEdit()
    if (!(await validateInputs(c, w, x.inputs))) throw new InvalidEdit()
    for (const [n, v] of Object.entries(x.inputs)) w.inputs[n] = { mode: 'pick', value: v }
  }
  if (x.threshold !== undefined || x.conditionEnabled !== undefined) {
    if (!w.condition) throw new InvalidEdit()
    if (x.threshold !== undefined) {
      if (!validThreshold(w.source, w.condition.key, x.threshold)) throw new InvalidEdit()
      w.condition.threshold = x.threshold
    }
    if (x.conditionEnabled !== undefined) w.condition.enabled = x.conditionEnabled
  }
  await c.query(
    cycle ? 'update routines set workflow = $2 where id = $1' : 'update routine_items set workflow = $3 where routine_id = $1 and id = $2',
    cycle ? [routineId, w] : [routineId, x.target, w])
}

export async function deleteRoutine(c: PoolClient, userId: string, routineId: string, now: Date): Promise<boolean> {
  const { rowCount } = await c.query(
    `update routines set status = 'deleted', deleted_at = $3, updated_at = $3
     where id = $1 and user_id = $2 and status <> 'deleted'`, [routineId, userId, now])
  if (!rowCount) return false
  await c.query(`update deliveries set status = 'cancelled' where routine_id = $1 and status = 'pending'`, [routineId])
  return true
}

export class TemplateHidden extends Error {}

// 이 루틴의 현재 내용을 새 활성 루틴으로 복사한다. 템플릿 다운로드 수는 올리지 않는다.
// 원본 템플릿이 운영 정책으로 숨겨졌으면 TemplateHidden. 원본이 지워졌으면(template_id null) 된다.
export async function restartRoutine(
  c: PoolClient, userId: string, routineId: string, opts: StartOptions, now: Date,
): Promise<string | null> {
  const o = (await c.query(
    `select r.kind, exists (select 1 from templates t where t.id = r.template_id and t.hidden_at is not null) as hidden
       from routines r where r.id = $1 and r.user_id = $2 and r.kind <> 'test' for update of r`,
    [routineId, userId])).rows[0]
  if (!o) return null
  if (o.hidden) throw new TemplateHidden()
  const isDate = o.kind === 'date'
  const { rows } = await c.query(
    `insert into routines (user_id, name, emoji, category_id, kind, button_label, date_label, template_id,
       base_date, start_date, notify_minutes, time_zone, cycle_unit, cycle_interval, cycle_count,
       cycle_title, cycle_body, cycle_weekdays, skip_holidays, workflow, list_per_day, list_send_mode, list_spacing_minutes, list_format, list_columns, sound, live, status)
     select user_id, name, emoji, category_id, kind, button_label, date_label, template_id,
       $2::date, $3::date, $4, $5, cycle_unit, cycle_interval, cycle_count, cycle_title, cycle_body, cycle_weekdays, skip_holidays, workflow,
       case when kind = 'list' then coalesce($6::int, list_per_day) else list_per_day end,
       case when kind = 'list' then coalesce($7::text, list_send_mode) else list_send_mode end,
       list_spacing_minutes, list_format, list_columns, sound, live, 'active'
     from routines where id = $1 returning id`,
    [routineId, isDate ? opts.baseDate : null, isDate ? null : opts.startDate,
      opts.notifyMinutes, opts.timeZone, opts.perDay ?? null, opts.sendMode ?? null])
  const newId: string = rows[0].id
  await c.query(
    `insert into routine_items (routine_id, position, title, body, button_label, offset_days, fields, workflow)
     select $1, position, title, body, button_label, offset_days, fields, workflow from routine_items where routine_id = $2`,
    [newId, routineId])
  await rescheduleRoutine(c, newId, now)
  return newId
}

export type SnoozeResult = { code: number; body: { error: string } | { deliveryId: string } }

// 내일 같은 현지 시각에 다시 보낸다. 기준일은 탭한 시점(now)이다.
export async function snoozeDelivery(c: PoolClient, userId: string, id: string, now: Date): Promise<SnoozeResult> {
  const d = (await c.query(
    `select d.*, r.status as routine_status, r.time_zone from deliveries d join routines r on r.id = d.routine_id
      where d.id = $1 and d.user_id = $2 for update of d`, [id, userId])).rows[0]
  if (!d) return { code: 404, body: { error: 'not_found' } }
  if (d.routine_status !== 'active') return { code: 409, body: { error: 'not_active' } }
  const done = await c.query(
    `select 1 from completions k join deliveries x on x.id = k.delivery_id
      where x.routine_id = $1 and x.unit_key is not distinct from $2 and (x.unit_key is not null or x.id = $3) limit 1`,
    [d.routine_id, d.unit_key, id])
  if (done.rowCount) return { code: 409, body: { error: 'already_completed' } }
  const existing = (await c.query('select id from deliveries where snoozed_from = $1 limit 1', [id])).rows[0]
  if (existing) return { code: 200, body: { deliveryId: existing.id as string } }
  if (d.status === 'cancelled') return { code: 409, body: { error: 'not_active' } }
  const zone = d.time_zone ?? 'Asia/Seoul'
  const orig = DateTime.fromJSDate(d.send_at, { zone })
  const at = DateTime.fromJSDate(now, { zone }).plus({ days: 1 })
    .set({ hour: orig.hour, minute: orig.minute, second: 0, millisecond: 0 }).toJSDate()
  if (d.status === 'pending') await c.query(`update deliveries set status = 'cancelled' where id = $1`, [id])
  const ins = await c.query(
    `insert into deliveries (routine_id, user_id, unit_key, item_ids, title, body, button_label, snoozed_from, send_at, next_attempt_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) returning id`,
    [d.routine_id, d.user_id, d.unit_key, d.item_ids, d.title, d.body, d.button_label, id, at])
  return { code: 201, body: { deliveryId: ins.rows[0].id as string } }
}
