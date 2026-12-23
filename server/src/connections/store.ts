import { randomInt } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'

const CODE_TTL_MS = 30 * 60_000
const FAILURE_WINDOW_MS = 10 * 60_000
const MAX_FAILURES = 5

// 끊기지 않았고 두 사람이 모두 남아 있는 연결.
const ACTIVE = 'ended_at is null and user_a is not null and user_b is not null'

async function hasCouple(c: PoolClient, userIds: string[]): Promise<boolean> {
  const { rowCount } = await c.query(
    `select 1 from connections where kind = 'couple' and ${ACTIVE}
       and (user_a = any($1::uuid[]) or user_b = any($1::uuid[]))`, [userIds])
  return rowCount! > 0
}

export async function createCode(
  c: PoolClient, userId: string, kind: 'couple', now: Date,
): Promise<{ code: string; expiresAt: Date } | 'already_connected'> {
  // 같은 사용자의 코드 생성·연결과 차례를 맞춘다.
  await c.query('select 1 from users where id = $1 for update', [userId])
  if (await hasCouple(c, [userId])) return 'already_connected'
  await c.query('delete from connection_codes where user_id = $1', [userId])
  const expiresAt = new Date(now.getTime() + CODE_TTL_MS)
  for (;;) {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    const ins = await c.query(
      `insert into connection_codes (code, user_id, kind, expires_at, created_at) values ($1, $2, $3, $4, $5)
       on conflict (code) do nothing`, [code, userId, kind, expiresAt, now])
    if (ins.rowCount === 1) return { code, expiresAt }
  }
}

type FoundCode = { userId: string; kind: string; nickname: string }

// 코드를 만든 사람(cc.user_id)과 입력한 사람(me) 사이에 어느 방향이든 차단이 없을 때.
const notBlocked = (me: string) => `not exists (select 1 from blocks b
  where (b.user_id = cc.user_id and b.blocked_id = ${me}) or (b.user_id = ${me} and b.blocked_id = cc.user_id))`

// 코드를 확인한다. 틀린 코드는 실패로 기록한다(호출한 트랜잭션이 커밋돼야 남는다).
async function lookupCode(
  c: PoolClient, userId: string, code: string, now: Date,
): Promise<FoundCode | 'invalid_code' | 'self_code' | 'too_many_attempts'> {
  // 동시에 보낸 요청이 횟수 제한을 넘지 못하게 사용자별로 줄 세운다.
  await c.query('select pg_advisory_xact_lock(hashtext($1))', [`connection_code:${userId}`])
  const failures = await c.query<{ n: number }>(
    'select count(*)::int as n from connection_code_failures where user_id = $1 and created_at > $2',
    [userId, new Date(now.getTime() - FAILURE_WINDOW_MS)])
  if (failures.rows[0]!.n >= MAX_FAILURES) return 'too_many_attempts'
  const found = (await c.query<FoundCode>(
    `select cc.user_id as "userId", cc.kind, u.nickname from connection_codes cc join users u on u.id = cc.user_id
     where cc.code = $1 and cc.expires_at > $2 and ${notBlocked('$3')}`, [code, now, userId])).rows[0]
  if (!found) {
    await c.query('insert into connection_code_failures (user_id, created_at) values ($1, $2)', [userId, now])
    return 'invalid_code'
  }
  return found.userId === userId ? 'self_code' : found
}

export async function previewCode(
  c: PoolClient, userId: string, code: string, now: Date,
): Promise<{ inviter: { id: string; nickname: string } } | 'invalid_code' | 'self_code' | 'too_many_attempts'> {
  const found = await lookupCode(c, userId, code, now)
  if (typeof found === 'string') return found
  return { inviter: { id: found.userId, nickname: found.nickname } }
}

export async function connect(
  c: PoolClient, userId: string, code: string, now: Date,
): Promise<{ connectionId: string } | 'invalid_code' | 'self_code' | 'already_connected' | 'too_many_attempts'> {
  const found = await lookupCode(c, userId, code, now)
  if (typeof found === 'string') return found
  // 교착을 피하려고 id 순서로 잠근다.
  await c.query('select 1 from users where id = any($1::uuid[]) order by id for update', [[userId, found.userId]])
  // 잠그는 사이에 다른 사람이 코드를 썼거나, 새 코드가 만들어졌거나, 차단됐을 수 있다.
  const still = await c.query(
    `select 1 from connection_codes cc where cc.code = $1 and cc.user_id = $2 and ${notBlocked('$3')}`,
    [code, found.userId, userId])
  if (still.rowCount === 0) return 'invalid_code'
  if (await hasCouple(c, [userId, found.userId])) return 'already_connected'
  const { rows } = await c.query<{ id: string }>(
    'insert into connections (kind, user_a, user_b, created_at) values ($1, $2, $3, $4) returning id',
    [found.kind, found.userId, userId, now])
  await c.query('delete from connection_codes where code = $1', [code])
  return { connectionId: rows[0]!.id }
}

// 연결을 끊고 그 연결로 보낸 알림 루틴과 남은 발송을 멈춘다.
// 두 사람 사이에 아직 나가지 않은 연결 푸시(새 알림·완료·미응답)도 취소한다. 끊으면 상대에게 푸시하지 않는다.
export async function endConnection(c: PoolClient, connectionId: string, now: Date): Promise<void> {
  const conn = (await c.query<{ user_a: string | null; user_b: string | null }>(
    'update connections set ended_at = $2 where id = $1 and ended_at is null returning user_a, user_b',
    [connectionId, now])).rows[0]
  const { rows } = await c.query<{ id: string }>(
    `update routines set status = 'stopped', stopped_by = 'disconnect', updated_at = $2
     where connection_id = $1 and status = 'active' returning id`, [connectionId, now])
  await c.query(
    `update deliveries set status = 'cancelled' where routine_id = any($1::uuid[]) and status = 'pending'`,
    [rows.map((r) => r.id)])
  if (conn?.user_a && conn.user_b) {
    await c.query(
      `update push_messages set status = 'cancelled'
       where status = 'pending' and kind in ('connection_new', 'connection_done', 'connection_missed')
         and ((user_id = $1 and actor_id = $2) or (user_id = $2 and actor_id = $1))`, [conn.user_a, conn.user_b])
  }
}

export async function activeConnectionFor(
  c: PoolClient | Pool, connectionId: string, userId: string,
): Promise<{ id: string; kind: string; partnerId: string } | null> {
  const { rows } = await c.query<{ id: string; kind: string; partnerId: string }>(
    `select id, kind, case when user_a = $2 then user_b else user_a end as "partnerId"
     from connections where id = $1 and ${ACTIVE} and $2 in (user_a, user_b)`, [connectionId, userId])
  return rows[0] ?? null
}

export async function endConnectionsBetween(c: PoolClient, a: string, b: string, now: Date): Promise<void> {
  const { rows } = await c.query<{ id: string }>(
    `select id from connections where ended_at is null
       and ((user_a = $1 and user_b = $2) or (user_a = $2 and user_b = $1))`, [a, b])
  for (const r of rows) await endConnection(c, r.id, now)
}

export async function endConnectionsOf(c: PoolClient, userId: string, now: Date): Promise<void> {
  const { rows } = await c.query<{ id: string }>(
    'select id from connections where ended_at is null and $1 in (user_a, user_b)', [userId])
  for (const r of rows) await endConnection(c, r.id, now)
}
