import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { resolve } from 'node:path'
import type pg from 'pg'
import { seedOfficial } from '../src/seed.js'
import { testPool, resetDb } from './helpers.js'

const dir = resolve(import.meta.dirname, '../content/official')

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

async function snapshot() {
  const t = await pool.query(`select slug, is_official, author_id, kind, category_id from templates order by slug`)
  const i = await pool.query(`select count(*)::int as n from template_items`)
  return { templates: t.rows, items: i.rows[0].n as number }
}

describe('seedOfficial', () => {
  it('두 번 돌려도 템플릿 2개, 항목 수가 같다', async () => {
    expect(await seedOfficial(pool, dir)).toEqual({ upserted: 2 })
    const first = await snapshot()
    expect(first.templates).toHaveLength(2)
    expect(first.templates.every((t) => t.is_official && t.author_id === null)).toBe(true)
    expect(first.items).toBe(8)
    await seedOfficial(pool, dir)
    expect(await snapshot()).toEqual(first)
  })

  it('항목은 교체된다', async () => {
    await seedOfficial(pool, dir)
    await pool.query(`update template_items set title = '바뀜'`)
    await seedOfficial(pool, dir)
    const { rows } = await pool.query(`select count(*)::int as n from template_items where title = '바뀜'`)
    expect(rows[0].n).toBe(0)
  })

  it('여행 템플릿은 출국일 기준 D-120..D-1 여덟 단계', async () => {
    await seedOfficial(pool, dir)
    const { rows } = await pool.query(
      `select i.offset_days from template_items i join templates t on t.id = i.template_id
       where t.slug = 'travel-abroad' order by i.position`,
    )
    expect(rows.map((r) => r.offset_days)).toEqual([-120, -90, -60, -45, -30, -14, -3, -1])
  })

  it('동시에 돌려도 실패하거나 중복되지 않는다', async () => {
    await Promise.all([seedOfficial(pool, dir), seedOfficial(pool, dir), seedOfficial(pool, dir)])
    expect((await snapshot()).items).toBe(8)
  })
})
