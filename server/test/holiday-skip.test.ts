import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import type pg from 'pg'
import { exportPKCS8, generateKeyPair } from 'jose'
import { buildApp } from '../src/app.js'
import { createApnsClient, type ApnsClient } from '../src/push/apns.js'
import { runOnce } from '../src/push/worker.js'
import { createTestUser, resetDb, startFakeApns, testConfig, testPool, noDataEnv } from './helpers.js'

let pool: pg.Pool
let fake: Awaited<ReturnType<typeof startFakeApns>>
let client: ApnsClient

beforeAll(() => { pool = testPool() })
afterAll(async () => { await pool.end() })
beforeEach(async () => {
  await resetDb(pool)
  const { privateKey } = await generateKeyPair('ES256', { extractable: true })
  fake = await startFakeApns(() => ({ status: 200 }))
  client = createApnsClient({ ...testConfig().apns, keyP8: await exportPKCS8(privateKey), sandboxHost: fake.url, productionHost: fake.url })
})
afterEach(async () => {
  await client.close()
  await fake.close()
})

const deps = () => ({ pool, apns: client, data: noDataEnv() })
const HOLIDAY_SEND = new Date('2026-12-25T00:00:00Z') // 서울 09:00

async function setup(opts: { skip?: boolean; tz?: string; holiday?: boolean; sendAt?: Date; deferredUntil?: Date; dnd?: [number, number] } = {}) {
  const u = await createTestUser(pool)
  await pool.query(`insert into devices (user_id, apns_token, environment) values ($1,$2,'production')`, [u.userId, `tok-${u.userId}`])
  if (opts.dnd) await pool.query('update users set dnd_start = $2, dnd_end = $3 where id = $1', [u.userId, opts.dnd[0], opts.dnd[1]])
  if (opts.holiday ?? true) await pool.query(`insert into holidays (day, name) values ('2026-12-25', '성탄절')`)
  const sendAt = opts.sendAt ?? HOLIDAY_SEND
  // 주기형 3회(24·25·26일). 가운데 회차가 시험 대상이다.
  const routineId = (await pool.query(
    `insert into routines (user_id, name, kind, emoji, start_date, notify_minutes, time_zone, cycle_unit, cycle_interval, cycle_count,
                           cycle_title, cycle_body, skip_holidays)
     values ($1, '약', 'cycle', '💊', '2026-12-24', 540, $2, 'day', 1, 3, '{{회차}}회차', '복용', $3) returning id`,
    [u.userId, opts.tz ?? 'Asia/Seoul', opts.skip ?? true])).rows[0].id
  const add = async (k: number, at: Date, status: string, deferred: Date | null = null) =>
    (await pool.query(
      `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at, deferred_until, unit_key, status)
       values ($1,$2,$3,'복용','완료',$4,$4,$5,$6,$7) returning id`,
      [routineId, u.userId, `${k}회차`, at, deferred, `cycle:${k}`, status])).rows[0].id as string
  await add(1, new Date('2026-12-24T00:00:00Z'), 'sent')
  const id = await add(2, sendAt, 'pending', opts.deferredUntil ?? null)
  await add(3, new Date('2026-12-26T00:00:00Z'), 'pending')
  return { u, routineId, id }
}
const row = async (id: string) =>
  (await pool.query('select status, last_error, data_values from deliveries where id = $1', [id])).rows[0]

describe('워커: 공휴일 건너뛰기', () => {
  it('skips on holiday', async () => {
    const { id } = await setup()
    await runOnce(deps(), HOLIDAY_SEND)
    expect(await row(id)).toEqual({ status: 'skipped', last_error: 'holiday', data_values: null })
    expect(fake.requests).toHaveLength(0)
  })

  it('sends when off', async () => {
    const { id } = await setup({ skip: false })
    await runOnce(deps(), HOLIDAY_SEND)
    expect((await row(id)).status).toBe('sent')
    expect(fake.requests).toHaveLength(1)
  })

  it('sends when list missing', async () => {
    const { id } = await setup({ holiday: false })
    await runOnce(deps(), HOLIDAY_SEND)
    expect((await row(id)).status).toBe('sent')
  })

  it('uses routine time zone', async () => {
    const at = new Date('2026-12-24T15:30:00Z')
    const seoul = await setup({ sendAt: at })
    const la = await setup({ sendAt: at, tz: 'America/Los_Angeles', holiday: false })
    await runOnce(deps(), at)
    expect((await row(seoul.id)).status).toBe('skipped')
    expect((await row(la.id)).status).toBe('sent')
  })

  it('uses send_at not deferred time', async () => {
    const sendAt = new Date('2026-12-24T14:50:00Z') // 서울 24일 23:50
    const { id } = await setup({ sendAt, deferredUntil: new Date('2026-12-25T00:00:00Z') })
    await runOnce(deps(), new Date('2026-12-25T00:00:00Z'))
    expect((await row(id)).status).toBe('sent')
  })

  it('holiday skip excluded from rate', async () => {
    const { u, routineId, id } = await setup()
    await runOnce(deps(), HOLIDAY_SEND)
    const detail = (await buildApp({ config: testConfig(), pool })
      .inject({ method: 'GET', url: `/v1/routines/${routineId}`, headers: u.auth })).json()
    expect(detail.units[1]).toMatchObject({ state: 'skipped', deliveryId: id })
    expect(detail.progress.total).toBe(2) // 1·3회차만 센다
  })
})
