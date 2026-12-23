import { DateTime } from 'luxon'
import type { Pool, PoolClient } from 'pg'
import { findBannedWord } from '../content/filter.js'
import { enqueuePush } from '../push/messages.js'
import { rescheduleRoutine } from '../routines/store.js'
import { activeConnectionFor } from './store.js'

export type ReminderSchedule = { type: 'once'; date: string; minutes: number } | { type: 'weekly'; weekdays: number[]; minutes: number }
export type ReminderInput = {
  title: string; body: string; buttonLabel: string; responseMinutes: 5 | 15 | 30 | 60; schedule: ReminderSchedule
}
export type ReminderResult = { routineId: string } | 'not_found' | 'limit_reached' | { bannedField: string } | 'in_past'

const MAX_ACTIVE = 10
const RESPONSE_MINUTES = [5, 15, 30, 60]
const DATE = /^\d{4}-\d{2}-\d{2}$/
const WEEKDAY_NAMES = '월화수목금토일'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const chars = (s: string) => [...s].length
const validMinutes = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1439

function parseSchedule(s: unknown): ReminderSchedule | null {
  if (!isObj(s) || !validMinutes(s.minutes)) return null
  if (s.type === 'once') {
    if (typeof s.date !== 'string' || !DATE.test(s.date) || !DateTime.fromISO(s.date).isValid) return null
    return { type: 'once', date: s.date, minutes: s.minutes }
  }
  if (s.type === 'weekly') {
    const w = s.weekdays
    if (!Array.isArray(w) || w.length < 1 || w.length > 7) return null
    if (!w.every((x, i) => Number.isInteger(x) && x >= 1 && x <= 7 && (i === 0 || x > w[i - 1]))) return null
    return { type: 'weekly', weekdays: w as number[], minutes: s.minutes }
  }
  return null
}

// 보낸 알림 입력 검증. 버튼 글자는 기본 '확인했어요', 응답 기다리는 시간은 기본 15분. 잘못되면 null.
export function parseReminderInput(body: unknown): ReminderInput | null {
  if (!isObj(body)) return null
  const { title, body: text = '', buttonLabel = '확인했어요', responseMinutes = 15 } = body
  if (typeof title !== 'string' || typeof text !== 'string' || typeof buttonLabel !== 'string') return null
  const t = title.trim()
  const b = text.trim()
  const l = buttonLabel.trim()
  if (chars(t) < 1 || chars(t) > 100 || chars(b) > 500 || chars(l) < 1 || chars(l) > 20) return null
  if (!RESPONSE_MINUTES.includes(responseMinutes as number)) return null
  const schedule = parseSchedule(body.schedule)
  if (!schedule) return null
  return { title: t, body: b, buttonLabel: l, responseMinutes: responseMinutes as ReminderInput['responseMinutes'], schedule }
}

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

// 새 알림 안내 푸시의 일정 문구. 예: '6월 1일 09:00', '월·수·금 15:40', '매일 07:05'.
function scheduleText(s: ReminderSchedule): string {
  if (s.type === 'once') {
    const [, m, d] = s.date.split('-').map(Number)
    return `${m}월 ${d}일 ${hhmm(s.minutes)}`
  }
  const days = s.weekdays.length === 7 ? '매일' : s.weekdays.map((w) => WEEKDAY_NAMES[w - 1]).join('·')
  return `${days} ${hhmm(s.minutes)}`
}

// 활성 연결을 잠그고 돌려준다. 끊기(endConnection)와 같은 순서(연결 → 루틴)로 잠가서
// 끊는 중에 알림이 생기거나 교착이 나지 않게 한다. 끊기가 먼저 커밋되면 다시 확인해서 null이 된다.
async function lockConnection(c: PoolClient, connectionId: string, userId: string) {
  const { rows } = await c.query<{ id: string; kind: string; partnerId: string }>(
    `select id, kind, case when user_a = $2 then user_b else user_a end as "partnerId"
     from connections where id = $1 and ended_at is null and user_a is not null and user_b is not null
       and $2 in (user_a, user_b) for update`, [connectionId, userId])
  return rows[0] ?? null
}

// 받는 사람의 루틴으로 보낸 알림을 만든다. 시각은 받는 사람 시간대로 해석한다.
export async function createReminder(
  c: PoolClient, senderId: string, connectionId: string, input: ReminderInput, now: Date,
): Promise<ReminderResult> {
  const conn = await lockConnection(c, connectionId, senderId)
  if (!conn) return 'not_found'
  const banned = findBannedWord({ title: input.title, body: input.body, buttonLabel: input.buttonLabel })
  if (banned) return { bannedField: banned.field }
  const users = (await c.query<{ id: string; nickname: string | null; time_zone: string | null }>(
    'select id, nickname, time_zone from users where id = any($1::uuid[])', [[senderId, conn.partnerId]])).rows
  // 닉네임이 없으면 앱처럼 '상대'로 쓴다.
  const senderName = users.find((u) => u.id === senderId)!.nickname ?? '상대'
  const zone = users.find((u) => u.id === conn.partnerId)!.time_zone ?? 'Asia/Seoul'
  const s = input.schedule
  if (s.type === 'once' && DateTime.fromISO(s.date, { zone }).plus({ minutes: s.minutes }).toJSDate() <= now) return 'in_past'
  // 연결을 잠갔으므로 동시에 만들어도 10개를 넘지 않는다.
  const active = await c.query<{ n: number }>(
    `select count(*)::int as n from routines where connection_id = $1 and sender_id = $2 and status = 'active'`,
    [connectionId, senderId])
  if (active.rows[0]!.n >= MAX_ACTIVE) return 'limit_reached'

  // 한 번: 그 날짜 하루. 매주: 끝나는 날 없이(1000회) 오늘부터.
  const once = s.type === 'once'
  const startDate = once ? s.date : DateTime.fromJSDate(now, { zone }).toISODate()
  const { rows } = await c.query<{ id: string }>(
    `insert into routines (user_id, name, emoji, category_id, kind, button_label, start_date, notify_minutes, time_zone,
       cycle_unit, cycle_interval, cycle_count, cycle_title, cycle_body, cycle_weekdays,
       sender_id, connection_id, response_minutes, status)
     values ($1, $2, '💌', 'etc', 'cycle', $3, $4, $5, $6, $7, 1, $8, $9, $10, $11, $12, $13, $14, 'active') returning id`,
    [conn.partnerId, input.title, input.buttonLabel, startDate, s.minutes, zone,
      once ? 'day' : 'week', once ? 1 : 1000, `${senderName} · ${input.title}`, input.body,
      once ? null : s.weekdays, senderId, connectionId, input.responseMinutes])
  const routineId = rows[0]!.id
  await rescheduleRoutine(c, routineId, now)
  await enqueuePush(c, conn.partnerId, 'connection_new', `${senderName} 님이 알림을 보냈어요`,
    `${input.title} · ${scheduleText(s)}`, { type: 'routine', id: routineId }, senderId)
  return { routineId }
}

// 루틴을 멈추고 남은 발송을 취소한다.
async function stop(c: PoolClient, routineId: string, by: 'sender' | 'recipient', now: Date): Promise<void> {
  await c.query(`update routines set status = 'stopped', stopped_by = $2, updated_at = $3 where id = $1`, [routineId, by, now])
  await c.query(`update deliveries set status = 'cancelled' where routine_id = $1 and status = 'pending'`, [routineId])
}

// 보낸 알림 고치기: 기존 루틴을 멈추고 새 루틴을 만든다. 새로 만들지 못하면 멈춘 것도 되돌린다.
export async function replaceReminder(
  c: PoolClient, senderId: string, connectionId: string, routineId: string, input: ReminderInput, now: Date,
): Promise<ReminderResult> {
  if (!(await lockConnection(c, connectionId, senderId))) return 'not_found'
  const old = await c.query(
    `select 1 from routines where id = $1 and connection_id = $2 and sender_id = $3 and status = 'active' for update`,
    [routineId, connectionId, senderId])
  if (!old.rowCount) return 'not_found'
  await c.query('savepoint replace_reminder')
  await stop(c, routineId, 'sender', now)
  const r = await createReminder(c, senderId, connectionId, input, now)
  await c.query(typeof r === 'object' && 'routineId' in r ? 'release savepoint replace_reminder' : 'rollback to savepoint replace_reminder')
  return r
}

// 보낸 사람이 멈춘다. 받는 사람이 끈 알림도 보낸 사람 목록에서 지우려고 멈출 수 있다.
export async function stopReminder(
  c: PoolClient, senderId: string, connectionId: string, routineId: string, now: Date,
): Promise<boolean> {
  if (!(await lockConnection(c, connectionId, senderId))) return false
  const r = await c.query(
    `select 1 from routines where id = $1 and connection_id = $2 and sender_id = $3
       and (status = 'active' or stopped_by = 'recipient') for update`, [routineId, connectionId, senderId])
  if (!r.rowCount) return false
  await stop(c, routineId, 'sender', now)
  return true
}

// 받는 사람이 받은 알림을 끈다. 이미 꺼져 있으면 그대로 둔다.
export async function muteReceived(c: PoolClient, recipientId: string, routineId: string, now: Date): Promise<boolean> {
  const r = (await c.query<{ status: string }>(
    'select status from routines where id = $1 and user_id = $2 and connection_id is not null for update',
    [routineId, recipientId])).rows[0]
  if (!r) return false
  if (r.status === 'active') await stop(c, routineId, 'recipient', now)
  return true
}

export function responseState(
  d: { status: string; sentAt: Date | null; completedAt: Date | null; responseMinutes: number }, now: Date,
): 'done' | 'waiting' | 'missed' | 'undelivered' {
  if (d.completedAt) return 'done'
  if (d.status === 'expired' || d.status === 'failed') return 'undelivered'
  if (d.status === 'sent' && d.sentAt && now.getTime() < d.sentAt.getTime() + d.responseMinutes * 60_000) return 'waiting'
  return 'missed'
}

type ReminderRow = {
  id: string; name: string; cycle_body: string | null; button_label: string; response_minutes: number
  cycle_unit: string; start_date: string; notify_minutes: number; cycle_weekdays: number[] | null
  status: string; stopped_by: string | null
}

const toReminder = (r: ReminderRow) => ({
  routineId: r.id, title: r.name, body: r.cycle_body ?? '', buttonLabel: r.button_label, responseMinutes: r.response_minutes,
  schedule: r.cycle_unit === 'day'
    ? { type: 'once', date: r.start_date, minutes: r.notify_minutes }
    : { type: 'weekly', weekdays: r.cycle_weekdays, minutes: r.notify_minutes },
  active: r.status === 'active', stoppedBy: r.stopped_by,
})

// 내 데이터 받기: 내가 보낸 알림(sender_id) 또는 받은 알림(user_id). 멈춘 것도 모두 넣는다.
export async function exportReminders(q: Pool | PoolClient, side: 'sent' | 'received', userId: string) {
  const where = side === 'sent' ? 'sender_id = $1' : 'user_id = $1 and connection_id is not null'
  const { rows } = await q.query<ReminderRow & { created_at: Date }>(
    `select id, name, cycle_body, button_label, response_minutes, cycle_unit, start_date::text as start_date,
            notify_minutes, cycle_weekdays, status, stopped_by, created_at
     from routines where ${where} order by created_at, id`, [userId])
  return rows.map((r) => ({ ...toReminder(r), createdAt: r.created_at }))
}

// 연결 상세. 알림 목록은 활성인 것과 받는 사람이 끈 것만 보인다(보낸 사람이 멈추거나 바꾼 것은 빠진다).
export async function connectionDetail(q: Pool | PoolClient, userId: string, connectionId: string, now: Date) {
  const conn = await activeConnectionFor(q, connectionId, userId)
  if (!conn) return null
  const partner = (await q.query<{ id: string; nickname: string | null }>(
    'select id, nickname from users where id = $1', [conn.partnerId])).rows[0]!
  const reminders = async (senderId: string) => (await q.query<ReminderRow>(
    `select id, name, cycle_body, button_label, response_minutes, cycle_unit, start_date::text as start_date,
            notify_minutes, cycle_weekdays, status, stopped_by
     from routines where connection_id = $1 and sender_id = $2 and (status = 'active' or stopped_by = 'recipient')
     order by created_at`, [connectionId, senderId])).rows.map(toReminder)
  const history = (await q.query<{
    id: string; routine_id: string; name: string; button_label: string; send_at: Date; sent_at: Date | null
    status: string; completed_at: Date | null; response_minutes: number
  }>(
    `select d.id, d.routine_id, r.name, d.button_label, d.send_at, d.sent_at, d.status, k.completed_at, r.response_minutes
     from deliveries d join routines r on r.id = d.routine_id left join completions k on k.delivery_id = d.id
     where r.connection_id = $1 and r.sender_id = $2 and d.status in ('sent', 'expired', 'failed')
       and d.send_at > $3::timestamptz - interval '30 days'
     order by d.send_at desc, d.id`, [connectionId, userId, now])).rows.map((d) => ({
    deliveryId: d.id, routineId: d.routine_id, title: d.name, buttonLabel: d.button_label,
    sendAt: d.send_at.toISOString(), sentAt: d.sent_at?.toISOString() ?? null,
    state: responseState({ status: d.status, sentAt: d.sent_at, completedAt: d.completed_at, responseMinutes: d.response_minutes }, now),
    completedAt: d.completed_at?.toISOString() ?? null,
  }))
  return {
    id: conn.id, kind: conn.kind, partner,
    sent: await reminders(userId), received: await reminders(conn.partnerId), history,
  }
}
