import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import pg from 'pg'
import { exportPKCS8, generateKeyPair } from 'jose'
import { createApnsClient, type ApnsClient } from '../src/push/apns.js'
import { runOnce, startWorker } from '../src/push/worker.js'
import { resetDb, startFakeApns, testConfig, testPool, type FakeApnsRequest, noDataEnv } from './helpers.js'

const NOW = new Date('2026-12-06T12:00:00Z')
const HOUR = 3600_000
const MIN = 60_000

type Fake = Awaited<ReturnType<typeof startFakeApns>>
let pool: pg.Pool
let pool2: pg.Pool
let sandbox: Fake
let production: Fake
let client: ApnsClient
let handler: (req: FakeApnsRequest) => { status: number; reason?: string }
let userId: string
let routineId: string

beforeEach(async () => {
  pool = testPool()
  pool2 = testPool()
  await resetDb(pool)
  handler = () => ({ status: 200 })
  const { privateKey } = await generateKeyPair('ES256', { extractable: true })
  const keyP8 = await exportPKCS8(privateKey)
  sandbox = await startFakeApns((r) => handler(r))
  production = await startFakeApns((r) => handler(r))
  client = createApnsClient({ ...testConfig().apns, keyP8, sandboxHost: sandbox.url, productionHost: production.url })
  userId = (await pool.query('insert into users default values returning id')).rows[0].id
  routineId = (await pool.query('insert into routines (user_id, name) values ($1, $2) returning id', [userId, 'r'])).rows[0].id
})

afterEach(async () => {
  await client.close()
  await sandbox.close()
  await production.close()
  await pool.end()
  await pool2.end()
})

const deps = () => ({ pool, apns: client, data: noDataEnv() })
const sentCount = () => sandbox.requests.length + production.requests.length

async function addDevice(token: string, environment: 'sandbox' | 'production' = 'production') {
  await pool.query('insert into devices (user_id, apns_token, environment) values ($1,$2,$3)', [userId, token, environment])
}
async function addDelivery(sendAt: Date, nextAttemptAt: Date = sendAt): Promise<string> {
  const r = await pool.query(
    `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at)
     values ($1,$2,'t','b','완료',$3,$4) returning id`,
    [routineId, userId, sendAt, nextAttemptAt],
  )
  return r.rows[0].id
}
async function row(id: string) {
  return (await pool.query('select * from deliveries where id = $1', [id])).rows[0]
}
async function tokens(): Promise<string[]> {
  return (await pool.query('select apns_token from devices order by apns_token')).rows.map((r) => r.apns_token)
}

describe('push worker', () => {
  it('워커 두 개를 동시에 돌려도 50건을 한 번씩만 보낸다', async () => {
    await addDevice('tok')
    for (let i = 0; i < 50; i++) await addDelivery(new Date(NOW.getTime() - i * 1000))
    const deps2 = { pool: pool2, apns: client, data: noDataEnv() }
    await Promise.all([
      runOnce(deps(), NOW, 10), runOnce(deps2, NOW, 10), runOnce(deps(), NOW, 10),
      runOnce(deps2, NOW, 10), runOnce(deps(), NOW, 10), runOnce(deps2, NOW, 10),
    ])
    // 건너뛴 행이 남았을 수 있으니 남은 것을 마저 처리한다.
    while ((await pool.query("select 1 from deliveries where status='pending'")).rowCount) await runOnce(deps(), NOW, 10)
    const ids = production.requests.map((r) => r.headers['apns-collapse-id'])
    expect(ids).toHaveLength(50)
    expect(new Set(ids).size).toBe(50)
    expect((await pool.query("select count(*)::int n from deliveries where status='sent'")).rows[0].n).toBe(50)
  })

  it('예정보다 6시간 1분 지난 알림은 보내지 않고 expired', async () => {
    await addDevice('tok')
    const id = await addDelivery(new Date(NOW.getTime() - 6 * HOUR - MIN))
    const res = await runOnce(deps(), NOW)
    expect(res).toEqual({ sent: 0, expired: 1, retried: 0, failed: 0, messages: 0 })
    expect(sentCount()).toBe(0)
    expect((await row(id)).status).toBe('expired')
  })

  it('예정보다 5시간 59분 지난 알림은 보낸다', async () => {
    await addDevice('tok')
    const sendAt = new Date(NOW.getTime() - 5 * HOUR - 59 * MIN)
    const id = await addDelivery(sendAt)
    const res = await runOnce(deps(), NOW)
    expect(res.sent).toBe(1)
    const r = await row(id)
    expect(r.status).toBe('sent')
    expect(r.sent_at.toISOString()).toBe(NOW.toISOString())
    const h = production.requests[0].headers
    expect(h['apns-collapse-id']).toBe(id)
    expect(h['apns-expiration']).toBe(String(Math.floor((sendAt.getTime() + 6 * HOUR) / 1000)))
  })

  it('아직 때가 안 된 알림은 건드리지 않는다', async () => {
    await addDevice('tok')
    const id = await addDelivery(new Date(NOW.getTime() + MIN))
    await runOnce(deps(), NOW)
    expect(sentCount()).toBe(0)
    expect((await row(id)).status).toBe('pending')
  })

  it('Unregistered 응답이면 기기를 지우고 발송은 failed(no-device)', async () => {
    await addDevice('tok')
    handler = () => ({ status: 410, reason: 'Unregistered' })
    const id = await addDelivery(NOW)
    const res = await runOnce(deps(), NOW)
    expect(res.failed).toBe(1)
    const r = await row(id)
    expect(r.status).toBe('failed')
    expect(r.last_error).toBe('no-device')
    expect(await tokens()).toEqual([])
  })

  it('기기가 없으면 failed(no-device)', async () => {
    const id = await addDelivery(NOW)
    await runOnce(deps(), NOW)
    const r = await row(id)
    expect(r.status).toBe('failed')
    expect(r.last_error).toBe('no-device')
  })

  it('503이면 attempts=1, next_attempt_at=now+60초', async () => {
    await addDevice('tok')
    handler = () => ({ status: 503, reason: 'ServiceUnavailable' })
    const id = await addDelivery(NOW)
    const res = await runOnce(deps(), NOW)
    expect(res.retried).toBe(1)
    const r = await row(id)
    expect(r.status).toBe('pending')
    expect(r.attempts).toBe(1)
    expect(r.next_attempt_at.toISOString()).toBe(new Date(NOW.getTime() + 60_000).toISOString())
  })

  it('503이 다섯 번이면 failed', async () => {
    await addDevice('tok')
    handler = () => ({ status: 503, reason: 'ServiceUnavailable' })
    const id = await addDelivery(NOW)
    let now = NOW
    let last
    for (let i = 0; i < 5; i++) {
      last = await runOnce(deps(), now)
      now = new Date(now.getTime() + 10 * MIN)
    }
    expect(last).toEqual({ sent: 0, expired: 0, retried: 0, failed: 1, messages: 0 })
    const r = await row(id)
    expect(r.status).toBe('failed')
    expect(r.attempts).toBe(5)
    expect(r.last_error).toBe('503 ServiceUnavailable')
    expect(production.requests).toHaveLength(5)
  })

  it('기기 두 대 중 하나만 무효면 sent이고 무효 기기만 지운다', async () => {
    await addDevice('good')
    await addDevice('bad')
    handler = (req) => (req.path.endsWith('/bad') ? { status: 410, reason: 'Unregistered' } : { status: 200 })
    const id = await addDelivery(NOW)
    await runOnce(deps(), NOW)
    expect((await row(id)).status).toBe('sent')
    expect(await tokens()).toEqual(['good'])
  })

  it('sandbox 기기가 BadDeviceToken을 받아도 production 기기는 지우지 않는다', async () => {
    await addDevice('sb', 'sandbox')
    await addDevice('prod', 'production')
    handler = (req) => (req.path.endsWith('/sb') ? { status: 400, reason: 'BadDeviceToken' } : { status: 200 })
    const id = await addDelivery(NOW)
    await runOnce(deps(), NOW)
    expect(sandbox.requests).toHaveLength(1)
    expect(production.requests).toHaveLength(1)
    expect((await row(id)).status).toBe('sent')
    expect(await tokens()).toEqual(['prod'])
  })

  it('ok 없이 fail만 있으면 failed이고 첫 fail 사유를 남긴다', async () => {
    await addDevice('tok')
    handler = () => ({ status: 400, reason: 'BadCollapseId' })
    const id = await addDelivery(NOW)
    await runOnce(deps(), NOW)
    const r = await row(id)
    expect(r.status).toBe('failed')
    expect(r.last_error).toBe('400 BadCollapseId')
    expect(await tokens()).toEqual(['tok'])
  })

  it('발송 중인 행에도 완료 기록 삽입이 막히지 않는다', async () => {
    await addDevice('tok')
    const id = await addDelivery(NOW)
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let started!: () => void
    const startedP = new Promise<void>((r) => (started = r))
    const slow: ApnsClient = {
      send: async () => { started(); await gate; return { kind: 'ok' } },
      close: async () => {},
    }
    const run = runOnce({ pool, apns: slow, data: noDataEnv() }, NOW)
    await startedP
    const insert = pool2.query(
      `insert into completions (delivery_id, user_id, source, completed_at) values ($1,$2,'phone',now())`,
      [id, userId],
    ).then(() => 'inserted')
    const timeout = new Promise((r) => setTimeout(() => r('blocked'), 1000))
    const outcome = await Promise.race([insert, timeout])
    release()
    await run
    await insert
    expect(outcome).toBe('inserted')
    expect((await row(id)).status).toBe('sent')
  })

  it('shouldStop이 true가 되면 진행 중인 한 건만 마치고 멈춘다', async () => {
    await addDevice('tok')
    const first = await addDelivery(new Date(NOW.getTime() - 2 * MIN))
    const second = await addDelivery(new Date(NOW.getTime() - MIN))
    let stop = false
    const stopAfterSend: ApnsClient = {
      send: async () => { stop = true; return { kind: 'ok' } },
      close: async () => {},
    }
    const res = await runOnce({ pool, apns: stopAfterSend, data: noDataEnv() }, NOW, 100, () => stop)
    expect(res).toEqual({ sent: 1, expired: 0, retried: 0, failed: 0, messages: 0 })
    expect((await row(first)).status).toBe('sent')
    expect((await row(second)).status).toBe('pending')
  })

  it('stop()은 진행 중인 발송 한 건이 끝난 뒤 돌아온다', async () => {
    await addDevice('tok')
    await addDelivery(new Date(NOW.getTime() - MIN))
    const later = await addDelivery(NOW)
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let started!: () => void
    const startedP = new Promise<void>((r) => (started = r))
    const slow: ApnsClient = {
      send: async () => { started(); await gate; return { kind: 'ok' } },
      close: async () => {},
    }
    const w = startWorker({ pool, apns: slow, data: noDataEnv() }, 10_000, () => NOW)
    await startedP
    let stopped = false
    const stopP = w.stop().then(() => { stopped = true })
    await new Promise((r) => setTimeout(r, 50))
    expect(stopped).toBe(false)
    release()
    await stopP
    expect(stopped).toBe(true)
    expect((await pool.query("select status from deliveries order by send_at")).rows.map((r) => r.status)).toEqual(['sent', 'pending'])
    expect((await row(later)).status).toBe('pending')
  })
})
