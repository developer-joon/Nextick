import { DateTime } from 'luxon'
import type { Pool, PoolClient } from 'pg'
import { withTx } from '../db.js'
import { enqueuePush } from '../push/messages.js'

// 보낸 알림 루틴의 연결이 활성인지: 끊기지 않았고 두 사람이 모두 남아 있으며 보낸 사람이 아직 그 연결에 있다.
const ACTIVE = `cn.ended_at is null and cn.user_a is not null and cn.user_b is not null and r.sender_id in (cn.user_a, cn.user_b)`

type Row = {
  id: string; connection_id: string; sender_id: string; recipient_id: string
  name: string; nickname: string | null; time_zone: string | null
}

const hhmm = (at: Date, zone: string | null) => DateTime.fromJSDate(at, { zone: zone ?? 'Asia/Seoul' }).toFormat('HH:mm')
// 닉네임이 없으면 앱처럼 '상대'로 쓴다.
const title = (r: Row) => `${r.nickname ?? '상대'} 님 · ${r.name}`

// 받는 사람이 보낸 알림을 완료하면 보낸 사람에게 한 번 알린다. 완료를 넣은 뒤 트랜잭션 안에서 부른다.
// 연결을 먼저 잠가(공유) 끊기와 차례를 맞추고, notified_done_at을 조건부로 채워 한 번만 넣는다.
export async function notifyDone(c: PoolClient, deliveryId: string, now: Date): Promise<void> {
  const r = (await c.query<Row & { button_label: string; completed_at: Date }>(
    `select d.id, r.connection_id, r.sender_id, d.user_id as recipient_id, r.name, u.nickname, s.time_zone,
            d.button_label, k.completed_at
       from deliveries d join routines r on r.id = d.routine_id join connections cn on cn.id = r.connection_id
       join completions k on k.delivery_id = d.id
       join users u on u.id = d.user_id join users s on s.id = r.sender_id
      where d.id = $1 and d.notified_done_at is null and ${ACTIVE}
        for share of cn`, [deliveryId])).rows[0]
  if (!r) return
  const marked = await c.query(
    'update deliveries set notified_done_at = $2 where id = $1 and notified_done_at is null', [deliveryId, now])
  if (!marked.rowCount) return
  await enqueuePush(c, r.sender_id, 'connection_done', title(r), `${hhmm(r.completed_at, r.time_zone)}에 ${r.button_label}`,
    { type: 'connection', id: r.connection_id }, r.recipient_id)
}

// 응답 기다리는 시간이 지나도 완료가 없는 발송을 보낸 사람에게 알린다. 한 건씩 자기 트랜잭션에서 처리하고 건수를 돌려준다.
// 실제 발송 시각(sent_at)부터 세므로 방해 금지로 미뤄진 발송은 마감도 미뤄진다. 배포 직후 오래된 행이 몰리지 않게 24시간 안만 본다.
// 발송 행은 skip locked로 잡아 워커가 여럿이어도 한 번만 넣고, 연결은 공유 잠금으로 끊기와 차례를 맞춘다.
export async function notifyMissed(pool: Pool, now: Date): Promise<number> {
  let n = 0
  for (;;) {
    const done = await withTx(pool, async (c) => {
      const r = (await c.query<Row & { deadline: Date }>(
        `select d.id, r.connection_id, r.sender_id, d.user_id as recipient_id, r.name, u.nickname, s.time_zone,
                d.sent_at + r.response_minutes * interval '1 minute' as deadline
           from deliveries d join routines r on r.id = d.routine_id join connections cn on cn.id = r.connection_id
           join users u on u.id = d.user_id join users s on s.id = r.sender_id
          where d.status = 'sent' and d.notified_missed_at is null
            and d.sent_at > $1::timestamptz - interval '24 hours'
            and d.sent_at + r.response_minutes * interval '1 minute' <= $1
            and ${ACTIVE}
            and not exists (select 1 from completions k join deliveries x on x.id = k.delivery_id
                             where k.delivery_id = d.id
                                or (d.unit_key is not null and x.routine_id = d.routine_id and x.unit_key = d.unit_key))
          order by d.sent_at
          limit 1
            for no key update of d skip locked
            for share of cn skip locked`, [now])).rows[0]
      if (!r) return false
      await c.query('update deliveries set notified_missed_at = $2 where id = $1', [r.id, now])
      await enqueuePush(c, r.sender_id, 'connection_missed', title(r), `${hhmm(r.deadline, r.time_zone)}까지 응답하지 않았어요`,
        { type: 'connection', id: r.connection_id }, r.recipient_id)
      return true
    })
    if (!done) return n
    n++
  }
}
