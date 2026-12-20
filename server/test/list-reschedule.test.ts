import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type pg from 'pg'
import { buildApp } from '../src/app.js'
import { createRoutineFromTemplate, editRoutine, snoozeDelivery, type EditPatch } from '../src/routines/store.js'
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

// 항목 10개, 하루 1개, 시작 12/1 09:00(Asia/Seoul). 12/1·12/2·12/3 행은 sent.
async function setup(sendMode: 'each' | 'bundle' = 'each') {
  const { userId, auth } = await createTestUser(pool)
  const t = (await pool.query(
    `insert into templates (slug, category_id, kind, name, list_per_day, list_send_mode)
     values ('l1','etc','list','리스트',1,'each') returning id`)).rows[0].id
  for (let i = 1; i <= 10; i++)
    await pool.query(`insert into template_items (template_id, position, title) values ($1,$2,$3)`, [t, i, `항목${i}`])
  const id = await tx((c) => createRoutineFromTemplate(c, userId, t,
    { startDate: '2026-12-01', notifyMinutes: 540, timeZone: 'Asia/Seoul', perDay: 1, sendMode },
    new Date('2026-11-30T00:00:00Z')))
  const items = (await pool.query('select id, position from routine_items where routine_id = $1', [id])).rows
  const no = new Map<string, number>(items.map((i) => [i.id, i.position]))
  await pool.query(
    `update deliveries set status = 'sent' where routine_id = $1 and send_at < '2026-12-03T12:00:00Z'`, [id])
  return { userId, auth, id, no }
}

const kst = (d: Date) => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 16).replace('T', ' ')
const rows = async (id: string) =>
  (await pool.query('select * from deliveries where routine_id = $1 order by send_at, id', [id])).rows
const edit = (userId: string, id: string, p: EditPatch, now: Date) => tx((c) => editRoutine(c, userId, id, p, now))
const NOW = new Date('2026-12-03T01:00:00Z') // 12/3 10:00 KST

describe('목록형 진행 중 수정', () => {
  it('하루 개수 변경: 남은 항목만 다음 날부터 하루 2개', async () => {
    const { userId, id, no } = await setup()
    await edit(userId, id, { list: { perDay: 2 } }, NOW)
    const all = await rows(id)
    const pending = all.filter((d) => d.status === 'pending')
    expect(pending).toHaveLength(7)
    expect(pending.slice(0, 4).map((d) => [kst(d.send_at), no.get(d.item_ids[0])])).toEqual([
      ['2026-12-04 09:00', 4], ['2026-12-04 09:30', 5], ['2026-12-05 09:00', 6], ['2026-12-05 09:30', 7],
    ])
    const planned = all.flatMap((d) => d.item_ids.map((x: string) => no.get(x))).sort((a, b) => a - b)
    expect(planned).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })

  it('묶음으로 변경: 날짜 키, 남은 항목을 3개씩', async () => {
    const { userId, id, no } = await setup()
    await edit(userId, id, { list: { perDay: 3, sendMode: 'bundle' } }, NOW)
    const pending = (await rows(id)).filter((d) => d.status === 'pending')
    expect(pending.map((d) => d.unit_key)).toEqual(['day:2026-12-04', 'day:2026-12-05', 'day:2026-12-06'])
    expect(pending.map((d) => d.item_ids.map((x: string) => no.get(x)))).toEqual([[4, 5, 6], [7, 8, 9], [10]])
  })

  it('미리 완료한 항목은 다시 계획되지 않는다', async () => {
    const { userId, id, no } = await setup()
    const d4 = (await rows(id)).find((d) => no.get(d.item_ids[0]) === 4)!
    await pool.query(`insert into completions (delivery_id, user_id, source, completed_at) values ($1,$2,'app',$3)`,
      [d4.id, userId, NOW])
    await edit(userId, id, { list: { perDay: 2 } }, NOW)
    const all = await rows(id)
    const planned = all.flatMap((d) => d.item_ids.map((x: string) => no.get(x))).sort((a, b) => a - b)
    expect(planned).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(all.find((d) => d.id === d4.id)).toBeDefined()
  })

  it('알림 시간만 변경(오늘 알림 전): 3번 항목이 오늘 새 시각에 온다', async () => {
    const { userId, id, no } = await setup()
    await pool.query(`update deliveries set status = 'pending' where routine_id = $1 and send_at > '2026-12-02T12:00:00Z'`, [id])
    await edit(userId, id, { notifyMinutes: 570 }, new Date('2026-12-02T23:00:00Z')) // 12/3 08:00 KST
    const pending = (await rows(id)).filter((d) => d.status === 'pending')
    expect(pending.map((d) => no.get(d.item_ids[0]))).toEqual([3, 4, 5, 6, 7, 8, 9, 10])
    expect(kst(pending[0].send_at)).toBe('2026-12-03 09:30')
  })

  it('묶음: 12/4 묶음을 미리 완료하면 새 계획은 12/5부터, 남은 항목은 한 번씩', async () => {
    const { userId, id, no } = await setup('bundle')
    const d4 = (await rows(id)).find((d) => d.unit_key === 'day:2026-12-04')!
    await pool.query(`insert into completions (delivery_id, user_id, source, completed_at) values ($1,$2,'app',$3)`,
      [d4.id, userId, NOW])
    await edit(userId, id, { list: { perDay: 2 } }, NOW)
    const all = await rows(id)
    const fresh = all.filter((d) => d.status === 'pending' && d.id !== d4.id)
    expect((await pool.query('select start_date::text as s from routines where id = $1', [id])).rows[0].s).toBe('2026-12-05')
    expect(fresh.map((d) => d.unit_key)).toEqual(['day:2026-12-05', 'day:2026-12-06', 'day:2026-12-07'])
    expect(fresh.map((d) => d.item_ids.map((x: string) => no.get(x)))).toEqual([[5, 6], [7, 8], [9, 10]])
    const planned = all.flatMap((d) => d.item_ids.map((x: string) => no.get(x))).sort((a, b) => a - b)
    expect(planned).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })

  it('GET 상세: 묶음 수정 뒤 units 키가 실제 행 키와 같고 progress.total은 단위마다 한 번', async () => {
    const { userId, auth, id } = await setup('bundle')
    await edit(userId, id, { list: { perDay: 3 } }, NOW)
    const app = buildApp({ config: testConfig(), pool })
    const res = await app.inject({ method: 'GET', url: `/v1/routines/${id}`, headers: auth })
    expect(res.statusCode).toBe(200)
    const d = res.json()
    const keys = (await rows(id)).map((r) => r.unit_key)
    expect(d.units.map((u: { unitKey: string }) => u.unitKey)).toEqual(keys)
    expect(keys).toEqual(['day:2026-12-01', 'day:2026-12-02', 'day:2026-12-03',
      'day:2026-12-04', 'day:2026-12-05', 'day:2026-12-06'])
    expect(d.progress).toEqual({ done: 0, total: 6 })
    await app.close()
  })

  // 살아 있는(보냈거나 보낼) 행의 항목 번호. 취소되고 완료도 없는 행은 뺀다.
  const liveItems = async (id: string, no: Map<string, number>) =>
    (await rows(id)).filter((d) => d.status !== 'cancelled')
      .flatMap((d) => d.item_ids.map((x: string) => no.get(x))).sort((a, b) => a - b)

  it('묶음: 수정 시점에 재시도 중인 지난 대기 행의 항목은 다시 계획하지 않는다', async () => {
    const { userId, id, no } = await setup('bundle')
    await pool.query(
      `update deliveries set status = 'pending', next_attempt_at = '2026-12-03T02:00:00Z'
       where routine_id = $1 and unit_key = 'day:2026-12-03'`, [id])
    await edit(userId, id, { list: { perDay: 2 } }, NOW)
    expect(await liveItems(id, no)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })

  it.each([
    ['알림 전', new Date('2026-12-02T23:00:00Z')], // 12/3 08:00 KST
    ['알림 뒤', NOW], // 12/3 10:00 KST
  ])('묶음: 보내기 전 단위를 미룬 뒤 수정(%s)해도 항목이 빠지거나 겹치지 않는다', async (_, editAt) => {
    const { userId, id, no } = await setup('bundle')
    await pool.query(`update deliveries set status = 'pending' where routine_id = $1 and unit_key = 'day:2026-12-03'`, [id])
    const d3 = (await rows(id)).find((d) => d.unit_key === 'day:2026-12-03')!
    const snoozedAt = new Date('2026-12-02T23:00:00Z')
    expect((await tx((c) => snoozeDelivery(c, userId, d3.id, snoozedAt))).code).toBe(201)
    await edit(userId, id, { list: { perDay: 2 } }, editAt)
    expect(await liveItems(id, no)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })
})
