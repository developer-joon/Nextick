import type pg from 'pg'
import { endConnectionsOf } from '../connections/store.js'
import { enqueuePush } from '../push/messages.js'

type Db = pg.Pool | pg.PoolClient
export type TargetType = 'template' | 'comment' | 'user'

const TITLE = '운영 정책 안내'

// 정지되지 않은 사용자면 true. false면 호출한 경로가 403 {error:'suspended'}를 돌려준다.
export async function assertActive(c: Db, userId: string): Promise<boolean> {
  const { rows } = await c.query<{ suspended: boolean }>(
    'select suspended_at is not null as suspended from users where id = $1', [userId])
  return !rows[0]?.suspended
}

// 대상 요약 SQL 식: 루틴 이름, 댓글 앞부분, 사용자 닉네임, 보낸 알림 제목. type·id는 SQL 식이다.
export const targetNameSql = (type: string, id: string) => `case ${type}
  when 'template' then (select tn.name from templates tn where tn.id = ${id})
  when 'comment' then (select left(cn.body, 60) from comments cn where cn.id = ${id})
  when 'user' then (select un.nickname from users un where un.id = ${id})
  when 'sent_reminder' then (select rn.name from routines rn where rn.id = ${id}) end`

// 숨김·정지 한 건을 한 트랜잭션 안에서 처리한다: 대상 표시, 조치 기록, 신고 처리 완료, 작성자 푸시.
// 대상이 없으면 'not_found', 이미 숨김·정지 상태면 'conflict'.
export async function applyAction(
  c: pg.PoolClient, targetType: TargetType, id: string, reason: string, now: Date,
): Promise<'ok' | 'not_found' | 'conflict'> {
  let author: string | null
  let push: { body: string; link: object }
  if (targetType === 'template') {
    const t = (await c.query<{ author_id: string | null; name: string; hidden: boolean }>(
      'select author_id, name, hidden_at is not null as hidden from templates where id = $1 for update', [id])).rows[0]
    if (!t) return 'not_found'
    if (t.hidden) return 'conflict'
    await c.query('update templates set hidden_at = $2 where id = $1', [id, now])
    // 이 템플릿에서 받은 진행 중 사본을 멈추고 남은 알림을 취소한다. 보낸 알림과 완료 기록은 그대로 둔다.
    const stopped = await c.query<{ id: string }>(
      `update routines set status = 'stopped', updated_at = $2 where template_id = $1 and status = 'active' returning id`, [id, now])
    if (stopped.rowCount) {
      await c.query(`update deliveries set status = 'cancelled' where routine_id = any($1::uuid[]) and status = 'pending'`,
        [stopped.rows.map((r) => r.id)])
    }
    author = t.author_id
    push = { body: `${t.name} 루틴이 운영 정책에 따라 숨겨졌어요. 내 정보 > 내가 올린 루틴에서 사유를 볼 수 있어요.`, link: { type: 'my_templates' } }
  } else if (targetType === 'comment') {
    const cm = (await c.query<{ user_id: string; hidden: boolean }>(
      'select user_id, hidden_at is not null as hidden from comments where id = $1 for update', [id])).rows[0]
    if (!cm) return 'not_found'
    if (cm.hidden) return 'conflict'
    await c.query('update comments set hidden_at = $2 where id = $1', [id, now])
    author = cm.user_id
    push = { body: `내 댓글이 운영 정책에 따라 숨겨졌어요. 사유: ${reason}`, link: { type: 'my_actions' } }
  } else {
    const u = (await c.query<{ suspended: boolean }>(
      'select suspended_at is not null as suspended from users where id = $1 for no key update', [id])).rows[0]
    if (!u) return 'not_found'
    if (u.suspended) return 'conflict'
    await c.query('update users set suspended_at = $2 where id = $1', [id, now])
    // 연결을 끊어 보낸·받은 알림을 멈춘다(연결 → 루틴 → 발송 순서로 잠근다).
    await endConnectionsOf(c, id, now)
    // 이 사용자가 보낸 알림에 대한 열린 신고도 처리한다.
    await c.query(
      `update reports set resolved_at = $2 where target_type = 'sent_reminder' and resolved_at is null
         and target_id in (select r.id from routines r where r.sender_id = $1)`, [id, now])
    author = id
    push = { body: `운영 정책에 따라 계정 이용이 제한됐어요. 사유: ${reason}`, link: { type: 'my_actions' } }
  }
  await c.query(
    `insert into moderation_actions (target_type, target_id, user_id, action, reason, created_at)
     values ($1, $2, $3, $4, $5, $6)`, [targetType, id, author, targetType === 'user' ? 'suspend' : 'hide', reason, now])
  await c.query(
    'update reports set resolved_at = $3 where target_type = $1 and target_id = $2 and resolved_at is null', [targetType, id, now])
  if (author) await enqueuePush(c, author, 'moderation', TITLE, push.body, push.link)
  return 'ok'
}

// 조치를 처리한다. reverted면 숨김·정지를 푼다. 멈춘 사본은 다시 시작하지 않는다. 조치 대상 사용자에게 결과를 알린다.
export async function resolveAction(
  c: pg.PoolClient, id: string, resolution: 'upheld' | 'reverted', now: Date,
): Promise<'ok' | 'not_found' | 'conflict'> {
  const a = (await c.query<{ target_type: TargetType; target_id: string; user_id: string | null; resolved: boolean }>(
    'select target_type, target_id, user_id, resolved_at is not null as resolved from moderation_actions where id = $1 for update', [id])).rows[0]
  if (!a) return 'not_found'
  if (a.resolved) return 'conflict'
  await c.query('update moderation_actions set resolved_at = $2, resolution = $3 where id = $1', [id, now, resolution])
  if (resolution === 'reverted') await revertTarget(c, a.target_type, a.target_id)
  if (a.user_id) {
    const body = resolution === 'upheld' ? '이의 제기 결과: 유지됐어요' : '이의 제기 결과: 복구됐어요'
    await enqueuePush(c, a.user_id, 'moderation', TITLE, body, { type: 'my_actions' })
  }
  return 'ok'
}

async function revertTarget(c: pg.PoolClient, type: TargetType, id: string): Promise<void> {
  if (type === 'template') await c.query('update templates set hidden_at = null where id = $1', [id])
  else if (type === 'comment') await c.query('update comments set hidden_at = null where id = $1', [id])
  else await c.query('update users set suspended_at = null where id = $1', [id])
}

// 정지를 푼다. 처리되지 않은 정지 조치는 reverted로 닫는다.
export async function unsuspend(c: pg.PoolClient, userId: string, now: Date): Promise<boolean> {
  const { rowCount } = await c.query('update users set suspended_at = null where id = $1', [userId])
  if (!rowCount) return false
  await c.query(
    `update moderation_actions set resolved_at = $2, resolution = 'reverted'
     where target_type = 'user' and target_id = $1 and action = 'suspend' and resolved_at is null`, [userId, now])
  return true
}

// 처리 완료 후 6개월이 지난 신고와 조치 기록을 지운다. 워커가 하루 한 번 부른다(Task 5).
export async function purgeResolved(pool: pg.Pool, now: Date): Promise<{ reports: number; actions: number }> {
  const cutoff = `$1::timestamptz - interval '6 months'`
  const r = await pool.query(`delete from reports where resolved_at < ${cutoff}`, [now])
  const a = await pool.query(`delete from moderation_actions where resolved_at < ${cutoff}`, [now])
  return { reports: r.rowCount ?? 0, actions: a.rowCount ?? 0 }
}
