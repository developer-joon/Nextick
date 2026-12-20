import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type pg from 'pg'
import { resolve } from 'node:path'
import { buildApp } from '../src/app.js'
import { seedOfficial } from '../src/seed.js'
import { createRoutineFromTemplate, deleteRoutine, editRoutine, restartRoutine } from '../src/routines/store.js'
import { getRoutineDetail, listHistory, listRoutines } from '../src/routines/view.js'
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

const NOW = new Date('2027-02-18T00:00:00Z')
const tplId = async (slug: string) =>
  (await pool.query('select id from templates where slug = $1', [slug])).rows[0].id as string

async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect()
  try {
    await c.query('begin')
    const r = await fn(c)
    await c.query('commit')
    return r
  } finally {
    c.release()
  }
}
const start = (userId: string, slug: string, opts: Parameters<typeof createRoutineFromTemplate>[3]) =>
  tx(async (c) => createRoutineFromTemplate(c, userId, await tplId(slug), opts, NOW))
const travel = (userId: string, baseDate = '2027-03-10') =>
  start(userId, 'travel-abroad', { baseDate, notifyMinutes: 540, timeZone: 'Asia/Seoul' })
const rows = async (routineId: string) =>
  (await pool.query('select * from deliveries where routine_id = $1 order by send_at, id', [routineId])).rows
const complete = (deliveryId: string, userId: string) =>
  pool.query(`insert into completions (delivery_id, user_id, source, completed_at) values ($1,$2,'app',$3)`, [deliveryId, userId, NOW])

describe('editRoutine', () => {
  it('(a) notifyTime 수정: 완료·보낸 행 유지, 대기 행은 새 시각, 총수 같음', async () => {
    const { userId } = await createTestUser(pool)
    const id = await travel(userId, '2027-06-10')
    const before = await rows(id)
    expect(before.length).toBeGreaterThanOrEqual(3)
    await complete(before[0].id, userId)
    await pool.query(`update deliveries set status = 'sent' where id = $1`, [before[1].id])
    expect(await tx((c) => editRoutine(c, userId, id, { notifyMinutes: 480 }, NOW))).toBe('ok')
    const after = await rows(id)
    expect(after).toHaveLength(before.length)
    expect(after[0].id).toBe(before[0].id)
    expect(after[1].id).toBe(before[1].id)
    expect(after[1].status).toBe('sent')
    expect(after[0].send_at).toEqual(before[0].send_at)
    for (const d of after.slice(2)) {
      expect(d.status).toBe('pending')
      expect(d.send_at.toISOString().slice(11, 16)).toBe('23:00') // 08:00 KST
    }
    expect(new Set(after.map((d) => d.unit_key)).size).toBe(after.length)
  })

  it('(b) baseDate를 뒤로 밀면 지난 단계가 미래가 되어 행이 새로 생긴다', async () => {
    const { userId } = await createTestUser(pool)
    const id = await travel(userId)
    const before = await rows(id)
    expect(before).toHaveLength(3)
    await tx((c) => editRoutine(c, userId, id, { baseDate: '2028-03-10' }, NOW))
    const after = await rows(id)
    expect(after.length).toBeGreaterThan(3)
    expect(new Set(after.map((d) => d.unit_key)).size).toBe(after.length)
    expect(after.every((d) => d.send_at > NOW)).toBe(true)
  })

  it('(c) 항목 삭제: 그 단위 대기 행이 사라지고 units에서 빠진다, 다른 행은 유지', async () => {
    const { userId } = await createTestUser(pool)
    const id = await travel(userId)
    const before = (await getRoutineDetail(pool, userId, id, NOW))!
    const items = (await pool.query('select * from routine_items where routine_id = $1 order by position', [id])).rows
    const pendingRow = (await rows(id))[0]
    const victim = pendingRow.item_ids[0] as string
    const keep = items.filter((i) => i.id !== victim)
      .map((i) => ({ id: i.id, title: i.title, body: i.body, offsetDays: i.offset_days, buttonLabel: i.button_label }))
    await tx((c) => editRoutine(c, userId, id, { items: keep }, NOW))
    const after = await rows(id)
    expect(after.some((d) => d.item_ids.includes(victim))).toBe(false)
    expect(after).toHaveLength(2)
    const d = (await getRoutineDetail(pool, userId, id, NOW))!
    expect(d.units).toHaveLength(before.units.length - 1)
  })

  it('삭제한 항목의 지난 대기 행·미루기 행은 cancelled, 보낸+완료 행은 그대로', async () => {
    const { userId } = await createTestUser(pool)
    const id = await travel(userId)
    const items = (await pool.query('select * from routine_items where routine_id = $1 order by position', [id])).rows
    const [dueRow, doneRow] = await rows(id)
    const dueItem = dueRow.item_ids[0] as string
    const doneItem = doneRow.item_ids[0] as string
    await pool.query(`update deliveries set send_at = $2 where id = $1`, [dueRow.id, new Date('2027-02-01T00:00:00Z')])
    const snooze = (await pool.query(
      `insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at, unit_key, snoozed_from)
       values ($1,$2,'s','','x',$3,$3,$4,$5) returning id`,
      [id, userId, new Date('2027-02-19T00:00:00Z'), dueRow.unit_key, dueRow.id])).rows[0].id
    await pool.query(`update deliveries set status = 'sent' where id = $1`, [doneRow.id])
    await complete(doneRow.id, userId)
    const keep = items.filter((i) => i.id !== dueItem && i.id !== doneItem)
      .map((i) => ({ id: i.id, title: i.title, body: i.body, offsetDays: i.offset_days, buttonLabel: i.button_label }))
    await tx((c) => editRoutine(c, userId, id, { items: keep }, NOW))
    const st = async (d: string) => (await pool.query('select status from deliveries where id = $1', [d])).rows[0].status
    expect(await st(dueRow.id)).toBe('cancelled')
    expect(await st(snooze)).toBe('cancelled')
    expect(await st(doneRow.id)).toBe('sent')
    expect((await pool.query('select count(*)::int n from completions where delivery_id = $1', [doneRow.id])).rows[0].n).toBe(1)
  })

  it('항목 순서 변경 + 새 항목 추가, 완료 기록은 유지', async () => {
    const { userId } = await createTestUser(pool)
    const id = await travel(userId)
    const del = (await rows(id))[0]
    await complete(del.id, userId)
    const items = (await pool.query('select * from routine_items where routine_id = $1 order by position', [id])).rows
    const reordered = [...items].reverse()
      .map((i) => ({ id: i.id, title: i.title, body: i.body, offsetDays: i.offset_days }))
    reordered.push({ id: undefined as unknown as string, title: '새 항목', body: '', offsetDays: 0 })
    await tx((c) => editRoutine(c, userId, id, { items: reordered }, NOW))
    const after = (await pool.query('select title, position from routine_items where routine_id = $1 order by position', [id])).rows
    expect(after).toHaveLength(items.length + 1)
    expect(after.at(-1)).toMatchObject({ title: '새 항목' })
    expect(after[0].title).toBe(items.at(-1).title)
    expect((await pool.query('select count(*)::int n from completions where delivery_id = $1', [del.id])).rows[0].n).toBe(1)
    expect((await rows(id)).some((d) => d.id === del.id)).toBe(true)
  })

  it('name 변경은 대기 행 제목에 반영, emoji만 바꾸면 행 id 그대로', async () => {
    const { userId } = await createTestUser(pool)
    const id = await travel(userId)
    const before = await rows(id)
    await tx((c) => editRoutine(c, userId, id, { emoji: '🚀' }, NOW))
    expect((await rows(id)).map((d) => d.id)).toEqual(before.map((d) => d.id))
    await tx((c) => editRoutine(c, userId, id, { name: '새 이름' }, NOW))
    const after = await rows(id)
    expect(after.every((d) => d.title.includes('새 이름'))).toBe(true)
  })
})

describe('HTTP', () => {
  const patch = (app: ReturnType<typeof buildApp>, auth: Record<string, string>, id: string, payload: unknown) =>
    app.inject({ method: 'PATCH', url: `/v1/routines/${id}`, headers: auth, payload: payload as object })

  it('PATCH 200 상세, 남의 것·uuid 아님 404, 활성 아니면 409', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const me = await createTestUser(pool)
    const other = await createTestUser(pool)
    const id = await travel(me.userId, '2099-03-10')
    const r = await patch(app, me.auth, id, { emoji: '🚀', notifyTime: '08:30' })
    expect(r.statusCode).toBe(200)
    expect(r.json()).toMatchObject({ id, emoji: '🚀', notifyTime: '08:30', status: 'active' })
    expect((await patch(app, other.auth, id, { emoji: 'x' })).statusCode).toBe(404)
    expect((await patch(app, me.auth, 'nope', { emoji: 'x' })).statusCode).toBe(404)
    await pool.query(`update routines set status = 'finished' where id = $1`, [id])
    const f = await patch(app, me.auth, id, { emoji: 'x' })
    expect(f.statusCode).toBe(409)
    expect(f.json()).toEqual({ error: 'not_active' })
  })

  it('(f) cycle 루틴에 items 보내면 400, 잘못된 값도 400', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const me = await createTestUser(pool)
    const cyc = await start(me.userId, 'home-savings-10y', { startDate: '2099-01-01', notifyMinutes: 540, timeZone: 'Asia/Seoul' })
    const date = await travel(me.userId, '2099-03-10')
    const foreign = (await pool.query('select id from routine_items where routine_id = $1 limit 1', [cyc])).rows[0]?.id
    const cases: [string, unknown][] = [
      [cyc, { items: [{ title: 'x', offsetDays: 1 }] }],
      [cyc, { baseDate: '2099-01-01' }],
      [cyc, { list: { perDay: 2 } }],
      [date, { cycle: { count: 2 } }],
      [date, { startDate: '2099-01-01' }],
      [date, { name: '' }],
      [date, { items: [] }],
      [date, { notifyTime: '25:00' }],
      [date, { items: [{ title: '', offsetDays: 1 }] }],
      [date, { items: [{ title: 'x', offsetDays: -1 }] }],
      [date, { items: [{ title: 'x', offsetDays: 1.5 }] }],
      [date, { items: [{ id: '00000000-0000-0000-0000-000000000000', title: 'x', offsetDays: 1 }] }],
      [cyc, { cycle: { interval: 0 } }],
      [cyc, { cycle: { count: 0 } }],
    ]
    if (foreign) cases.push([date, { items: [{ id: foreign, title: 'x', offsetDays: 1 }] }])
    for (const [id, body] of cases) {
      const r = await patch(app, me.auth, id, body)
      expect(r.statusCode, JSON.stringify(body)).toBe(400)
      expect(r.json()).toEqual({ error: 'invalid_edit' })
    }
  })

  it('(d) DELETE: 204, pending 전부 cancelled, 목록에서 빠지고 완료가 있으면 히스토리에 나온다', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const me = await createTestUser(pool)
    const id = await travel(me.userId, '2099-03-10')
    const quiet = await travel(me.userId, '2099-03-10')
    const first = (await rows(id))[0]
    await complete(first.id, me.userId)
    const r = await app.inject({ method: 'DELETE', url: `/v1/routines/${id}`, headers: me.auth })
    expect(r.statusCode).toBe(204)
    const rs = await rows(id)
    expect(rs.filter((d) => d.status === 'pending')).toHaveLength(0)
    expect(rs.filter((d) => d.status === 'cancelled')).toHaveLength(rs.length)
    expect((await pool.query('select count(*)::int n from completions where delivery_id = $1', [first.id])).rows[0].n).toBe(1)
    const row = (await pool.query('select status, deleted_at from routines where id = $1', [id])).rows[0]
    expect(row.status).toBe('deleted')
    expect(row.deleted_at).not.toBeNull()
    const list = await listRoutines(pool, me.userId, new Date())
    expect(list.map((x) => x.id)).toEqual([quiet])
    expect((await listHistory(pool, me.userId)).map((x) => x.id)).toContain(id)
    expect((await app.inject({ method: 'DELETE', url: `/v1/routines/${id}`, headers: me.auth })).statusCode).toBe(404)
  })

  it('DELETE 남의 것은 404', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const me = await createTestUser(pool)
    const other = await createTestUser(pool)
    const id = await travel(me.userId)
    expect((await app.inject({ method: 'DELETE', url: `/v1/routines/${id}`, headers: other.auth })).statusCode).toBe(404)
  })

  it('(e) restart: 새 루틴 201, 원래 루틴은 그대로, 템플릿이 지워져도 가능, downloads 불변', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const me = await createTestUser(pool)
    const other = await createTestUser(pool)
    const id = await travel(me.userId, '2099-03-10')
    await tx((c) => editRoutine(c, me.userId, id, { name: '내 여행' }, NOW))
    const origRows = await rows(id)
    await pool.query(`update routines set status = 'finished' where id = $1`, [id])
    const dl = (await pool.query('select sum(downloads)::int n from templates')).rows[0].n
    const body = { baseDate: '2099-05-10', notifyTime: '07:00', timeZone: 'Asia/Seoul' }
    const url = `/v1/routines/${id}/restart`
    // 원본 템플릿이 운영 정책으로 숨겨졌으면 다시 하기도 막는다(409 hidden).
    await pool.query(`update templates set hidden_at = now()`)
    const hidden = await app.inject({ method: 'POST', url, headers: me.auth, payload: body })
    expect(hidden.statusCode).toBe(409)
    expect(hidden.json()).toEqual({ error: 'hidden' })
    expect((await pool.query('select count(*)::int n from routines where user_id = $1', [me.userId])).rows[0].n).toBe(1)
    await pool.query(`update templates set hidden_at = null`)
    const r = await app.inject({ method: 'POST', url, headers: me.auth, payload: body })
    expect(r.statusCode).toBe(201)
    const nid = r.json().routineId as string
    expect(nid).not.toBe(id)
    const n = (await pool.query('select * from routines where id = $1', [nid])).rows[0]
    expect(n).toMatchObject({ name: '내 여행', status: 'active', user_id: me.userId, notify_minutes: 420 })
    expect(n.template_id).not.toBeNull()
    expect((await pool.query('select count(*)::int n from routine_items where routine_id = $1', [nid])).rows[0].n)
      .toBe((await pool.query('select count(*)::int n from routine_items where routine_id = $1', [id])).rows[0].n)
    expect((await rows(nid)).length).toBe(origRows.length)
    expect((await rows(id)).map((d) => d.id)).toEqual(origRows.map((d) => d.id))
    expect((await pool.query('select status from routines where id = $1', [id])).rows[0].status).toBe('finished')
    expect((await pool.query('select sum(downloads)::int n from templates')).rows[0].n).toBe(dl)
    expect((await app.inject({ method: 'POST', url, headers: other.auth, payload: body })).statusCode).toBe(404)
    expect((await app.inject({ method: 'POST', url, headers: me.auth, payload: { ...body, baseDate: undefined } })).statusCode).toBe(400)
    await tx((c) => deleteRoutine(c, me.userId, id, NOW))
    // R8: 삭제된 루틴도 다시 하기 가능
    const again = await app.inject({ method: 'POST', url, headers: me.auth, payload: body })
    expect(again.statusCode).toBe(201)
    const n2 = (await pool.query('select status from routines where id = $1', [again.json().routineId])).rows[0]
    expect(n2.status).toBe('active')
    // 다른 사람의 루틴은 여전히 null
    expect(await tx((c) => restartRoutine(c, other.userId, id, { baseDate: '2099-05-10', notifyMinutes: 420, timeZone: 'Asia/Seoul' }, NOW))).toBeNull()
  })

  it('legacy kind=test 루틴은 PATCH·restart 404', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const me = await createTestUser(pool)
    const id = (await pool.query(`insert into routines (user_id, name) values ($1,'t') returning id`, [me.userId])).rows[0].id
    expect((await pool.query('select kind from routines where id = $1', [id])).rows[0].kind).toBe('test')
    expect((await patch(app, me.auth, id, { emoji: 'x' })).statusCode).toBe(404)
    const r = await app.inject({ method: 'POST', url: `/v1/routines/${id}/restart`, headers: me.auth,
      payload: { startDate: '2099-05-10', notifyTime: '07:00', timeZone: 'Asia/Seoul' } })
    expect(r.statusCode).toBe(404)
  })

  it('상한 초과는 400 (PATCH invalid_edit, start/restart invalid_start)', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const me = await createTestUser(pool)
    const id = await travel(me.userId, '2099-03-10')
    const item = { title: 't', offsetDays: 0 }
    const edits: Record<string, unknown>[] = [
      { items: Array.from({ length: 101 }, () => item) },
      { cycle: { count: 1001 } }, { cycle: { interval: 366 } }, { list: { perDay: 101 } },
    ]
    for (const e of edits) {
      const r = await patch(app, me.auth, id, e)
      expect(r.statusCode).toBe(400)
      expect(r.json()).toEqual({ error: 'invalid_edit' })
    }
    expect((await patch(app, me.auth, id, { items: Array.from({ length: 100 }, () => item) })).statusCode).toBe(200)
    const body = { baseDate: '2099-05-10', notifyTime: '07:00', timeZone: 'Asia/Seoul', perDay: 101 }
    for (const url of [`/v1/routines/${id}/restart`, `/v1/templates/${await tplId('travel-abroad')}/start`]) {
      const r = await app.inject({ method: 'POST', url, headers: me.auth, payload: body })
      expect(r.statusCode).toBe(400)
      expect(r.json()).toEqual({ error: 'invalid_start' })
    }
  })
})
