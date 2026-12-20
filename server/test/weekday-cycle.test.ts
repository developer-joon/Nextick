import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type pg from 'pg'
import { DateTime } from 'luxon'
import { buildApp } from '../src/app.js'
import { planUnits } from '../src/routines/schedule.js'
import { createTestUser, testConfig, testPool, resetDb } from './helpers.js'

let pool: pg.Pool
beforeAll(() => {
  pool = testPool()
})
afterAll(async () => {
  await pool.end()
})
beforeEach(async () => {
  await resetDb(pool)
})

const app = () => buildApp({ config: testConfig(), pool })

const plan = (startDate: string, weekdays: number[], interval: number, count: number) =>
  planUnits({
    kind: 'cycle', routineName: '운동', buttonLabel: '완료', timeZone: 'Asia/Seoul', notifyMinutes: 540,
    startDate, items: [], cycle: { unit: 'week', interval, count, title: '{{회차}}회차', body: '', weekdays },
  })
const days = (units: ReturnType<typeof plan>) =>
  units.map((u) => DateTime.fromJSDate(u.sendAt, { zone: 'Asia/Seoul' }).toFormat('MM-dd HH:mm'))

describe('planUnits 주기형 요일 선택', () => {
  it('시작 수요일, 월·수·금, 1주 간격, 5회', () => {
    const u = plan('2027-03-03', [1, 3, 5], 1, 5)
    expect(days(u)).toEqual(['03-03 09:00', '03-05 09:00', '03-08 09:00', '03-10 09:00', '03-12 09:00'])
    expect(u.map((x) => x.unitKey)).toEqual(['cycle:1', 'cycle:2', 'cycle:3', 'cycle:4', 'cycle:5'])
    expect(u[2]!.title).toBe('3회차')
  })
  it('2주 간격, 4회', () => {
    expect(days(plan('2027-03-03', [1, 3, 5], 2, 4))).toEqual(['03-03 09:00', '03-05 09:00', '03-15 09:00', '03-17 09:00'])
  })
  it('시작 토요일, 월~금, 3회', () => {
    expect(days(plan('2027-03-06', [1, 2, 3, 4, 5], 1, 3))).toEqual(['03-08 09:00', '03-09 09:00', '03-10 09:00'])
  })
  it('weekdays가 null이면 기존 동작', () => {
    const u = planUnits({
      kind: 'cycle', routineName: '운동', buttonLabel: '완료', timeZone: 'Asia/Seoul', notifyMinutes: 540,
      startDate: '2027-03-03', items: [], cycle: { unit: 'week', interval: 1, count: 3, title: 't', body: '', weekdays: null },
    })
    expect(days(u)).toEqual(['03-03 09:00', '03-10 09:00', '03-17 09:00'])
  })
})

const cycleBody = (cycle: Record<string, unknown>) => ({
  kind: 'cycle', name: '운동', categoryId: 'travel', published: true,
  cycle: { unit: 'week', interval: 1, count: 6, title: '운동 {{회차}}', body: '', ...cycle },
})

describe('주기형 weekdays 검증', () => {
  it.each([
    [{ unit: 'day', weekdays: [1] }], [{ weekdays: [3, 1] }], [{ weekdays: [1, 1] }],
    [{ weekdays: [0] }], [{ weekdays: [8] }], [{ weekdays: [] }],
  ])('잘못된 값 %j는 400', async (cycle) => {
    const u = await createTestUser(pool)
    const r = await app().inject({ method: 'POST', url: '/v1/templates', headers: u.auth, payload: cycleBody(cycle) })
    expect(r.statusCode).toBe(400)
  })
})

describe('주기형 weekdays 전체 경로', () => {
  it('저장 → 상세 → 시작 → 루틴 상세 → PATCH 재계획 → 공유 → 다시 하기', async () => {
    const a = app()
    const u = await createTestUser(pool)
    const post = await a.inject({ method: 'POST', url: '/v1/templates', headers: u.auth, payload: cycleBody({ weekdays: [1, 3, 5] }) })
    expect(post.statusCode).toBe(201)
    const tid = post.json().templateId as string
    expect((await a.inject({ method: 'GET', url: `/v1/templates/${tid}`, headers: u.auth })).json().cycle.weekdays).toEqual([1, 3, 5])

    const start = await a.inject({ method: 'POST', url: `/v1/templates/${tid}/start`, headers: u.auth,
      payload: { startDate: '2099-03-04', notifyTime: '09:00', timeZone: 'Asia/Seoul' } })
    expect(start.statusCode).toBe(201)
    const rid = start.json().routineId as string
    const det = async (id = rid) => (await a.inject({ method: 'GET', url: `/v1/routines/${id}`, headers: u.auth })).json()
    expect((await det()).cycle.weekdays).toEqual([1, 3, 5])

    const patch = await a.inject({ method: 'PATCH', url: `/v1/routines/${rid}`, headers: u.auth, payload: { cycle: { weekdays: [2, 4] } } })
    expect(patch.statusCode).toBe(200)
    const d = await det()
    expect(d.cycle.weekdays).toEqual([2, 4])
    const wd = (await pool.query(
      `select distinct extract(isodow from send_at at time zone 'Asia/Seoul')::int as w from deliveries where routine_id = $1`, [rid])).rows.map((x) => x.w)
    expect(wd.sort()).toEqual([2, 4])

    const bad = await a.inject({ method: 'PATCH', url: `/v1/routines/${rid}`, headers: u.auth, payload: { cycle: { weekdays: [4, 2] } } })
    expect(bad.statusCode).toBe(400)

    const share = await a.inject({ method: 'POST', url: `/v1/routines/${rid}/share`, headers: u.auth,
      payload: { name: '내 운동', categoryId: 'travel' } })
    expect(share.statusCode).toBe(201)
    expect((await pool.query('select cycle_weekdays from templates where id = $1', [share.json().templateId])).rows[0].cycle_weekdays).toEqual([2, 4])

    await pool.query(`update routines set status = 'finished' where id = $1`, [rid])
    const re = await a.inject({ method: 'POST', url: `/v1/routines/${rid}/restart`, headers: u.auth,
      payload: { startDate: '2099-06-01', notifyTime: '09:00', timeZone: 'Asia/Seoul' } })
    expect(re.statusCode).toBe(201)
    expect((await det(re.json().routineId)).cycle.weekdays).toEqual([2, 4])
  })
})
