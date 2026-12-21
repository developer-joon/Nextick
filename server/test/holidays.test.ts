import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import type { DataEnv } from '../src/data/types.js'
import { fetchHolidays, syncHolidays } from '../src/data/holidays.js'
import { DataFetchError } from '../src/data/http.js'
import { resetDb, startFakeHttp, testPool, type FakeHttpRequest, type FakeHttpResponse } from './helpers.js'

const KEY = 'secret-holiday-key-345'
const PATH = '/B090041/openapi/service/SpcdeInfoService/getRestDeInfo'
// 서울 2026-12-21(월) 12:00
const NOW = new Date('2026-12-21T03:00:00Z')

const fixture = (): any => JSON.parse(readFileSync(new URL('./fixtures/data/holiday-2026.json', import.meta.url), 'utf8'))
const wrap = (items: unknown) => ({ response: { header: { resultCode: '00', resultMsg: 'NORMAL SERVICE.' }, body: { items } } })

function env(url: string, key: string | null = KEY): DataEnv {
  return {
    bases: { koreaexim: url, dataGoKr: url, seoulSubway: url, seoulBus: url, opinet: url },
    keys: { dataGoKr: key ?? undefined },
    enabled: [],
    timeoutMs: 3000,
  }
}

async function withServer<T>(handler: (r: FakeHttpRequest) => FakeHttpResponse, fn: (url: string, requests: FakeHttpRequest[]) => Promise<T>) {
  const s = await startFakeHttp(handler)
  try {
    return await fn(s.url, s.requests)
  } finally {
    await s.close()
  }
}

describe('fetchHolidays', () => {
  it('parses 2026 list', async () => {
    await withServer(() => ({ status: 200, body: fixture() }), async (url, requests) => {
      const list = await fetchHolidays(env(url), 2026)
      expect(list).toHaveLength(22)
      expect(list).toContainEqual({ day: '2026-03-02', name: '대체공휴일(삼일절)' })
      expect(requests[0]!.url.pathname).toBe(PATH)
      const q = requests[0]!.url.searchParams
      expect(q.get('solYear')).toBe('2026')
      expect(q.get('_type')).toBe('json')
      expect(q.get('numOfRows')).toBe('100')
      expect(q.get('serviceKey')).toBe(KEY)
    })
  })

  it('single item object', async () => {
    const body = wrap({ item: { dateKind: '01', dateName: '신정', isHoliday: 'Y', locdate: 20270101, seq: 1 } })
    await withServer(() => ({ status: 200, body }), async (url) => {
      expect(await fetchHolidays(env(url), 2027)).toEqual([{ day: '2027-01-01', name: '신정' }])
    })
  })

  it('empty items', async () => {
    await withServer(() => ({ status: 200, body: wrap('') }), async (url) => {
      expect(await fetchHolidays(env(url), 2027)).toEqual([])
    })
  })

  it('isHoliday N skipped', async () => {
    const body = wrap({ item: [
      { dateKind: '01', dateName: '신정', isHoliday: 'Y', locdate: 20270101, seq: 1 },
      { dateKind: '02', dateName: '국군의 날', isHoliday: 'N', locdate: 20271001, seq: 1 },
    ] })
    await withServer(() => ({ status: 200, body }), async (url) => {
      expect(await fetchHolidays(env(url), 2027)).toEqual([{ day: '2027-01-01', name: '신정' }])
    })
  })

  it('resultCode not 00 throws DataFetchError without the key', async () => {
    const body = { response: { header: { resultCode: '30', resultMsg: 'bad' } } }
    await withServer(() => ({ status: 200, body }), async (url) => {
      const err = await fetchHolidays(env(url), 2026).catch((e) => e)
      expect(err).toBeInstanceOf(DataFetchError)
      expect(String(err.message)).not.toContain(KEY)
    })
  })
})

describe('syncHolidays', () => {
  const pool = testPool()
  beforeEach(() => resetDb(pool))
  afterAll(() => pool.end())

  const days = async (year: number) =>
    (await pool.query<{ d: string }>(`select to_char(day, 'YYYY-MM-DD') as d from holidays where extract(year from day) = $1 order by day`, [year])).rows.map((r) => r.d)

  it('syncHolidays replaces a year', async () => {
    await pool.query(`insert into holidays (day, name) values ('2026-07-18', '옛 행'), ('2027-05-05', '어린이날')`)
    await withServer((r) => (r.url.searchParams.get('solYear') === '2026' ? { status: 200, body: fixture() } : { status: 500 }), async (url) => {
      expect(await syncHolidays(pool, env(url), NOW)).toEqual({ '2026': 22, '2027': 'failed' })
    })
    const y2026 = await days(2026)
    expect(y2026).toHaveLength(22)
    expect(y2026).not.toContain('2026-07-18')
    expect(await days(2027)).toEqual(['2027-05-05'])
  })

  it('empty year keeps rows', async () => {
    await pool.query(`insert into holidays (day, name) values ('2027-05-05', '어린이날')`)
    await withServer((r) => ({ status: 200, body: r.url.searchParams.get('solYear') === '2026' ? fixture() : wrap('') }), async (url) => {
      expect(await syncHolidays(pool, env(url), NOW)).toEqual({ '2026': 22, '2027': 0 })
    })
    expect(await days(2027)).toEqual(['2027-05-05'])
  })

  it('no key', async () => {
    await withServer(() => ({ status: 200, body: fixture() }), async (url, requests) => {
      expect(await syncHolidays(pool, env(url, null), NOW)).toEqual({})
      expect(requests).toHaveLength(0)
    })
  })
})
