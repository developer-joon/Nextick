import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import type pg from 'pg'
import { exportPKCS8, generateKeyPair } from 'jose'
import { createApnsClient, type ApnsClient } from '../src/push/apns.js'
import { quietUntil } from '../src/push/dnd.js'
import { runOnce } from '../src/push/worker.js'
import { resetDb, startFakeApns, testConfig, testPool, noDataEnv } from './helpers.js'

const HOUR = 3600_000
// KST = UTC+9
const KST_2300 = new Date('2026-12-20T14:00:00Z')
const KST_0700_NEXT = new Date('2026-12-20T22:00:00Z')
const KST_1200 = new Date('2026-12-21T03:00:00Z')

describe('quietUntil', () => {
  it('자정을 넘는 구간(1320~420): 23:00이면 다음 날 07:00', () => {
    expect(quietUntil(KST_2300, 'Asia/Seoul', 1320, 420)?.toISOString()).toBe(KST_0700_NEXT.toISOString())
  })
  it('자정을 넘는 구간: 자정 뒤 03:00이면 같은 날 07:00', () => {
    expect(quietUntil(new Date('2026-12-20T18:00:00Z'), 'Asia/Seoul', 1320, 420)?.toISOString())
      .toBe(KST_0700_NEXT.toISOString())
  })
  it('끝 시각(07:00)과 구간 밖(12:00)은 null', () => {
    expect(quietUntil(KST_0700_NEXT, 'Asia/Seoul', 1320, 420)).toBeNull()
    expect(quietUntil(KST_1200, 'Asia/Seoul', 1320, 420)).toBeNull()
  })
  it('자정을 넘지 않는 구간(780~900): 13:30이면 15:00, 12:00과 15:00은 null', () => {
    expect(quietUntil(new Date('2026-12-21T04:30:00Z'), 'Asia/Seoul', 780, 900)?.toISOString())
      .toBe('2026-12-21T06:00:00.000Z')
    expect(quietUntil(KST_1200, 'Asia/Seoul', 780, 900)).toBeNull()
    expect(quietUntil(new Date('2026-12-21T06:00:00Z'), 'Asia/Seoul', 780, 900)).toBeNull()
  })
  it('끔(null)이나 시작=끝이면 null', () => {
    expect(quietUntil(KST_2300, 'Asia/Seoul', null, null)).toBeNull()
    expect(quietUntil(KST_2300, 'Asia/Seoul', 600, 600)).toBeNull()
  })
  it('시간대가 없으면 Asia/Seoul, 있으면 그 시간대로 본다', () => {
    expect(quietUntil(KST_2300, null, 1320, 420)?.toISOString()).toBe(KST_0700_NEXT.toISOString())
    // 14:00Z는 뉴욕 09:00 → 구간 밖
    expect(quietUntil(KST_2300, 'America/New_York', 1320, 420)).toBeNull()
  })
})

type Fake = Awaited<ReturnType<typeof startFakeApns>>
let pool: pg.Pool
let fake: Fake
let client: ApnsClient
let userId: string
let routineId: string

beforeEach(async () => {
  pool = testPool()
  await resetDb(pool)
  const { privateKey } = await generateKeyPair('ES256', { extractable: true })
  fake = await startFakeApns(() => ({ status: 200 }))
  client = createApnsClient({ ...testConfig().apns, keyP8: await exportPKCS8(privateKey), sandboxHost: fake.url, productionHost: fake.url })
  userId = (await pool.query(
    `insert into users (time_zone, dnd_start, dnd_end) values ('Asia/Seoul', 1320, 420) returning id`)).rows[0].id
  routineId = (await pool.query('insert into routines (user_id, name) values ($1, $2) returning id', [userId, 'r'])).rows[0].id
  await pool.query(`insert into devices (user_id, apns_token, environment) values ($1, 'tok', 'production')`, [userId])
})
afterEach(async () => {
  await client.close()
  await fake.close()
  await pool.end()
})

const deps = () => ({ pool, apns: client, data: noDataEnv() })
async function addDelivery(sendAt: Date): Promise<string> {
  return (await pool.query(
    `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at)
     values ($1,$2,'t','b','완료',$3,$3) returning id`, [routineId, userId, sendAt])).rows[0].id
}
const row = async (id: string) => (await pool.query('select * from deliveries where id = $1', [id])).rows[0]

describe('워커: 방해 금지', () => {
  it('23:00 KST 루틴 알림은 07:00 KST로 미루고, 07:00에 보내면 만료되지 않고 sent', async () => {
    const id = await addDelivery(KST_2300)
    expect(await runOnce(deps(), KST_2300)).toEqual({ sent: 0, expired: 0, retried: 0, failed: 0, messages: 0 })
    expect(fake.requests).toHaveLength(0)
    let r = await row(id)
    expect(r.status).toBe('pending')
    expect(r.next_attempt_at.toISOString()).toBe(KST_0700_NEXT.toISOString())
    expect(r.deferred_until.toISOString()).toBe(KST_0700_NEXT.toISOString())

    // 미룬 동안에는 다시 잡히지 않는다.
    await runOnce(deps(), new Date(KST_2300.getTime() + HOUR))
    expect(fake.requests).toHaveLength(0)

    expect((await runOnce(deps(), KST_0700_NEXT)).sent).toBe(1)
    r = await row(id)
    expect(r.status).toBe('sent')
    expect(fake.requests[0]!.headers['apns-expiration'])
      .toBe(String(Math.floor((KST_0700_NEXT.getTime() + 6 * HOUR) / 1000)))
  })

  it('12:00 KST 알림은 바로 나간다', async () => {
    const id = await addDelivery(KST_1200)
    expect((await runOnce(deps(), KST_1200)).sent).toBe(1)
    expect((await row(id)).status).toBe('sent')
    expect(fake.requests).toHaveLength(1)
  })

  it('notify_routine이 꺼져 있으면 APNs 호출 없이 sent(muted)', async () => {
    await pool.query('update users set notify_routine = false where id = $1', [userId])
    const id = await addDelivery(KST_1200)
    await runOnce(deps(), KST_1200)
    expect(fake.requests).toHaveLength(0)
    const r = await row(id)
    expect(r.status).toBe('sent')
    expect(r.last_error).toBe('muted')
    expect(r.sent_at.toISOString()).toBe(KST_1200.toISOString())
  })

  it('방해 금지 시간의 커뮤니티 푸시도 구간 끝으로 미룬다', async () => {
    const id = (await pool.query(
      `insert into push_messages (user_id, kind, title, body, link, next_attempt_at, created_at)
       values ($1, 'comment', 't', 'b', '{}', $2, $2) returning id`, [userId, KST_2300])).rows[0].id
    await runOnce(deps(), KST_2300)
    expect(fake.requests).toHaveLength(0)
    const m = (await pool.query('select * from push_messages where id = $1', [id])).rows[0]
    expect(m.status).toBe('pending')
    expect(m.next_attempt_at.toISOString()).toBe(KST_0700_NEXT.toISOString())
    expect((await runOnce(deps(), KST_0700_NEXT)).messages).toBe(1)
  })
})
