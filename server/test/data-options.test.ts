import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import type pg from 'pg'
import { buildApp } from '../src/app.js'
import { seedOptions, syncOptions } from '../src/data/options.js'
import type { DataEnv, SourceId } from '../src/data/types.js'
import type { ApnsClient } from '../src/push/apns.js'
import { startWorker } from '../src/push/worker.js'
import { createTestUser, resetDb, startFakeHttp, testConfig, testPool, type FakeHttpRequest, type FakeHttpResponse } from './helpers.js'

const DATA_KEY = 'secret-data-key-345'
// 서울 2026-12-20(일) 09:00
const NOW = new Date('2026-12-20T00:00:00Z')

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

function env(url: string, enabled: SourceId[] = ['air']): DataEnv {
  return { bases: { koreaexim: url, dataGoKr: url, seoulSubway: url, seoulBus: url, opinet: url }, keys: { dataGoKr: DATA_KEY }, enabled, timeoutMs: 3000 }
}

async function withServer<T>(handler: (r: FakeHttpRequest) => FakeHttpResponse, fn: (url: string, requests: FakeHttpRequest[]) => Promise<T>) {
  const s = await startFakeHttp(handler)
  try {
    return await fn(s.url, s.requests)
  } finally {
    await s.close()
  }
}

const options = async (source: string, input: string) =>
  (await pool.query<{ code: string; name: string }>('select code, name from data_options where source = $1 and input = $2', [source, input]))
    .rows.sort((a, b) => (a.code < b.code ? -1 : 1))

const airList = (items: { stationName: string; addr: string }[]) => ({
  response: { header: { resultCode: '00' }, body: { totalCount: items.length, items } },
})

describe('생성한 선택지 JSON', () => {
  const read = (f: string): any[] => JSON.parse(readFileSync(new URL(`../content/data/${f}`, import.meta.url), 'utf8'))

  it('날씨 지역: 200개 이상, 격자 범위 안의 숫자', () => {
    const list = read('weather-regions.json')
    expect(list.length).toBeGreaterThanOrEqual(200)
    for (const r of list) {
      expect(typeof r.code).toBe('string')
      expect(typeof r.name).toBe('string')
      expect(Number.isInteger(r.nx) && r.nx >= 1 && r.nx <= 149).toBe(true)
      expect(Number.isInteger(r.ny) && r.ny >= 1 && r.ny <= 253).toBe(true)
    }
    expect(new Set(list.map((r) => r.code)).size).toBe(list.length)
    expect(list).toContainEqual({ code: '1111000000', name: '서울특별시 종로구', nx: 60, ny: 127 })
    expect(list.map((r) => r.name)).toContain('세종특별자치시')
    expect(list.map((r) => r.name)).not.toContain('이어도')
  })

  it('지하철 역: 250개 이상, 노선이 비어 있지 않다', () => {
    const list = read('subway-stations.json')
    expect(list.length).toBeGreaterThanOrEqual(250)
    for (const s of list) {
      expect(s.code).toBe(s.name)
      expect(s.lines.length).toBeGreaterThan(0)
      for (const l of s.lines) expect([typeof l.id, typeof l.name]).toEqual(['string', 'string'])
    }
    expect(list.find((s) => s.code === '강남').lines).toEqual([{ id: '1002', name: '2호선' }, { id: '1077', name: '신분당선' }])
  })
})

describe('seedOptions', () => {
  const get = async (qs: string) => {
    const app = buildApp({ config: testConfig(), pool })
    const { auth } = await createTestUser(pool)
    const r = await app.inject({ method: 'GET', url: `/v1/data/options?${qs}`, headers: auth })
    expect(r.statusCode).toBe(200)
    return r.json().options as { code: string; name: string }[]
  }

  it('지역·역을 넣고 선택지 API로 찾는다', async () => {
    await seedOptions(pool)
    expect((await get(`source=weather&input=region&q=${encodeURIComponent('종로')}`)).map((o) => o.name)).toContain('서울특별시 종로구')
    expect((await get(`source=subway&input=station&q=${encodeURIComponent('강남')}`)).map((o) => o.code)).toContain('강남')
    expect(await get(`source=subway&input=line&parent=${encodeURIComponent('강남')}`)).toEqual([
      { code: '1002', name: '2호선' }, { code: '1077', name: '신분당선' },
    ])
    const extra = (await pool.query(`select extra from data_options where source = 'weather' and code = '1111000000'`)).rows[0].extra
    expect(extra).toEqual({ nx: 60, ny: 127 })
  })

  it('seedOptions loads bus stops and uv/pollen regions', async () => {
    await seedOptions(pool)
    const bus = await options('bus', 'stop')
    expect(bus.find((o) => o.code === 'S01001')?.name).toContain('종로2가사거리')
    expect(bus.find((o) => o.code === 'G200000078')?.name).toContain('수일중학교')
    const weather = (await options('weather', 'region')).length
    expect((await options('uv', 'region')).length).toBe(weather)
    expect((await options('pollen', 'region')).length).toBe(weather)
  })

  it('reseed keeps routes extra', async () => {
    await seedOptions(pool)
    const extra = { routes: [{ id: '1', name: '470' }], routesAt: '2026-12-21T00:00:00Z' }
    await pool.query(`update data_options set extra = $1 where source = 'bus' and input = 'stop' and code = 'S01001'`, [JSON.stringify(extra)])
    await seedOptions(pool)
    const row = (await pool.query(`select extra from data_options where source = 'bus' and input = 'stop' and code = 'S01001'`)).rows[0]
    expect(row.extra.routes).toEqual(extra.routes)
  }, 20_000)

  it('두 번 돌려도 같은 행 수', async () => {
    await seedOptions(pool)
    const count = async () => (await pool.query('select count(*)::int as n from data_options')).rows[0].n
    const first = await count()
    await pool.query(`update data_options set name = '바뀜' where source = 'subway' and code = '강남'`)
    await seedOptions(pool)
    expect(await count()).toBe(first)
    expect((await options('subway', 'station')).find((o) => o.code === '강남')?.name).toBe('강남')
  }, 20_000)
})

describe('syncOptions', () => {
  it('측정소 목록을 받고, 없어진 측정소는 지우고, 실패하면 그대로 둔다', async () => {
    let reply: FakeHttpResponse = {
      status: 200,
      body: airList([{ stationName: '강남구', addr: '서울 강남구 학동로 426' }, { stationName: '중구', addr: '' }]),
    }
    await withServer(() => reply, async (url, requests) => {
      await syncOptions(pool, env(url), NOW)
      expect(await options('air', 'station')).toEqual([
        { code: '강남구', name: '강남구 (서울 강남구 학동로 426)' }, { code: '중구', name: '중구' },
      ])
      expect(requests[0]!.url.pathname).toBe('/B552584/MsrstnInfoInqireSvc/getMsrstnList')
      expect(Object.fromEntries(requests[0]!.url.searchParams)).toEqual({
        serviceKey: DATA_KEY, returnType: 'json', numOfRows: '1000', pageNo: '1',
      })

      reply = { status: 200, body: airList([{ stationName: '중구', addr: '서울 중구 덕수궁길 15' }]) }
      await syncOptions(pool, env(url), NOW)
      expect(await options('air', 'station')).toEqual([{ code: '중구', name: '중구 (서울 중구 덕수궁길 15)' }])

      for (const bad of [{ status: 500 }, { status: 200, body: airList([]) }, { status: 200, body: { response: { header: { resultCode: '30' } } } }]) {
        reply = bad
        await expect(syncOptions(pool, env(url), NOW)).resolves.toBeDefined()
        expect(await options('air', 'station')).toEqual([{ code: '중구', name: '중구 (서울 중구 덕수궁길 15)' }])
      }
    })
  })

  it('주가가 꺼져 있으면 주가 API를 부르지 않는다', async () => {
    await withServer(() => ({ status: 200, body: airList([{ stationName: '중구', addr: '' }]) }), async (url, requests) => {
      await syncOptions(pool, env(url, ['air', 'weather', 'subway', 'fx']), NOW)
      expect(requests.map((r) => r.url.pathname)).toEqual(['/B552584/MsrstnInfoInqireSvc/getMsrstnList'])
    })
  })

  it('주가: 오늘부터 거슬러 자료 있는 날을 찾고 페이지를 모두 받는다', async () => {
    const page = (items: { srtnCd: string; itmsNm: string }[], total: number) => ({
      response: { header: { resultCode: '00' }, body: { totalCount: total, items: { item: items } } },
    })
    const handler = (r: FakeHttpRequest): FakeHttpResponse => {
      const p = r.url.searchParams
      if (p.get('basDt') !== '20261218') return { status: 200, body: { response: { header: { resultCode: '00' }, body: { totalCount: 0, items: '' } } } }
      if (p.get('pageNo') === '1') return { status: 200, body: page([{ srtnCd: '005930', itmsNm: '삼성전자' }], 2) }
      return { status: 200, body: page([{ srtnCd: '000660', itmsNm: 'SK하이닉스' }], 2) }
    }
    await withServer(handler, async (url, requests) => {
      await syncOptions(pool, env(url, ['stock']), NOW)
      expect(await options('stock', 'stock')).toEqual([
        { code: '000660', name: 'SK하이닉스 (000660)' }, { code: '005930', name: '삼성전자 (005930)' },
      ])
      expect(requests.every((r) => r.url.pathname === '/1160100/GetStockSecuritiesInfoService_V3/getStockPriceInfo')).toBe(true)
      expect(requests.map((r) => `${r.url.searchParams.get('basDt')}/${r.url.searchParams.get('pageNo')}`)).toEqual([
        '20261220/1', '20261219/1', '20261218/1', '20261218/2',
      ])
      expect(requests[0]!.url.searchParams.get('numOfRows')).toBe('1000')
    })
  })
})

describe('워커의 선택지 동기화', () => {
  it('시작할 때 한 번 syncOptions를 돌린다', async () => {
    const apns: ApnsClient = { send: async () => ({ kind: 'ok' }), close: async () => {} }
    await withServer(() => ({ status: 200, body: airList([{ stationName: '중구', addr: '' }]) }), async (url) => {
      const w = startWorker({ pool, apns, data: env(url) }, 10_000, () => NOW)
      for (let i = 0; i < 50 && (await options('air', 'station')).length === 0; i++) {
        await new Promise((r) => setTimeout(r, 20))
      }
      await w.stop()
      expect(await options('air', 'station')).toEqual([{ code: '중구', name: '중구' }])
    })
  })

  it('실패하면 다음 날이 아니라 1시간 뒤에 다시 한다', async () => {
    const apns: ApnsClient = { send: async () => ({ kind: 'ok' }), close: async () => {} }
    let reply: FakeHttpResponse = { status: 500 }
    let now = NOW
    const wait = async (until: () => boolean | Promise<boolean>) => {
      for (let i = 0; i < 100 && !(await until()); i++) await new Promise((r) => setTimeout(r, 20))
    }
    await withServer(() => reply, async (url, all) => {
      // 공휴일 동기화 요청은 세지 않는다.
      const requests = { get length() { return all.filter((r) => !r.url.pathname.includes('SpcdeInfoService')).length } }
      const w = startWorker({ pool, apns, data: env(url) }, 10, () => now)
      try {
        await wait(() => requests.length >= 1)
        expect(requests).toHaveLength(1)
        reply = { status: 200, body: airList([{ stationName: '중구', addr: '' }]) }
        now = new Date(NOW.getTime() + 30 * 60_000)
        await new Promise((r) => setTimeout(r, 200))
        expect(requests).toHaveLength(1)
        now = new Date(NOW.getTime() + 61 * 60_000)
        await wait(async () => (await options('air', 'station')).length > 0)
        expect(await options('air', 'station')).toEqual([{ code: '중구', name: '중구' }])
        // 성공한 뒤에는 같은 날 다시 하지 않는다.
        const n = requests.length
        now = new Date(NOW.getTime() + 3 * 60 * 60_000)
        await new Promise((r) => setTimeout(r, 200))
        expect(requests).toHaveLength(n)
      } finally {
        await w.stop()
      }
    })
  })
})
