import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import type pg from 'pg'
import { exportPKCS8, generateKeyPair } from 'jose'
import { buildApp } from '../src/app.js'
import { readCache } from '../src/data/cache.js'
import type { DataEnv } from '../src/data/types.js'
import { createApnsClient, type ApnsClient } from '../src/push/apns.js'
import { runOnce } from '../src/push/worker.js'
import { finishRoutines } from '../src/routines/finish.js'
import { createTestUser, resetDb, startFakeApns, startFakeHttp, testConfig, testPool, type FakeHttpResponse } from './helpers.js'

let pool: pg.Pool
let apns: Awaited<ReturnType<typeof startFakeApns>>
let client: ApnsClient
let data: Awaited<ReturnType<typeof startFakeHttp>>
// 서울 2027-02-18(목) 09:00
const NOW = new Date('2027-02-18T00:00:00Z')
const MIN = 60_000
const HOUR = 60 * MIN
const at = (ms: number) => new Date(NOW.getTime() + ms)

const fxRows = (rates: Record<string, string>): FakeHttpResponse =>
  ({ status: 200, body: Object.entries(rates).map(([cur_unit, deal_bas_r]) => ({ result: 1, cur_unit, deal_bas_r })) })
let fxResponse: FakeHttpResponse
const subwayFixture = JSON.parse(readFileSync(new URL('./fixtures/data/subway.json', import.meta.url), 'utf8'))

beforeAll(async () => {
  pool = testPool()
  data = await startFakeHttp((req) => {
    if (req.url.pathname.startsWith('/site/program/financial/')) return fxResponse
    if (req.url.pathname.startsWith('/api/subway/')) return { status: 200, body: subwayFixture }
    return { status: 404 }
  })
})
afterAll(async () => {
  await data.close()
  await pool.end()
})
beforeEach(async () => {
  await resetDb(pool)
  data.requests.length = 0
  fxResponse = fxRows({ USD: '1,380.5' })
  const { privateKey } = await generateKeyPair('ES256', { extractable: true })
  apns = await startFakeApns(() => ({ status: 200 }))
  client = createApnsClient({ ...testConfig().apns, keyP8: await exportPKCS8(privateKey), sandboxHost: apns.url, productionHost: apns.url })
})
afterEach(async () => {
  await client.close()
  await apns.close()
})

const env = (): DataEnv => ({
  bases: { koreaexim: data.url, dataGoKr: data.url, seoulSubway: data.url, seoulBus: data.url, opinet: data.url },
  keys: { koreaexim: 'k1', dataGoKr: 'k2', seoulSubway: 'k3' },
  enabled: ['fx', 'weather', 'air', 'subway'],
  timeoutMs: 1000,
})
const deps = () => ({ pool, apns: client, data: env() })
const app = () => buildApp({ config: testConfig(), pool })
const fxCalls = () => data.requests.filter((r) => r.url.pathname.startsWith('/site/')).length
const subwayCalls = () => data.requests.filter((r) => r.url.pathname.startsWith('/api/subway/')).length

const fxWorkflow = (over: Record<string, unknown> = {}) => ({
  source: 'fx',
  inputs: { currency: { mode: 'fixed', value: 'USD' } },
  values: [{ key: 'rate', label: '환율' }],
  condition: null as unknown,
  fallback: { title: '환율 확인', body: '오늘 환율을 받지 못했어요' },
  detail: '오늘 환율은 {{환율}}원이에요',
  ...over,
})
const lte1350 = { key: 'rate', op: 'lte', threshold: 1350, enabled: true }
const subwayWorkflow = () => ({
  source: 'subway',
  inputs: { station: { mode: 'fixed', value: '강남' }, line: { mode: 'fixed', value: '1002' }, direction: { mode: 'fixed', value: '내선' } },
  values: [{ key: 'next', label: '다음' }],
  condition: null,
  fallback: { title: '지하철 확인', body: '' },
  detail: '',
})

async function newUser(dnd: [number, number] | null = null) {
  const u = await createTestUser(pool)
  await pool.query(`insert into devices (user_id, apns_token, environment) values ($1,'tok','production')`, [u.userId])
  await pool.query('update users set time_zone = $2, dnd_start = $3, dnd_end = $4 where id = $1',
    [u.userId, 'Asia/Seoul', dnd?.[0] ?? null, dnd?.[1] ?? null])
  return u
}

// 기준 날짜형 루틴(D-day 단계 하나)과 그 알림 한 건. 알림은 sendAt에 나간다.
async function dateDelivery(userId: string, workflow: object | null, body: string, sendAt = NOW) {
  const r = (await pool.query(
    `insert into routines (user_id, name, kind, emoji, base_date, notify_minutes, time_zone)
     values ($1, '환전', 'date', '💱', '2027-02-18', 540, 'Asia/Seoul') returning id`, [userId])).rows[0].id
  const item = (await pool.query(
    `insert into routine_items (routine_id, position, title, body, offset_days, workflow) values ($1, 0, '환율 보기', $2, 0, $3) returning id`,
    [r, body, workflow && JSON.stringify(workflow)])).rows[0].id
  const d = (await pool.query(
    `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at, unit_key)
     values ($1, $2, '환전 · D-day', $3, '완료', $4, $4, $5) returning id`, [r, userId, body, sendAt, `item:${item}`])).rows[0].id
  return { routineId: r, deliveryId: d }
}
const row = async (id: string) => (await pool.query('select * from deliveries where id = $1', [id])).rows[0]

describe('워커: 값 채우기', () => {
  it('환율을 받아 문구를 채우고 data_values를 저장한다. payload hasData', async () => {
    const u = await newUser()
    const { deliveryId } = await dateDelivery(u.userId, fxWorkflow(), '오늘 환율은 {{환율}}원')
    await runOnce(deps(), NOW)
    expect(apns.requests).toHaveLength(1)
    expect(apns.requests[0]!.body.aps.alert.body).toBe('오늘 환율은 1,380.5원')
    expect(apns.requests[0]!.body.hasData).toBe(true)
    const d = await row(deliveryId)
    expect(d.status).toBe('sent')
    expect(d.body).toBe('오늘 환율은 1,380.5원')
    expect(d.data_values).toEqual({
      source: 'fx', fetchedAt: NOW.toISOString(), stale: false,
      values: [{ key: 'rate', label: '환율', value: 1380.5, display: '1,380.5' }],
    })
  })

  it('워크플로우 없는 알림은 그대로, hasData 없음', async () => {
    const u = await newUser()
    await dateDelivery(u.userId, null, '그냥 알림')
    await runOnce(deps(), NOW)
    expect(apns.requests[0]!.body.aps.alert.body).toBe('그냥 알림')
    expect(apns.requests[0]!.body.hasData).toBeUndefined()
    expect(data.requests).toHaveLength(0)
  })

  it('제공처 실패 + 캐시 없음 + 조건 없음 → 기본 문구로 보낸다', async () => {
    fxResponse = { status: 500 }
    const u = await newUser()
    const { deliveryId } = await dateDelivery(u.userId, fxWorkflow(), '오늘 환율은 {{환율}}원')
    await runOnce(deps(), NOW)
    expect(apns.requests[0]!.body.aps.alert).toEqual({ title: '환율 확인', body: '오늘 환율을 받지 못했어요' })
    const d = await row(deliveryId)
    expect(d.status).toBe('sent')
    expect([d.title, d.body]).toEqual(['환율 확인', '오늘 환율을 받지 못했어요'])
    expect(d.data_values.values).toEqual([])
  })

  it('캐시가 2시간 전 + 제공처 실패 → 그 값으로 채우고 stale', async () => {
    fxResponse = { status: 500 }
    await pool.query(`insert into data_cache (source, input_key, values, fetched_at) values ('fx', 'currency=USD', '{"rate":1370}', $1)`, [at(-2 * HOUR)])
    const u = await newUser()
    const { deliveryId } = await dateDelivery(u.userId, fxWorkflow(), '오늘 환율은 {{환율}}원')
    await runOnce(deps(), NOW)
    expect(fxCalls()).toBe(1)
    expect(apns.requests[0]!.body.aps.alert.body).toBe('오늘 환율은 1,370.0원')
    expect((await row(deliveryId)).data_values).toMatchObject({ stale: true, fetchedAt: at(-2 * HOUR).toISOString() })
  })
})

describe('워커: 조건', () => {
  it('lte 1350, 값 1,380.5 → skipped condition_unmet, APNs 없음', async () => {
    const u = await newUser()
    const { deliveryId } = await dateDelivery(u.userId, fxWorkflow({ condition: lte1350 }), '오늘 환율은 {{환율}}원')
    expect(await runOnce(deps(), NOW)).toEqual({ sent: 0, expired: 0, retried: 0, failed: 0, messages: 0 })
    expect(apns.requests).toHaveLength(0)
    const d = await row(deliveryId)
    expect([d.status, d.last_error]).toEqual(['skipped', 'condition_unmet'])
    expect(d.data_values.values[0].value).toBe(1380.5)
  })

  it('lte 1350, 값 1,340 → 보낸다', async () => {
    fxResponse = fxRows({ USD: '1,340' })
    const u = await newUser()
    const { deliveryId } = await dateDelivery(u.userId, fxWorkflow({ condition: lte1350 }), '오늘 환율은 {{환율}}원')
    await runOnce(deps(), NOW)
    expect(apns.requests[0]!.body.aps.alert.body).toBe('오늘 환율은 1,340.0원')
    expect((await row(deliveryId)).status).toBe('sent')
  })

  it('조건 꺼짐이면 판단하지 않는다', async () => {
    const u = await newUser()
    const { deliveryId } = await dateDelivery(u.userId, fxWorkflow({ condition: { ...lte1350, enabled: false } }), '{{환율}}')
    await runOnce(deps(), NOW)
    expect((await row(deliveryId)).status).toBe('sent')
  })

  it('제공처 실패 + 캐시 없음 + 조건 있음 → skipped data_unavailable', async () => {
    fxResponse = { status: 500 }
    const u = await newUser()
    const { deliveryId } = await dateDelivery(u.userId, fxWorkflow({ condition: lte1350 }), '{{환율}}')
    await runOnce(deps(), NOW)
    expect(apns.requests).toHaveLength(0)
    const d = await row(deliveryId)
    expect([d.status, d.last_error]).toEqual(['skipped', 'data_unavailable'])
  })

  it('캐시가 2시간 전(ttl 초과) + 제공처 실패 + 조건 있음 → 건너뜀', async () => {
    fxResponse = { status: 500 }
    await pool.query(`insert into data_cache (source, input_key, values, fetched_at) values ('fx', 'currency=USD', '{"rate":1300}', $1)`, [at(-2 * HOUR)])
    const u = await newUser()
    const { deliveryId } = await dateDelivery(u.userId, fxWorkflow({ condition: lte1350 }), '{{환율}}')
    await runOnce(deps(), NOW)
    expect(apns.requests).toHaveLength(0)
    expect((await row(deliveryId)).last_error).toBe('data_unavailable')
  })

  it('방해 금지로 미룬 조건부 알림은 끝난 뒤 값으로 다시 판단한다', async () => {
    const t1 = new Date('2027-02-17T14:00:00Z') // 서울 23:00, 방해 금지 22:00~07:00
    const t2 = new Date('2027-02-17T22:00:00Z') // 서울 07:00
    fxResponse = fxRows({ USD: '1,340' })
    const u = await newUser([22 * 60, 7 * 60])
    const { deliveryId } = await dateDelivery(u.userId, fxWorkflow({ condition: lte1350 }), '{{환율}}', t1)
    await runOnce(deps(), t1)
    expect((await readCache(pool, 'fx', { currency: 'USD' }))!.values.rate).toBe(1340)
    expect((await row(deliveryId)).next_attempt_at).toEqual(t2)
    fxResponse = fxRows({ USD: '1,380.5' })
    await runOnce(deps(), t2)
    expect(apns.requests).toHaveLength(0)
    const d = await row(deliveryId)
    expect([d.status, d.last_error]).toEqual(['skipped', 'condition_unmet'])
  })
})

describe('워커: 미리 받기', () => {
  it('3분 뒤 알림의 환율은 이번 회차에 받고, 10분 뒤 알림은 받지 않는다', async () => {
    fxResponse = fxRows({ USD: '1,380.5', EUR: '1,500' })
    const u = await newUser()
    await dateDelivery(u.userId, fxWorkflow(), '{{환율}}', at(3 * MIN))
    await dateDelivery(u.userId, fxWorkflow({ inputs: { currency: { mode: 'fixed', value: 'EUR' } } }), '{{환율}}', at(10 * MIN))
    await runOnce(deps(), NOW)
    expect(apns.requests).toHaveLength(0)
    expect(await readCache(pool, 'fx', { currency: 'USD' })).toEqual({ values: { rate: 1380.5, change: 0 }, fetchedAt: NOW })
    expect(await readCache(pool, 'fx', { currency: 'EUR' })).toBeNull()
  })

  it('지하철은 미리 받지 않고 보낼 때 받는다. 같은 역 알림 두 개는 한 번만 부른다', async () => {
    await pool.query(
      `insert into data_options (source, input, code, name, extra) values ('subway', 'station', '강남', '강남', $1)`,
      [JSON.stringify({ lines: [{ id: '1002', name: '2호선' }] })],
    )
    const u = await newUser()
    const a = await dateDelivery(u.userId, subwayWorkflow(), '다음 열차 {{다음}}분', at(3 * MIN))
    const b = await dateDelivery(u.userId, subwayWorkflow(), '곧 {{다음}}분', at(3 * MIN))
    await runOnce(deps(), NOW)
    expect(subwayCalls()).toBe(0)
    await runOnce(deps(), at(3 * MIN))
    expect(subwayCalls()).toBe(1)
    expect(apns.requests).toHaveLength(2)
    expect((await row(a.deliveryId)).body).toMatch(/^다음 열차 \d+분$/)
    expect((await row(b.deliveryId)).body).toMatch(/^곧 \d+분$/)
  })
})

describe('건너뜀과 달성률·끝내기', () => {
  // 주기형 3회(서울 16·17·18일 09:00). 1회차 완료, 2회차 보냄, 3회차는 조건 불충족으로 건너뜀.
  async function cycle(userId: string) {
    const r = (await pool.query(
      `insert into routines (user_id, name, kind, emoji, start_date, notify_minutes, time_zone, cycle_unit, cycle_interval, cycle_count,
                             cycle_title, cycle_body, workflow)
       values ($1, '환율', 'cycle', '💱', '2027-02-16', 540, 'Asia/Seoul', 'day', 1, 3, '{{회차}}회차', '{{환율}}원', $2) returning id`,
      [userId, JSON.stringify(fxWorkflow({ condition: lte1350 }))])).rows[0].id
    const ids: string[] = []
    for (let k = 1; k <= 3; k++) {
      const sendAt = at((k - 3) * 24 * HOUR)
      ids.push((await pool.query(
        `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at, unit_key, status)
         values ($1, $2, $3, '{{환율}}원', '완료', $4, $4, $5, $6) returning id`,
        [r, userId, `${k}회차`, sendAt, `cycle:${k}`, k < 3 ? 'sent' : 'pending'])).rows[0].id)
    }
    return { routineId: r, ids }
  }
  const complete = (id: string, userId: string) =>
    pool.query(`insert into completions (delivery_id, user_id, source, completed_at) values ($1,$2,'app',$3)`, [id, userId, NOW])

  it('건너뛴 회차는 분모에서 빠지고 단위 상태는 skipped, 24시간 뒤 루틴이 끝난다', async () => {
    const u = await newUser()
    const { routineId, ids } = await cycle(u.userId)
    await complete(ids[0]!, u.userId)
    await runOnce(deps(), NOW)
    expect((await row(ids[2]!)).status).toBe('skipped')

    const a = app()
    const detail = (await a.inject({ method: 'GET', url: `/v1/routines/${routineId}`, headers: u.auth })).json()
    expect(detail.progress).toEqual({ done: 1, total: 2 })
    expect(detail.units.map((x: { state: string }) => x.state)).toEqual(['done', 'missed', 'skipped'])
    expect(detail.units[2].deliveryId).toBe(ids[2])

    expect(await finishRoutines(pool, at(23 * HOUR))).toBe(0)
    expect(await finishRoutines(pool, at(24 * HOUR))).toBe(1)
  })

  it('나머지 회차를 모두 완료하면 마지막 회차가 건너뜀이어도 바로 끝난다', async () => {
    const u = await newUser()
    const { routineId, ids } = await cycle(u.userId)
    await complete(ids[0]!, u.userId)
    await complete(ids[1]!, u.userId)
    await runOnce(deps(), NOW)
    expect(await finishRoutines(pool, at(MIN))).toBe(1)
    expect((await pool.query('select status from routines where id = $1', [routineId])).rows[0].status).toBe('finished')
  })

  it('GET /v1/today도 skipped 상태', async () => {
    // /v1/today는 실제 시각을 쓰므로 알림을 지금 보낸다.
    const now = new Date()
    const u = await newUser()
    await dateDelivery(u.userId, fxWorkflow({ condition: lte1350 }), '{{환율}}', now)
    await runOnce(deps(), now)
    const today = (await app().inject({ method: 'GET', url: '/v1/today?timeZone=Asia/Seoul', headers: u.auth })).json()
    expect(today.units.map((x: { state: string }) => x.state)).toEqual(['skipped'])
  })
})

describe('GET /v1/deliveries/:id', () => {
  it('보낸 알림: 값·출처·상세 설명', async () => {
    const u = await newUser()
    const { routineId, deliveryId } = await dateDelivery(u.userId, fxWorkflow(), '오늘 환율은 {{환율}}원')
    await runOnce(deps(), NOW)
    const r = await app().inject({ method: 'GET', url: `/v1/deliveries/${deliveryId}`, headers: u.auth })
    expect(r.statusCode).toBe(200)
    expect(r.json()).toEqual({
      id: deliveryId, routineId, routineName: '환전', emoji: '💱', unitKey: expect.stringMatching(/^item:/),
      title: '환전 · D-day', body: '오늘 환율은 1,380.5원', buttonLabel: '완료', status: 'sent', sentAt: NOW.toISOString(),
      skipReason: null, completedAt: null,
      data: {
        sourceName: '환율', attribution: '한국수출입은행 · 현재환율', fetchedAt: NOW.toISOString(), stale: false,
        values: [{ label: '환율', display: '1,380.5' }],
      },
      detail: '오늘 환율은 1,380.5원이에요',
    })
  })

  it('건너뛴 알림: skipReason. 다른 사용자는 404', async () => {
    const u = await newUser()
    const { deliveryId } = await dateDelivery(u.userId, fxWorkflow({ condition: lte1350 }), '{{환율}}')
    await runOnce(deps(), NOW)
    const a = app()
    const r = (await a.inject({ method: 'GET', url: `/v1/deliveries/${deliveryId}`, headers: u.auth })).json()
    expect(r).toMatchObject({ status: 'skipped', skipReason: 'condition_unmet', sentAt: null })
    expect(r.data.values).toEqual([{ label: '환율', display: '1,380.5' }])
    const other = await createTestUser(pool)
    expect((await a.inject({ method: 'GET', url: `/v1/deliveries/${deliveryId}`, headers: other.auth })).statusCode).toBe(404)
    expect((await a.inject({ method: 'GET', url: '/v1/deliveries/nope', headers: u.auth })).statusCode).toBe(404)
  })

  it('주기형 상세 설명의 {{회차}}: 문구를 채워 보내고 상세에도 회차가 들어간다', async () => {
    const u = await newUser()
    const r = (await pool.query(
      `insert into routines (user_id, name, kind, emoji, start_date, notify_minutes, time_zone, cycle_unit, cycle_interval, cycle_count,
                             cycle_title, cycle_body, workflow)
       values ($1, '환율', 'cycle', '💱', '2027-02-17', 540, 'Asia/Seoul', 'day', 1, 3, '{{회차}}회차', '{{환율}}원', $2) returning id`,
      [u.userId, JSON.stringify(fxWorkflow({ detail: '{{회차}}번째 확인 · {{환율}}원' }))])).rows[0].id
    const d = (await pool.query(
      `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at, unit_key)
       values ($1, $2, '2회차', '{{환율}}원', '완료', $3, $3, 'cycle:2') returning id`, [r, u.userId, NOW])).rows[0].id
    await runOnce(deps(), NOW)
    expect(apns.requests[0]!.body.aps.alert).toEqual({ title: '2회차', body: '1,380.5원' })
    const g = (await app().inject({ method: 'GET', url: `/v1/deliveries/${d}`, headers: u.auth })).json()
    expect(g).toMatchObject({ title: '2회차', body: '1,380.5원', detail: '2번째 확인 · 1,380.5원' })
  })

  it('채우지 못하고 남은 행(끔·만료·건너뜀)은 {{이름}} 대신 기본 문구', async () => {
    const u = await newUser()
    const a = app()
    const get = async (id: string) => (await a.inject({ method: 'GET', url: `/v1/deliveries/${id}`, headers: u.auth })).json()
    const fallback = { title: '환율 확인', body: '오늘 환율을 받지 못했어요' }

    const skipped = await dateDelivery(u.userId, fxWorkflow({ condition: lte1350 }), '{{환율}}원')
    await runOnce(deps(), NOW)
    expect(await get(skipped.deliveryId)).toMatchObject({ status: 'skipped', ...fallback })

    const expired = await dateDelivery(u.userId, fxWorkflow(), '{{환율}}원', at(-7 * HOUR))
    await runOnce(deps(), NOW)
    expect(await get(expired.deliveryId)).toMatchObject({ status: 'expired', ...fallback })

    await pool.query('update users set notify_routine = false where id = $1', [u.userId])
    const muted = await dateDelivery(u.userId, fxWorkflow(), '{{환율}}원')
    await runOnce(deps(), NOW)
    expect(await get(muted.deliveryId)).toMatchObject({ status: 'sent', ...fallback })

    // 워크플로우 없는 알림은 그대로
    const plain = await dateDelivery(u.userId, null, '그냥 {{x}}')
    await runOnce(deps(), NOW)
    expect(await get(plain.deliveryId)).toMatchObject({ title: '환전 · D-day', body: '그냥 {{x}}' })
  })

  it('값을 못 받은 알림: data null, detail null', async () => {
    fxResponse = { status: 500 }
    const u = await newUser()
    const { deliveryId } = await dateDelivery(u.userId, fxWorkflow(), '{{환율}}')
    await runOnce(deps(), NOW)
    const r = (await app().inject({ method: 'GET', url: `/v1/deliveries/${deliveryId}`, headers: u.auth })).json()
    expect(r).toMatchObject({ status: 'sent', data: null, detail: null, body: '오늘 환율을 받지 못했어요' })
  })
})
