import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type pg from 'pg'
import { resolve } from 'node:path'
import { buildApp } from '../src/app.js'
import { seedOfficial } from '../src/seed.js'
import { createRoutineFromTemplate } from '../src/routines/store.js'
import { getRoutineDetail, listHistory, listRoutines, listToday } from '../src/routines/view.js'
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
  await seedOfficial(pool, resolve(import.meta.dirname, '../content/official'))
})

const tplId = async (slug: string) =>
  (await pool.query('select id from templates where slug = $1', [slug])).rows[0].id as string

async function start(userId: string, templateId: string, opts: Parameters<typeof createRoutineFromTemplate>[3], now: Date) {
  const c = await pool.connect()
  try {
    await c.query('begin')
    const id = await createRoutineFromTemplate(c, userId, templateId, opts, now)
    await c.query('commit')
    return id
  } finally {
    c.release()
  }
}

const NOW = new Date('2027-02-18T00:00:00Z')
const travel = async (userId: string) =>
  start(userId, await tplId('travel-abroad'), { baseDate: '2027-03-10', notifyMinutes: 540, timeZone: 'Asia/Seoul' }, NOW)

const complete = (deliveryId: string, userId: string, at: string) =>
  pool.query(`insert into completions (delivery_id, user_id, source, completed_at) values ($1,$2,'app',$3)`, [deliveryId, userId, at])

describe('상세', () => {
  it('date: units 8개 = past 5 + upcoming 3, ddays 20, progress 0/3', async () => {
    const { userId } = await createTestUser(pool)
    const id = await travel(userId)
    const d = (await getRoutineDetail(pool, userId, id, NOW))!
    expect(d.units).toHaveLength(8)
    const by = (s: string) => d.units.filter((u) => u.state === s)
    expect(by('past')).toHaveLength(5)
    expect(by('upcoming')).toHaveLength(3)
    expect(by('past').every((u) => u.sendAt === null && u.deliveryId === null && u.offsetDays !== null)).toBe(true)
    expect(by('upcoming').every((u) => u.deliveryId !== null && u.sendAt !== null)).toBe(true)
    expect(d).toMatchObject({
      kind: 'date', status: 'active', ddays: 20, baseDate: '2027-03-10', notifyTime: '09:00',
      timeZone: 'Asia/Seoul', progress: { done: 0, total: 3 }, streak: null, cycle: null, list: null })
    expect(d.next).toMatchObject({ sendAt: '2027-02-24T00:00:00.000Z' })
  })

  it('categoryId는 템플릿의 카테고리', async () => {
    const { userId } = await createTestUser(pool)
    const id = await travel(userId)
    const tplCategory = (await pool.query<{ category_id: string }>(`select category_id from templates where slug = 'travel-abroad'`)).rows[0]!.category_id
    expect((await getRoutineDetail(pool, userId, id, NOW))!.categoryId).toBe(tplCategory)
  })

  it('date: 원본 items를 위치 순으로 준다(units title은 알림 제목)', async () => {
    const { userId } = await createTestUser(pool)
    const id = await travel(userId)
    const d = (await getRoutineDetail(pool, userId, id, NOW))!
    expect(d.items).toHaveLength(8)
    const pos = d.items.map((i) => i.position)
    expect(pos).toEqual([...pos].sort((a, b) => a - b))
    expect(d.items[0]).toMatchObject({ title: '항공권 예약', offsetDays: 120, buttonLabel: null })
    expect(d.items[0]!.body).toContain('항공권')
    expect(d.items.every((i) => i.offsetDays !== null && i.offsetDays >= 0)).toBe(true)
    expect(d.units.map((u) => u.unitKey)).toEqual(d.items.map((i) => `item:${i.id}`))
    expect(d.units[0]!.title).not.toBe('항공권 예약')
  })

  it('완료 하나 넣으면 done, progress 1/3', async () => {
    const { userId } = await createTestUser(pool)
    const id = await travel(userId)
    const del = (await pool.query('select id from deliveries where routine_id = $1 order by send_at limit 1', [id])).rows[0].id
    await complete(del, userId, '2027-02-24T01:00:00Z')
    const d = (await getRoutineDetail(pool, userId, id, NOW))!
    expect(d.progress).toEqual({ done: 1, total: 3 })
    const u = d.units.find((x) => x.state === 'done')!
    expect(u.deliveryId).toBe(del)
    expect(u.completedAt).toBe('2027-02-24T01:00:00.000Z')
  })

  it('보냈는데 완료 없으면 missed, 미루기 행 완료도 done', async () => {
    const { userId } = await createTestUser(pool)
    const id = await travel(userId)
    const [a, b] = (await pool.query('select * from deliveries where routine_id = $1 order by send_at limit 2', [id])).rows
    await pool.query(`update deliveries set status = 'sent' where id = $1`, [a.id])
    await pool.query(`update deliveries set status = 'sent' where id = $1`, [b.id])
    const sn = (await pool.query(
      `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at, unit_key, snoozed_from)
       values ($1,$2,'s','s','완료','2027-03-08T00:00:00Z','2027-03-08T00:00:00Z',$3,$4) returning id`,
      [id, userId, b.unit_key, b.id])).rows[0].id
    await complete(sn, userId, '2027-03-01T01:00:00Z')
    const d = (await getRoutineDetail(pool, userId, id, NOW))!
    const ua = d.units.find((u) => u.unitKey === a.unit_key)!
    const ub = d.units.find((u) => u.unitKey === b.unit_key)!
    expect(ua.state).toBe('missed')
    expect(ub).toMatchObject({ state: 'done', deliveryId: sn })
  })

  it('남의 루틴·없는 id·uuid 아님은 404, test 루틴 제외, 비활성도 조회됨', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const me = await createTestUser(pool)
    const other = await createTestUser(pool)
    const id = await travel(me.userId)
    expect((await app.inject({ method: 'GET', url: `/v1/routines/${id}`, headers: other.auth })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: `/v1/routines/nope`, headers: me.auth })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: `/v1/routines/${id}` })).statusCode).toBe(401)
    const ok = await app.inject({ method: 'GET', url: `/v1/routines/${id}`, headers: me.auth })
    expect(ok.statusCode).toBe(200)
    expect(ok.json().units).toHaveLength(8)
    await pool.query(`update routines set status = 'deleted', deleted_at = now() where id = $1`, [id])
    expect((await app.inject({ method: 'GET', url: `/v1/routines/${id}`, headers: me.auth })).statusCode).toBe(200)
    await pool.query(`update routines set kind = 'test' where id = $1`, [id])
    expect((await app.inject({ method: 'GET', url: `/v1/routines/${id}`, headers: me.auth })).statusCode).toBe(404)
  })
})

describe('목록', () => {
  it('활성만, 다음 알림 순, test 제외', async () => {
    const { userId } = await createTestUser(pool)
    const a = await travel(userId)
    const b = await start(userId, await tplId('travel-abroad'),
      { baseDate: '2027-03-01', notifyMinutes: 540, timeZone: 'Asia/Seoul' }, NOW)
    const fin = await travel(userId)
    await pool.query(`update routines set status = 'finished', finished_at = now() where id = $1`, [fin])
    await pool.query(`insert into routines (user_id, name) values ($1, 'dev')`, [userId])
    const list = await listRoutines(pool, userId, NOW)
    expect(list.map((r) => r.id).sort()).toEqual([a, b].sort())
    const t = list.map((r) => r.next!.sendAt)
    expect(t).toEqual([...t].sort())
    expect(Object.keys(list[0]!)).not.toContain('units')
  })

  it('GET /v1/routines 모양', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const me = await createTestUser(pool)
    await travel(me.userId)
    const r = await app.inject({ method: 'GET', url: '/v1/routines', headers: me.auth })
    expect(r.statusCode).toBe(200)
    expect(r.json().routines).toHaveLength(1)
    expect(r.json().routines[0]).toMatchObject({ kind: 'date', baseDate: '2027-03-10', progress: { total: expect.any(Number) } })
  })
})

describe('히스토리', () => {
  it('완료됐지만 cancelled인 행만 있는 단위도 done이고 total에 들어간다', async () => {
    const { userId } = await createTestUser(pool)
    const id = await travel(userId)
    const del = (await pool.query('select id from deliveries where routine_id = $1 order by send_at limit 1', [id])).rows[0].id
    await complete(del, userId, '2027-02-24T01:00:00Z')
    await pool.query(`update deliveries set status = 'cancelled' where id = $1`, [del])
    const d = (await getRoutineDetail(pool, userId, id, NOW))!
    expect(d.progress).toEqual({ done: 1, total: 3 })
    expect(d.units.filter((u) => u.state === 'done')).toHaveLength(1)
  })

  it('비어 있고, finished 루틴은 rate 67, deleted는 완료 있을 때만', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const me = await createTestUser(pool)
    expect((await app.inject({ method: 'GET', url: '/v1/history', headers: me.auth })).json()).toEqual({ routines: [] })
    const id = await travel(me.userId)
    const dels = (await pool.query('select id from deliveries where routine_id = $1 order by send_at', [id])).rows
    await complete(dels[0].id, me.userId, '2027-02-24T01:00:00Z')
    await complete(dels[1].id, me.userId, '2027-03-07T01:00:00Z')
    await pool.query(`update routines set status = 'finished', finished_at = '2027-03-10T00:00:00Z' where id = $1`, [id])
    const h = await listHistory(pool, me.userId)
    expect(h).toHaveLength(1)
    expect(h[0]).toMatchObject({ id, status: 'finished', endedAt: '2027-03-10T00:00:00.000Z', progress: { done: 2, total: 3 }, rate: 67 })

    const gone = await travel(me.userId)
    await pool.query(`update routines set status = 'deleted', deleted_at = '2027-03-11T00:00:00Z' where id = $1`, [gone])
    expect((await listHistory(pool, me.userId)).map((x) => x.id)).toEqual([id])
    const d0 = (await pool.query('select id from deliveries where routine_id = $1 limit 1', [gone])).rows[0].id
    await complete(d0, me.userId, '2027-02-24T01:00:00Z')
    expect((await listHistory(pool, me.userId)).map((x) => x.id)).toEqual([gone, id])
  })

  it('total 0이면 rate null', async () => {
    const me = await createTestUser(pool)
    const id = await travel(me.userId)
    await pool.query(`update routines set status = 'stopped' where id = $1`, [id])
    await pool.query(`update deliveries set status = 'cancelled' where routine_id = $1`, [id])
    const h = await listHistory(pool, me.userId)
    expect(h[0]).toMatchObject({ progress: { done: 0, total: 0 }, rate: null })
  })
})

describe('streak (list)', () => {
  async function listRoutine(userId: string) {
    const t = (await pool.query(
      `insert into templates (slug, category_id, kind, name, list_per_day, list_send_mode)
       values ('l1','etc','list','리스트',1,'each') returning id`)).rows[0].id
    for (let i = 1; i <= 10; i++)
      await pool.query(`insert into template_items (template_id, position, title) values ($1,$2,$3)`, [t, i, `항목${i}`])
    return start(userId, t, { startDate: '2027-02-10', notifyMinutes: 540, timeZone: 'Asia/Seoul', perDay: 1, sendMode: 'each' },
      new Date('2027-02-01T00:00:00Z'))
  }
  const rows = (id: string) => pool.query('select id from deliveries where routine_id = $1 order by send_at', [id])

  it('연속 3일 완료면 3, 중간에 빈 날이 있으면 끊긴다', async () => {
    const { userId } = await createTestUser(pool)
    const id = await listRoutine(userId)
    const d = (await rows(id)).rows
    const now = new Date('2027-02-13T05:00:00Z') // Seoul 02-13 14:00
    // 02-10, 02-11, 02-12 (KST)
    await complete(d[0].id, userId, '2027-02-10T01:00:00Z')
    await complete(d[1].id, userId, '2027-02-11T01:00:00Z')
    await complete(d[2].id, userId, '2027-02-12T01:00:00Z')
    expect((await getRoutineDetail(pool, userId, id, now))!.streak).toBe(3)
    // 오늘(02-13)도 완료하면 4
    await complete(d[3].id, userId, '2027-02-13T01:00:00Z')
    expect((await getRoutineDetail(pool, userId, id, now))!.streak).toBe(4)
    // 02-11 완료를 02-11이 아닌 02-09로 옮기면 끊김: 02-13,02-12 -> 2
    await pool.query(`update completions set completed_at = '2027-02-09T01:00:00Z' where delivery_id = $1`, [d[1].id])
    expect((await getRoutineDetail(pool, userId, id, now))!.streak).toBe(2)
  })

  it('오늘·어제 모두 없으면 0', async () => {
    const { userId } = await createTestUser(pool)
    const id = await listRoutine(userId)
    const d = (await rows(id)).rows
    await complete(d[0].id, userId, '2027-02-10T01:00:00Z')
    expect((await getRoutineDetail(pool, userId, id, new Date('2027-02-15T05:00:00Z')))!.streak).toBe(0)
  })
})

describe('GET /v1/today', () => {
  it('그 날짜 단위만, 시각 순', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const me = await createTestUser(pool)
    await travel(me.userId) // 2027-02-24, 03-07, 03-09 09:00 KST 대기
    const res = await listToday(pool, me.userId, 'Asia/Seoul', new Date('2027-02-24T03:00:00Z'))
    expect(res).toHaveLength(1)
    expect(res[0]).toMatchObject({ routineName: expect.any(String), state: 'upcoming', sendAt: '2027-02-24T00:00:00.000Z' })
    expect(await listToday(pool, me.userId, 'Asia/Seoul', new Date('2027-02-25T03:00:00Z'))).toEqual([])
    // 같은 시각 02-24T10:00Z: 뉴욕은 02-24 05:00이라 단위(뉴욕 02-23 19:00)는 어제
    expect(await listToday(pool, me.userId, 'America/New_York', new Date('2027-02-24T10:00:00Z'))).toEqual([])
    const r = await app.inject({ method: 'GET', url: '/v1/today?timeZone=Asia/Seoul', headers: me.auth })
    expect(r.statusCode).toBe(200)
    expect(Array.isArray(r.json().units)).toBe(true)
  })

  it('timeZone 없거나 잘못되면 400', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const me = await createTestUser(pool)
    for (const q of ['', '?timeZone=Mars/Base']) {
      const r = await app.inject({ method: 'GET', url: `/v1/today${q}`, headers: me.auth })
      expect(r.statusCode).toBe(400)
      expect(r.json()).toEqual({ error: 'invalid_query' })
    }
  })
})
