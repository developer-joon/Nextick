import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import type pg from 'pg'
import { exportPKCS8, generateKeyPair } from 'jose'
import { buildApp } from '../src/app.js'
import { withTx } from '../src/db.js'
import { createApnsClient, type ApnsClient } from '../src/push/apns.js'
import { announceTemplate, enqueuePush } from '../src/push/messages.js'
import { runOnce, startWorker } from '../src/push/worker.js'
import { createTestUser, resetDb, startFakeApns, testConfig, testPool, noDataEnv } from './helpers.js'

const NOW = new Date(Date.now() + 60_000) // 방금 넣은 메시지가 보낼 때가 되도록 실제 시각보다 조금 뒤
const HOUR = 3600_000

type Fake = Awaited<ReturnType<typeof startFakeApns>>
let pool: pg.Pool
let fake: Fake
let client: ApnsClient
let handler: () => { status: number; reason?: string }

beforeEach(async () => {
  pool = testPool()
  await resetDb(pool)
  handler = () => ({ status: 200 })
  const { privateKey } = await generateKeyPair('ES256', { extractable: true })
  fake = await startFakeApns(() => handler())
  client = createApnsClient({ ...testConfig().apns, keyP8: await exportPKCS8(privateKey), sandboxHost: fake.url, productionHost: fake.url })
})
afterEach(async () => {
  await client.close()
  await fake.close()
  await pool.end()
})

const deps = () => ({ pool, apns: client, data: noDataEnv() })
const addDevice = (userId: string, token = 'tok') =>
  pool.query(`insert into devices (user_id, apns_token, environment) values ($1, $2, 'production')`, [userId, token])
const message = async (id: string) => (await pool.query('select * from push_messages where id = $1', [id])).rows[0]
async function lastMessageId(userId: string): Promise<string> {
  return (await pool.query('select id from push_messages where user_id = $1 order by created_at desc limit 1', [userId])).rows[0].id
}

describe('워커: 커뮤니티 푸시', () => {
  it('대기 메시지가 APNs로 나가고 sent가 된다', async () => {
    const { userId } = await createTestUser(pool)
    await addDevice(userId)
    await enqueuePush(pool, userId, 'comment', '물 주기', '민지: 좋아요', { type: 'template', id: 'abc' })
    const id = await lastMessageId(userId)
    expect(await runOnce(deps(), NOW)).toEqual({ sent: 0, expired: 0, retried: 0, failed: 0, messages: 1 })
    expect((await message(id)).status).toBe('sent')
    expect(fake.requests).toHaveLength(1)
    const req = fake.requests[0]!
    expect(req.headers['apns-collapse-id']).toBe(id)
    expect(req.body).toEqual({ aps: { alert: { title: '물 주기', body: '민지: 좋아요' }, sound: 'default' }, link: { type: 'template', id: 'abc' } })
  })

  it('긴 본문은 4096바이트 안으로 자른다', async () => {
    const { userId } = await createTestUser(pool)
    await addDevice(userId)
    await enqueuePush(pool, userId, 'comment', 't', '가'.repeat(3000), { type: 'template', id: 'abc' })
    await runOnce(deps(), NOW)
    const body = fake.requests[0]!.body
    expect(Buffer.byteLength(JSON.stringify(body), 'utf8')).toBeLessThanOrEqual(4096)
    expect(body.aps.alert.body.endsWith('…')).toBe(true)
  })

  it('기기가 없으면 failed(no-device)', async () => {
    const { userId } = await createTestUser(pool)
    await enqueuePush(pool, userId, 'comment', 't', 'b', {})
    const id = await lastMessageId(userId)
    await runOnce(deps(), NOW)
    const m = await message(id)
    expect(m.status).toBe('failed')
    expect(m.last_error).toBe('no-device')
  })

  it('503이면 재시도로 남기고 attempts를 올린다', async () => {
    const { userId } = await createTestUser(pool)
    await addDevice(userId)
    handler = () => ({ status: 503, reason: 'ServiceUnavailable' })
    await enqueuePush(pool, userId, 'comment', 't', 'b', {})
    const id = await lastMessageId(userId)
    expect((await runOnce(deps(), NOW)).messages).toBe(0)
    const m = await message(id)
    expect(m.status).toBe('pending')
    expect(m.attempts).toBe(1)
    expect(m.next_attempt_at.toISOString()).toBe(new Date(NOW.getTime() + 60_000).toISOString())
  })

  it('무효 토큰 기기는 지운다', async () => {
    const { userId } = await createTestUser(pool)
    await addDevice(userId)
    handler = () => ({ status: 410, reason: 'Unregistered' })
    await enqueuePush(pool, userId, 'comment', 't', 'b', {})
    await runOnce(deps(), NOW)
    expect((await pool.query('select 1 from devices where user_id = $1', [userId])).rowCount).toBe(0)
    expect((await message(await lastMessageId(userId))).last_error).toBe('no-device')
  })

  it('24시간 넘게 대기한 메시지는 보내지 않고 cancelled', async () => {
    const { userId } = await createTestUser(pool)
    await addDevice(userId)
    const id = (await pool.query(
      `insert into push_messages (user_id, kind, title, body, link, next_attempt_at, created_at)
       values ($1, 'comment', 't', 'b', '{}', $2, $2) returning id`,
      [userId, new Date(NOW.getTime() - 24 * HOUR - 60_000)])).rows[0].id
    await runOnce(deps(), NOW)
    expect(fake.requests).toHaveLength(0)
    expect((await message(id)).status).toBe('cancelled')
  })
})

describe('워커: 보낼 때 다시 확인', () => {
  const pending = async (userId: string, kind: string, actorId: string | null = null) => {
    await enqueuePush(pool, userId, kind as 'comment', 't', 'b', {}, actorId)
    return lastMessageId(userId)
  }

  it('종류별 알림을 꺼 두면 보내지 않고 muted로 닫는다. 운영 알림은 늘 보낸다', async () => {
    const { userId } = await createTestUser(pool)
    await addDevice(userId)
    await pool.query('update users set notify_follow_new = false, notify_comment = false, notify_new_follower = false where id = $1', [userId])
    const muted = [await pending(userId, 'new_routine'), await pending(userId, 'comment'), await pending(userId, 'new_follower')]
    const mod = await pending(userId, 'moderation')
    expect((await runOnce(deps(), NOW)).messages).toBe(1)
    for (const id of muted) expect(await message(id)).toMatchObject({ status: 'sent', last_error: 'muted' })
    expect((await message(mod)).status).toBe('sent')
    expect(fake.requests).toHaveLength(1)
  })

  it('받는 사람이 보낸 사람을 차단했거나 신고로 숨겼으면 cancelled', async () => {
    const { userId } = await createTestUser(pool)
    const blocked = await createTestUser(pool)
    const hidden = await createTestUser(pool)
    const other = await createTestUser(pool)
    await addDevice(userId)
    const a = await pending(userId, 'comment', blocked.userId)
    const b = await pending(userId, 'new_follower', hidden.userId)
    const c = await pending(userId, 'comment', other.userId)
    await pool.query('update users set notify_new_follower = true where id = $1', [userId])
    await pool.query('insert into blocks (user_id, blocked_id) values ($1, $2)', [userId, blocked.userId])
    await pool.query(`insert into viewer_hides (user_id, target_type, target_id) values ($1, 'user', $2)`, [userId, hidden.userId])
    expect((await runOnce(deps(), NOW)).messages).toBe(1)
    expect(await message(a)).toMatchObject({ status: 'cancelled', last_error: 'blocked' })
    expect(await message(b)).toMatchObject({ status: 'cancelled', last_error: 'blocked' })
    expect((await message(c)).status).toBe('sent')
  })

  it('댓글·팔로우·새 루틴 알림에 actor_id가 채워진다', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const author = await createTestUser(pool)
    const fan = await createTestUser(pool)
    await pool.query('update users set notify_new_follower = true where id = $1', [author.userId])
    await app.inject({ method: 'PUT', url: `/v1/users/${author.userId}/follow`, headers: fan.auth })
    const tid = (await app.inject({ method: 'POST', url: '/v1/templates', headers: author.auth, payload: {
      kind: 'cycle', name: '물 주기', emoji: '🪴', categoryId: 'travel', published: true,
      cycle: { unit: 'week', interval: 1, count: 10, title: '화분 물', body: '듬뿍' } } })).json().templateId
    await app.inject({ method: 'POST', url: `/v1/templates/${tid}/comments`, headers: fan.auth, payload: { body: '좋아요' } })
    const rows = (await pool.query('select kind, user_id, actor_id from push_messages order by kind')).rows
    expect(rows).toEqual([
      { kind: 'comment', user_id: author.userId, actor_id: fan.userId },
      { kind: 'new_follower', user_id: author.userId, actor_id: fan.userId },
      { kind: 'new_routine', user_id: fan.userId, actor_id: author.userId },
    ])
  })
})

describe('팔로워 새 루틴 알림', () => {
  const app = () => buildApp({ config: testConfig(), pool })
  const body = (published: boolean) => ({
    kind: 'cycle', name: '물 주기', emoji: '🪴', categoryId: 'travel', published,
    cycle: { unit: 'week', interval: 1, count: 10, title: '화분 물', body: '듬뿍' },
  })
  const follow = (userId: string, targetId: string) =>
    pool.query('insert into follows (user_id, target_id) values ($1, $2)', [userId, targetId])
  const announcements = async () =>
    (await pool.query(`select user_id, title, body, link from push_messages where kind = 'new_routine' order by user_id`)).rows

  it('공개 저장 때 알림을 켠 팔로워에게만 보내고, 다시 공개해도 또 보내지 않는다', async () => {
    const author = await createTestUser(pool)
    const on = await createTestUser(pool)
    const off = await createTestUser(pool)
    await pool.query('update users set notify_follow_new = false where id = $1', [off.userId])
    await follow(on.userId, author.userId)
    await follow(off.userId, author.userId)
    const nickname = (await pool.query('select nickname from users where id = $1', [author.userId])).rows[0].nickname

    const r = await app().inject({ method: 'POST', url: '/v1/templates', headers: author.auth, payload: body(true) })
    expect(r.statusCode).toBe(201)
    const templateId = r.json().templateId
    expect(await announcements()).toEqual([
      { user_id: on.userId, title: `${nickname}님의 새 루틴`, body: '🪴 물 주기', link: { type: 'template', id: templateId } },
    ])
    expect((await pool.query('select announced_at from templates where id = $1', [templateId])).rows[0].announced_at).not.toBeNull()

    // 비공개로 돌렸다가 다시 공개(Task 6의 공개 전환)해도 추가로 들어가지 않는다.
    await pool.query('update templates set published = false where id = $1', [templateId])
    await pool.query('update templates set published = true where id = $1', [templateId])
    await withTx(pool, (c) => announceTemplate(c, templateId))
    expect(await announcements()).toHaveLength(1)
  })

  it('비공개 저장은 알리지 않고, 나중에 처음 공개할 때 알린다', async () => {
    const author = await createTestUser(pool)
    const fan = await createTestUser(pool)
    await follow(fan.userId, author.userId)
    const templateId = (await app().inject({ method: 'POST', url: '/v1/templates', headers: author.auth, payload: body(false) }))
      .json().templateId
    expect(await announcements()).toHaveLength(0)
    await withTx(pool, (c) => announceTemplate(c, templateId))
    expect(await announcements()).toHaveLength(0)
    expect((await pool.query('select announced_at from templates where id = $1', [templateId])).rows[0].announced_at).toBeNull()

    await pool.query('update templates set published = true where id = $1', [templateId])
    await withTx(pool, (c) => announceTemplate(c, templateId))
    expect(await announcements()).toHaveLength(1)
  })

  it('작성자를 차단하거나 신고로 숨긴 팔로워에게는 보내지 않는다', async () => {
    const author = await createTestUser(pool)
    const blocker = await createTestUser(pool)
    const hider = await createTestUser(pool)
    const fan = await createTestUser(pool)
    for (const u of [blocker, hider, fan]) await follow(u.userId, author.userId)
    await pool.query('insert into blocks (user_id, blocked_id) values ($1, $2)', [blocker.userId, author.userId])
    await pool.query(`insert into viewer_hides (user_id, target_type, target_id) values ($1, 'user', $2)`, [hider.userId, author.userId])
    await app().inject({ method: 'POST', url: '/v1/templates', headers: author.auth, payload: body(true) })
    expect((await announcements()).map((m) => m.user_id)).toEqual([fan.userId])
  })
})

describe('startWorker: 처리 완료 기록 정리', () => {
  it('시작할 때 한 번 purgeResolved를 돌린다', async () => {
    const old = new Date(NOW.getTime() - 200 * 24 * HOUR)
    await pool.query(
      `insert into reports (target_type, target_id, reason, resolved_at) values ('user', gen_random_uuid(), 'spam', $1)`, [old])
    const w = startWorker(deps(), 10_000, () => NOW)
    for (let i = 0; i < 50 && (await pool.query('select 1 from reports')).rowCount; i++) {
      await new Promise((r) => setTimeout(r, 20))
    }
    await w.stop()
    expect((await pool.query('select 1 from reports')).rowCount).toBe(0)
  })
})
