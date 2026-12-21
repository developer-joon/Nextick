import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type pg from 'pg'
import { buildApp } from '../src/app.js'
import { seedOfficial } from '../src/seed.js'
import { createTestUser, testConfig, testPool, resetDb } from './helpers.js'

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
  it('두 번 돌려도 템플릿 12개, 항목 수가 같다', async () => {
    expect(await seedOfficial(pool, dir)).toEqual({ upserted: 12 })
    const first = await snapshot()
    expect(first.templates).toHaveLength(12)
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
    expect(rows.map((r) => r.offset_days)).toEqual([120, 90, 60, 45, 30, 14, 3, 1])
  })

  it('동시에 돌려도 실패하거나 중복되지 않는다', async () => {
    await Promise.all([seedOfficial(pool, dir), seedOfficial(pool, dir), seedOfficial(pool, dir)])
    expect((await snapshot()).items).toBe(8)
  })

  it('데이터 루틴: 워크플로우와 요일이 들어가고, 받는 사람이 고른 값으로 시작된다', async () => {
    await seedOfficial(pool, dir)
    const { rows } = await pool.query(
      `select slug, cycle_weekdays, workflow from templates where workflow is not null order by slug`,
    )
    expect(rows.map((r) => r.slug)).toEqual([
      'air-mask', 'air-walk', 'bus-commute', 'fx-daily', 'pollen-alert', 'subway-commute', 'uv-sunscreen',
      'weather-cold-tomorrow', 'weather-morning', 'weather-umbrella',
    ])
    const by = Object.fromEntries(rows.map((r) => [r.slug, r]))
    expect(by['fx-daily'].cycle_weekdays).toEqual([1, 2, 3, 4, 5])
    expect(by['weather-umbrella'].cycle_weekdays).toBeNull()
    expect(by['weather-umbrella'].workflow.condition).toEqual({ key: 'today_pop', op: 'gte', threshold: 60, enabled: true })

    await pool.query(
      `insert into data_options (source, input, code, name, extra) values
         ('weather', 'region', '1111000000', '서울특별시 종로구', '{"nx":60,"ny":127}'),
         ('air', 'station', '종로구', '종로구', '{}'),
         ('subway', 'station', '서울', '서울', '{"lines":[{"id":"1001","name":"1호선"}]}'),
         ('uv', 'region', '1111000000', '서울특별시 종로구', '{}'),
         ('pollen', 'region', '1111000000', '서울특별시 종로구', '{}')`,
    )
    await pool.query(
      `insert into data_options (source, input, code, name, extra) values ('bus', 'stop', 'S01001', '광화문', $1)`,
      [JSON.stringify({ routes: [{ id: '100100073', name: '470 (상암차고지 방향)' }], routesAt: new Date().toISOString() })],
    )
    const base = testConfig()
    const a = buildApp({ config: testConfig({ data: { ...base.data, sources: [...base.data.sources, 'bus', 'uv', 'pollen'] } }), pool })
    const u = await createTestUser(pool)
    const inputs: Record<string, Record<string, string>> = {
      'weather-umbrella': { region: '1111000000' }, 'weather-cold-tomorrow': { region: '1111000000' },
      'weather-morning': { region: '1111000000' }, 'air-mask': { station: '종로구' }, 'air-walk': { station: '종로구' },
      'fx-daily': { currency: 'USD' }, 'subway-commute': { station: '서울', line: '1001', direction: '상행' },
      'bus-commute': { stop: 'S01001', route: '100100073' }, 'uv-sunscreen': { region: '1111000000' },
      'pollen-alert': { region: '1111000000', kind: 'oak' },
    }
    const ids = await pool.query(`select slug, id from templates where workflow is not null`)
    for (const { slug, id } of ids.rows) {
      const r = await a.inject({ method: 'POST', url: `/v1/templates/${id}/start`, headers: u.auth,
        payload: { startDate: '2099-03-09', notifyTime: '07:00', timeZone: 'Asia/Seoul', dataInputs: { cycle: inputs[slug] } } })
      expect(r.statusCode, slug).toBe(201)
    }
  })

  it('워크플로우가 틀린 공식 루틴은 넣지 않고 멈춘다', async () => {
    const bad = await mkdtemp(join(tmpdir(), 'seed-'))
    const t = JSON.parse(await readFile(join(dir, 'weather-umbrella.json'), 'utf8'))
    t.cycleBody = '{{없는 값}}'
    await writeFile(join(bad, 'bad.json'), JSON.stringify(t))
    await expect(seedOfficial(pool, bad)).rejects.toThrow('invalid workflow in official template weather-umbrella')
    expect((await pool.query('select count(*)::int n from templates')).rows[0].n).toBe(0)
  })

  it('fx-daily, subway-commute, bus-commute만 공휴일에 쉬고, 나머지는 쉬지 않는다', async () => {
    await seedOfficial(pool, dir)
    const { rows } = await pool.query(`select slug, skip_holidays from templates order by slug`)
    for (const r of rows) expect(r.skip_holidays, r.slug).toBe(['fx-daily', 'subway-commute', 'bus-commute'].includes(r.slug))
  })

  it('date형 템플릿에 skipHolidays가 있으면 넣지 않고 멈춘다', async () => {
    const bad = await mkdtemp(join(tmpdir(), 'seed-'))
    const t = JSON.parse(await readFile(join(dir, 'travel-abroad.json'), 'utf8'))
    t.skipHolidays = true
    await writeFile(join(bad, 'bad.json'), JSON.stringify(t))
    await expect(seedOfficial(pool, bad)).rejects.toThrow('invalid skipHolidays in official template travel-abroad')
    expect((await pool.query('select count(*)::int n from templates')).rows[0].n).toBe(0)
  })
})
