import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { buildApp } from '../src/app.js'
import { dataEnvFromConfig } from '../src/data/registry.js'
import type { ApnsClient, ApnsResult, SendOptions } from '../src/push/apns.js'
import { fixedState, liveState, runCards, runUpdates, startLive, type LiveDeps } from '../src/push/live.js'
import { runOnce } from '../src/push/worker.js'
import { seedOfficial } from '../src/seed.js'
import { createTestUser, resetDb, startFakeHttp, testConfig, testPool, type FakeHttpResponse } from './helpers.js'

const NOW = new Date('2026-12-26T23:12:00Z') // 서울 08:12
const at = (sec: number) => new Date(NOW.getTime() + sec * 1000)

let pool: pg.Pool
beforeAll(() => { pool = testPool() })
afterAll(async () => { await pool.end() })
beforeEach(async () => { await resetDb(pool) })
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const c of cleanups.splice(0)) await c() })

const build = () => buildApp({ config: testConfig(), pool })

type Sent = { token: string; payload: any; opts: SendOptions }
function fakeApns() {
  const all: Sent[] = []
  const results = new Map<string, ApnsResult>()
  const client: ApnsClient = {
    async send(token, _env, payload, opts) { all.push({ token, payload, opts }); return results.get(token) ?? { kind: 'ok' } },
    async close() {},
  }
  return { client, all, results, live: () => all.filter((s) => s.opts.live), take: () => all.splice(0) }
}

// 서울 버스 API 흉내. arr는 [arrmsg1, arrmsg2], null이면 결과 없음, 'fail'이면 500.
async function setup(o: { limits?: Partial<LiveDeps['live']['limits']>; sources?: string[] } = {}) {
  const bus = { arr: ['3분12초후[1번째 전]', '12분후[5번째 전]'] as [string, string] | null | 'fail', calls: 0 }
  const fake = await startFakeHttp((): FakeHttpResponse => {
    bus.calls++
    if (bus.arr === 'fail') return { status: 500 }
    if (bus.arr === null) return { status: 200, body: { msgHeader: { headerCd: '4' } } }
    return { status: 200, body: { msgHeader: { headerCd: '0' }, msgBody: { itemList: [{ busRouteId: 'R1', arrmsg1: bus.arr[0], arrmsg2: bus.arr[1] }] } } }
  })
  cleanups.push(fake.close)
  const base = testConfig()
  const data = { ...dataEnvFromConfig({ ...base, data: { ...base.data, sources: ['bus'], bases: { ...base.data.bases, seoulBus: fake.url } } }) }
  const apns = fakeApns()
  const deps: LiveDeps = {
    pool, apns: apns.client, data,
    live: { sources: o.sources ?? ['bus'], limits: { ...base.live.limits, ...o.limits } },
  }
  await pool.query(`insert into data_options (source, input, code, name) values ('bus', 'stop', 'S1', '정류장') on conflict do nothing`)
  return { bus, apns, deps }
}

const BUS = {
  source: 'bus', inputs: { stop: { mode: 'pick', value: 'S1' }, route: { mode: 'pick', value: 'R1' } },
  values: [{ key: 'next', label: '다음 버스' }], condition: null, fallback: { title: '버스 시간', body: '확인하세요' }, detail: '',
}

async function device(userId: string, name = 'phone', liveToken: string | null = `start-${name}`) {
  await pool.query(`insert into devices (user_id, apns_token, environment, live_start_token) values ($1, $2, 'production', $3)`, [userId, name, liveToken])
}

async function routine(userId: string, o: { live?: boolean; workflow?: object } = {}) {
  const { rows } = await pool.query(
    `insert into routines (user_id, name, emoji, kind, button_label, live, workflow, time_zone, cycle_unit, cycle_interval, cycle_count, start_date, notify_minutes)
     values ($1, '적금', '🏠', 'cycle', '했어요', $2, $3, 'Asia/Seoul', 'day', 1, 100, '2026-12-01', 0) returning id`,
    [userId, o.live ?? true, o.workflow ?? null])
  return rows[0].id as string
}

async function delivery(userId: string, routineId: string, when: Date, n = 1, title = '2회차 납입할 차례예요', body = '10만원') {
  const { rows } = await pool.query(
    `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at, unit_key)
     values ($1, $2, $3, $4, '했어요', $5, $5, $6) returning id`, [routineId, userId, title, body, when, `cycle:${n}`])
  return rows[0].id as string
}

const cards = async () => (await pool.query('select * from live_activities order by created_at')).rows

describe('카드 시작', () => {
  it('일반 알림과 별도로 소리 없는 시작 푸시를 보낸다', async () => {
    const { apns, deps } = await setup()
    const me = await createTestUser(pool)
    await device(me.userId)
    const r = await routine(me.userId)
    const d = await delivery(me.userId, r, NOW)
    await runOnce(deps, NOW)
    expect(apns.take().map((s) => s.opts.live ?? false)).toEqual([false])
    await runCards(deps, NOW)
    const [s] = apns.take()
    expect(s!.token).toBe('start-phone')
    expect(s!.opts).toMatchObject({ live: true, priority: 10 })
    expect(s!.payload.aps).toEqual({
      timestamp: NOW.getTime() / 1000, event: 'start', 'attributes-type': 'RoutineActivityAttributes',
      attributes: {
        deliveryId: d, routineId: r, unitKey: 'cycle:1', hasData: false, emoji: '🏠', title: '적금', buttonLabel: '했어요',
        expiresAt: NOW.getTime() / 1000 + 8 * 3600,
      },
      'content-state': { text: '2회차 납입할 차례예요\n10만원', short: null, asOf: null, live: false },
      'input-push-token': 1,
      alert: { title: '적금', body: '2회차 납입할 차례예요\n10만원' },
    })
    await runCards(deps, at(60))
    expect(apns.take()).toEqual([]) // 한 번만 시작한다
  })

  it('제목에 루틴 이름이 있으면 이름을 되풀이하지 않는다', async () => {
    const { apns, deps } = await setup()
    const me = await createTestUser(pool)
    await device(me.userId)
    await delivery(me.userId, await routine(me.userId), NOW, 1, '적금 · D-3', '서류 준비')
    await runOnce(deps, NOW)
    await runCards(deps, NOW)
    const { aps } = apns.live()[0]!.payload
    expect([aps.attributes.title, aps['content-state'].text]).toEqual(['적금 · D-3', '서류 준비'])
  })

  it('꺼진 루틴, 토큰 없는 기기, 알림 끔, 연결로 받은 알림, 방해 금지는 카드가 없다', async () => {
    const { deps } = await setup()
    const off = await createTestUser(pool)
    await device(off.userId, 'a')
    await delivery(off.userId, await routine(off.userId, { live: false }), NOW)
    const noToken = await createTestUser(pool)
    await device(noToken.userId, 'b', null)
    await delivery(noToken.userId, await routine(noToken.userId), NOW)
    const muted = await createTestUser(pool)
    await pool.query('update users set notify_routine = false where id = $1', [muted.userId])
    await device(muted.userId, 'c')
    await delivery(muted.userId, await routine(muted.userId), NOW)
    const received = await createTestUser(pool)
    await device(received.userId, 'd')
    const rr = await routine(received.userId)
    await pool.query('update routines set sender_id = $2 where id = $1', [rr, off.userId])
    await delivery(received.userId, rr, NOW)
    const quiet = await createTestUser(pool)
    await pool.query(`update users set time_zone = 'Asia/Seoul', dnd_start = 0, dnd_end = 1200 where id = $1`, [quiet.userId])
    await device(quiet.userId, 'e')
    await delivery(quiet.userId, await routine(quiet.userId), NOW)
    await runOnce(deps, NOW)
    expect(await cards()).toEqual([])
  })

  it('무효 시작 토큰은 그 토큰만 지우고 기기는 남긴다. 일시 오류는 다시 시도한다', async () => {
    const { apns, deps } = await setup()
    const me = await createTestUser(pool)
    await device(me.userId, 'bad')
    await device(me.userId, 'busy')
    await delivery(me.userId, await routine(me.userId), NOW)
    await runOnce(deps, NOW)
    apns.results.set('start-bad', { kind: 'invalid-token', reason: '410' })
    apns.results.set('start-busy', { kind: 'retry', reason: '503' })
    await runCards(deps, NOW)
    expect((await pool.query('select apns_token, live_start_token from devices order by apns_token')).rows).toEqual([
      { apns_token: 'bad', live_start_token: null }, { apns_token: 'busy', live_start_token: 'start-busy' }])
    apns.results.clear()
    apns.take()
    await runCards(deps, at(5))
    expect(apns.take()).toEqual([])
    await runCards(deps, at(11))
    expect(apns.take().map((s) => s.token)).toEqual(['start-busy'])
    expect((await cards()).map((c) => c.started)).toEqual([true])
    expect((await pool.query('select status from deliveries')).rows).toEqual([{ status: 'sent' }])
  })

  it('긴 글도 4KB 안에 넣는다', async () => {
    const { apns, deps } = await setup()
    const me = await createTestUser(pool)
    await device(me.userId)
    await delivery(me.userId, await routine(me.userId), NOW, 1, '제목', '가'.repeat(3000))
    await runOnce(deps, NOW)
    await runCards(deps, NOW)
    expect(Buffer.byteLength(JSON.stringify(apns.live()[0]!.payload))).toBeLessThanOrEqual(4096)
  })
})

describe('카드 끝', () => {
  // 시작하고 갱신 토큰까지 올라온 카드
  async function started() {
    const s = await setup()
    const me = await createTestUser(pool)
    await device(me.userId)
    const r = await routine(me.userId)
    const d = await delivery(me.userId, r, NOW)
    await runOnce(s.deps, NOW)
    await runCards(s.deps, NOW)
    await pool.query(`update live_activities set update_token = 'upd'`)
    s.apns.take()
    return { ...s, me, r, d }
  }
  const expectEnded = async (s: Awaited<ReturnType<typeof started>>, when: Date) => {
    await runCards(s.deps, when)
    const [e] = s.apns.take()
    expect(e!.token).toBe('upd')
    expect(e!.payload.aps).toMatchObject({ event: 'end', 'dismissal-date': Math.floor(when.getTime() / 1000) - 1 })
    expect(await cards()).toEqual([])
  }

  it('완료하면 끝낸다', async () => {
    const s = await started()
    await runCards(s.deps, at(3))
    expect(s.apns.take()).toEqual([])
    const r = await build().inject({ method: 'POST', url: '/v1/completions', headers: s.me.auth,
      payload: { deliveryId: s.d, source: 'watch', completedAt: at(4).toISOString() } })
    expect(r.statusCode).toBe(201)
    await expectEnded(s, at(5))
  })

  it.each([
    ['내일 다시', (s: any) => pool.query(`insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at, unit_key, snoozed_from)
        values ($1, $2, 't', 'b', 'x', $3, $3, 'cycle:1', $4)`, [s.r, s.me.userId, at(86400), s.d])],
    ['삭제', (s: any) => pool.query(`update routines set status = 'deleted' where id = $1`, [s.r])],
    ['스위치 끔', (s: any) => pool.query('update routines set live = false where id = $1', [s.r])],
  ])('%s이면 끝낸다', async (_n, act) => {
    const s = await started()
    await act(s)
    await expectEnded(s, at(5))
  })

  it('8시간이 지나면 끝낸다', async () => {
    const s = await started()
    await runCards(s.deps, at(8 * 3600 - 1))
    expect(s.apns.take()).toEqual([])
    await expectEnded(s, at(8 * 3600))
  })

  it('같은 루틴의 새 알림이 나가면 이전 카드를 끝내고 새로 띄운다', async () => {
    const s = await started()
    const d2 = await delivery(s.me.userId, s.r, at(60), 2)
    await runOnce(s.deps, at(60))
    s.apns.take()
    await runCards(s.deps, at(60))
    expect(s.apns.take().map((x) => [x.token, x.payload.aps.event])).toEqual([['upd', 'end'], ['start-phone', 'start']])
    expect((await cards()).map((c) => c.delivery_id)).toEqual([d2])
  })

  it('종료가 일시 실패하면 다시 보내고, 토큰이 없던 카드는 늦게 온 토큰에 404로 답한다', async () => {
    const s = await started()
    await pool.query('update routines set live = false')
    s.apns.results.set('upd', { kind: 'retry', reason: '503' })
    await runCards(s.deps, at(5))
    expect(await cards()).toHaveLength(1)
    s.apns.results.clear()
    s.apns.take()
    await expectEnded(s, at(16))

    const late = await build().inject({ method: 'POST', url: '/v1/live-activities', headers: s.me.auth,
      payload: { apnsToken: 'phone', deliveryId: s.d, token: 'late' } })
    expect(late.statusCode).toBe(404)
  })
})

describe('버스 갱신', () => {
  async function busCard(o: Parameters<typeof setup>[0] = {}) {
    const s = await setup(o)
    const me = await createTestUser(pool)
    await device(me.userId)
    const r = await routine(me.userId, { workflow: BUS })
    const d = await delivery(me.userId, r, NOW, 1, '버스 {{다음 버스}} 뒤', '')
    await runOnce(s.deps, NOW)
    s.apns.take()
    await runCards(s.deps, NOW)
    const start = s.apns.take()[0]
    const token = (value = 'upd') => build().inject({ method: 'POST', url: '/v1/live-activities', headers: me.auth,
      payload: { apnsToken: 'phone', deliveryId: d, token: value } })
    // 라우트는 실제 시각을 쓰므로 테스트 시각으로 맞춘다.
    const ready = async () => { expect((await token()).statusCode).toBe(204); await pool.query('update live_activities set next_at = $1', [NOW]) }
    return { ...s, me, r, d, start, ready }
  }

  it('고정 문장으로 시작하고, 토큰이 온 뒤 갱신하며, 바뀌거나 2분이 되면 보낸다', async () => {
    const s = await busCard()
    expect(s.start!.payload.aps['content-state']).toEqual({ text: '08:12에 3분 뒤 도착', short: null, asOf: null, live: false })
    expect(s.start!.payload.aps.attributes).toMatchObject({ hasData: true, expiresAt: NOW.getTime() / 1000 + 1800 })
    await runUpdates(s.deps, at(3))
    expect(s.apns.take()).toEqual([]) // 토큰이 없으면 갱신하지 않는다
    await s.ready()
    const calls = s.bus.calls

    await runUpdates(s.deps, at(5)) // 60초 안의 캐시를 쓴다
    expect(s.bus.calls).toBe(calls)
    let [u] = s.apns.take()
    expect(u!.payload.aps).toEqual({
      timestamp: at(5).getTime() / 1000, event: 'update', 'stale-date': at(180).getTime() / 1000,
      'content-state': { text: '3분 뒤 · 그다음 12분', short: '3분', asOf: '08:12', live: true },
    })
    expect(u!.opts).toMatchObject({ live: true, priority: 10 }) // 처음 3분 이하

    await runUpdates(s.deps, at(66)) // 새로 받았지만 같은 값
    expect(s.bus.calls).toBe(calls + 1)
    expect(s.apns.take()).toEqual([])
    await runUpdates(s.deps, at(127)) // 같은 값이라도 기준 시각을 새로 한다
    ;[u] = s.apns.take()
    expect(u!.payload.aps['content-state'].asOf).toBe('08:14')
    expect(u!.opts.priority).toBe(5)

    s.bus.arr = ['곧 도착', '운행종료']
    await runUpdates(s.deps, at(188))
    ;[u] = s.apns.take()
    expect(u!.payload.aps['content-state']).toMatchObject({ text: '곧 도착', short: '곧' })
  })

  it('도착 예정 없음은 알리고 계속 확인한다. 장애면 보내지 않고 일반 캐시도 건드리지 않는다', async () => {
    const s = await busCard()
    await s.ready()
    await runUpdates(s.deps, at(5))
    s.apns.take()
    s.bus.arr = 'fail'
    await runUpdates(s.deps, at(66))
    expect(s.apns.take()).toEqual([])
    s.bus.arr = null
    await runUpdates(s.deps, at(127))
    expect(s.apns.take()[0]!.payload.aps['content-state']).toEqual({ text: '지금은 도착 예정 정보가 없어요', short: null, asOf: '08:14', live: true })
    expect((await pool.query('select values, failed_at from data_cache')).rows).toEqual([{ values: { next: 3, second: 12 }, failed_at: null }])
    s.bus.arr = ['7분후', '']
    await runUpdates(s.deps, at(188))
    expect(s.apns.take()[0]!.payload.aps['content-state'].text).toBe('7분 뒤')
  })

  it('하루 상한에 걸리면 마지막 값을 시각과 함께 못 박고 멈춘다', async () => {
    const s = await busCard({ limits: { seoulBus: 1 } })
    await s.ready()
    await runUpdates(s.deps, at(5))
    await runUpdates(s.deps, at(66))
    s.apns.take()
    await runUpdates(s.deps, at(127))
    const { aps } = s.apns.take()[0]!.payload
    expect(aps['content-state']).toEqual({ text: '08:13에 3분 뒤 도착', short: null, asOf: null, live: false })
    expect(aps['stale-date']).toBeUndefined()
    await runUpdates(s.deps, at(300))
    expect(s.apns.take()).toEqual([])
    expect((await pool.query('select provider, day::text, n from live_api_calls')).rows).toEqual([{ provider: 'seoulBus', day: '2026-12-27', n: 1 }])
  })

  it('갱신을 끈 소스는 고정 문장 그대로 두고 30분 뒤 끝낸다', async () => {
    const s = await busCard({ sources: [] })
    await s.ready()
    await runUpdates(s.deps, at(66))
    expect(s.apns.take()).toEqual([])
    await runCards(s.deps, at(1799))
    expect(s.apns.take()).toEqual([])
    await runCards(s.deps, at(1800))
    expect(s.apns.take()[0]!.payload.aps.event).toBe('end')
  })

  it('같은 정류장·노선의 카드 여러 장은 한 번만 부른다', async () => {
    const s = await busCard()
    const other = await createTestUser(pool)
    await device(other.userId, 'phone2')
    await delivery(other.userId, await routine(other.userId, { workflow: BUS }), at(1), 1, '버스 {{다음 버스}} 뒤', '')
    await runOnce(s.deps, at(1))
    await runCards(s.deps, at(1))
    await pool.query(`update live_activities set update_token = id::text, next_at = $1`, [at(70)])
    s.apns.take()
    const calls = s.bus.calls
    await runUpdates(s.deps, at(70))
    expect(s.bus.calls).toBe(calls + 1)
    expect(s.apns.take()).toHaveLength(2)
  })

  it('도착 정보가 없어 기본 문구로 나가면 카드를 띄우지 않는다', async () => {
    const s = await setup()
    s.bus.arr = null
    const me = await createTestUser(pool)
    await device(me.userId)
    await delivery(me.userId, await routine(me.userId, { workflow: BUS }), NOW, 1, '버스 {{다음 버스}} 뒤', '')
    await runOnce(s.deps, NOW)
    expect(s.apns.take()[0]!.payload.aps.alert.title).toBe('버스 시간')
    expect(await cards()).toEqual([])
  })
})

it('문구: 곧 도착과 두 번째 차', () => {
  expect(fixedState(0, NOW, null).text).toBe('08:12에 곧 도착')
  expect(liveState({ next: 5 }, NOW, 'Asia/Seoul')).toEqual({ text: '5분 뒤', short: '5분', asOf: '08:12', live: true })
})

it('느린 외부 API가 카드 시작을 막지 않고, stop으로 멈춘다', async () => {
  const slow = await startFakeHttp(() => ({ status: 200, body: {}, delayMs: 1500 }))
  cleanups.push(slow.close)
  const { apns, deps } = await setup()
  deps.data = { ...deps.data, bases: { ...deps.data.bases, seoulBus: slow.url } }
  const me = await createTestUser(pool)
  await device(me.userId)
  const now = new Date()
  const b = await delivery(me.userId, await routine(me.userId, { workflow: BUS }), now)
  await pool.query(
    `insert into live_activities (delivery_id, device_id, created_at, expires_at, state, source, inputs, next_at, started, update_token)
     select $1, id, $2, $3, $4, 'bus', '{"stop":"S1","route":"R1"}', $2, true, 'upd' from devices`,
    [b, now, new Date(now.getTime() + 600_000), JSON.stringify(fixedState(3, now, null))])
  const live = startLive(deps, 50)
  cleanups.push(() => live.stop())
  await new Promise((r) => setTimeout(r, 150)) // 갱신 루프가 느린 응답을 기다리는 중
  const d = await delivery(me.userId, await routine(me.userId), now)
  await pool.query(
    `insert into live_activities (delivery_id, device_id, created_at, expires_at, state, next_at)
     select $1, id, $2, $3, $4, $2 from devices`, [d, now, new Date(now.getTime() + 600_000), JSON.stringify(fixedState(3, now, null))])
  await new Promise((r) => setTimeout(r, 500))
  expect(apns.all.map((s) => s.payload.aps.event)).toEqual(['start'])
})

describe('경로와 설정', () => {
  it('토큰은 자기 기기에만 저장되고, 옛 행의 같은 토큰은 지운다', async () => {
    const app = build()
    const me = await createTestUser(pool)
    const other = await createTestUser(pool)
    await device(me.userId, 'old', 'T')
    await device(me.userId, 'new', null)
    const put = (auth: Record<string, string>, payload: object) => app.inject({ method: 'PUT', url: '/v1/devices/live-token', headers: auth, payload })
    expect((await put(other.auth, { apnsToken: 'new', token: 'T' })).statusCode).toBe(404)
    expect((await put(me.auth, { apnsToken: 'new', token: 'T' })).statusCode).toBe(204)
    const tokens = async () => Object.fromEntries((await pool.query('select apns_token, live_start_token from devices')).rows.map((r) => [r.apns_token, r.live_start_token]))
    expect(await tokens()).toEqual({ old: null, new: 'T' })
    expect((await put(me.auth, { apnsToken: 'new', token: null })).statusCode).toBe(204)
    expect(await tokens()).toEqual({ old: null, new: null })
    expect((await put(me.auth, { apnsToken: 'new' })).statusCode).toBe(400)
    const act = await app.inject({ method: 'POST', url: '/v1/live-activities', headers: other.auth,
      payload: { apnsToken: 'new', deliveryId: randomUUID(), token: 'x' } })
    expect(act.statusCode).toBe(404)
  })

  it('일반 루틴은 꺼진 채 시작하고, 바꾸면 상세에 나오며 다시 하기가 이어받는다', async () => {
    await seedOfficial(pool, resolve(import.meta.dirname, '../content/official'))
    const app = build()
    const me = await createTestUser(pool)
    const tpl = (await pool.query(`select id from templates where slug = 'home-savings-10y'`)).rows[0].id
    const start = { startDate: '2099-01-01', notifyTime: '09:00', timeZone: 'Asia/Seoul' }
    const id = (await app.inject({ method: 'POST', url: `/v1/templates/${tpl}/start`, headers: me.auth, payload: start })).json().routineId
    const get = async (x: string) => (await app.inject({ method: 'GET', url: `/v1/routines/${x}`, headers: me.auth })).json()
    const ids = async () => (await pool.query('select id from deliveries where routine_id = $1 order by id', [id])).rows
    expect((await get(id)).live).toBe(false)
    const before = await ids()
    const patch = (payload: object) => app.inject({ method: 'PATCH', url: `/v1/routines/${id}`, headers: me.auth, payload })
    expect((await patch({ live: true })).json().live).toBe(true)
    expect(await ids()).toEqual(before)
    expect((await patch({ live: 'yes' })).statusCode).toBe(400)
    const again = (await app.inject({ method: 'POST', url: `/v1/routines/${id}/restart`, headers: me.auth, payload: start })).json().routineId
    expect((await get(again)).live).toBe(true)
  })

  it('버스 루틴은 켜진 채 시작한다', async () => {
    await setup()
    const app = buildApp({ config: { ...testConfig(), data: { ...testConfig().data, sources: ['bus'] } }, pool })
    const me = await createTestUser(pool)
    await pool.query(`update data_options set extra = '{"routes":[{"id":"R1","name":"1"}]}'`)
    const tpl = (await pool.query(
      `insert into templates (author_id, category_id, kind, name, emoji, button_label, cycle_unit, cycle_interval, cycle_count, cycle_title, cycle_body, workflow, published)
       values ($1, (select id from categories limit 1), 'cycle', '출근길 버스', '🚌', '탔어요', 'day', 1, 5, '버스', '', $2, false) returning id`,
      [me.userId, { ...BUS, inputs: { stop: { mode: 'fixed', value: 'S1' }, route: { mode: 'fixed', value: 'R1' } } }])).rows[0].id
    const r = await app.inject({ method: 'POST', url: `/v1/templates/${tpl}/start`, headers: me.auth,
      payload: { startDate: '2099-01-01', notifyTime: '09:00', timeZone: 'Asia/Seoul', dataInputs: { cycle: {} } } })
    expect(r.statusCode).toBe(201)
    expect((await pool.query('select live from routines')).rows).toEqual([{ live: true }])
  })
})
