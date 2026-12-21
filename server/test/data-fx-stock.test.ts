import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type pg from 'pg'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import type { DataEnv } from '../src/data/types.js'
import { SOURCES } from '../src/data/registry.js'
import { DataFetchError, getJson } from '../src/data/http.js'
import { createTestUser, resetDb, startFakeHttp, testConfig, testPool, type FakeHttpResponse, type FakeHttpRequest } from './helpers.js'

const FX_KEY = 'secret-fx-key-123'
const STOCK_KEY = 'secret-stock-key-456'
// 서울 2026-12-18(금) 12:00
const NOW = new Date('2026-12-18T03:00:00Z')

function env(url: string, timeoutMs = 3000): DataEnv {
  return {
    bases: { koreaexim: url, dataGoKr: url, seoulSubway: url, seoulBus: url, opinet: url },
    keys: { koreaexim: FX_KEY, dataGoKr: STOCK_KEY },
    enabled: ['fx', 'stock'],
    timeoutMs,
  }
}

const fxRow = (cur: string, rate: string, result = 1) => ({ result, cur_unit: cur, deal_bas_r: rate, cur_nm: '' })

async function withServer<T>(handler: (r: FakeHttpRequest) => FakeHttpResponse, fn: (url: string, requests: FakeHttpRequest[]) => Promise<T>) {
  const s = await startFakeHttp(handler)
  try {
    return await fn(s.url, s.requests)
  } finally {
    await s.close()
  }
}

// 날짜별 환율 응답. 없는 날짜는 빈 배열.
const fxByDate = (days: Record<string, unknown[]>) => (r: FakeHttpRequest): FakeHttpResponse => ({
  status: 200,
  body: days[r.url.searchParams.get('searchdate') ?? ''] ?? [],
})

describe('fx', () => {
  const fx = SOURCES.fx!

  it('오늘 값과 전날 대비', async () => {
    await withServer(
      fxByDate({
        '20261218': [fxRow('JPY(100)', '905.1'), fxRow('USD', '1,380.5')],
        '20261217': [fxRow('USD', '1,384.7')],
      }),
      async (url, requests) => {
        expect(await fx.fetch(env(url), { currency: 'USD' }, NOW, {})).toEqual({ rate: 1380.5, change: -4.2 })
        const q = requests[0]!.url
        expect(q.pathname).toBe('/site/program/financial/exchangeJSON')
        expect(q.searchParams.get('authkey')).toBe(FX_KEY)
        expect(q.searchParams.get('data')).toBe('AP01')
      },
    )
  })

  it('오늘·어제가 비면 그 전날 값을 쓴다', async () => {
    await withServer(
      fxByDate({ '20261216': [fxRow('USD', '1,390.0')], '20261215': [fxRow('USD', '1,385.0')] }),
      async (url) => {
        expect(await fx.fetch(env(url), { currency: 'USD' }, NOW, {})).toEqual({ rate: 1390, change: 5 })
      },
    )
  })

  it('전 영업일을 7일 안에 못 찾으면 change 없이 준다', async () => {
    await withServer(fxByDate({ '20261218': [fxRow('USD', '1,380.5')] }), async (url, requests) => {
      expect(await fx.fetch(env(url), { currency: 'USD' }, NOW, {})).toEqual({ rate: 1380.5 })
      expect(requests).toHaveLength(8)
    })
  })

  it('7일 모두 비면 null', async () => {
    await withServer(fxByDate({}), async (url, requests) => {
      expect(await fx.fetch(env(url), { currency: 'USD' }, NOW, {})).toBeNull()
      expect(requests).toHaveLength(7)
    })
  })

  it('result가 1이 아니면 오류이고 메시지에 키가 없다', async () => {
    await withServer(fxByDate({ '20261218': [fxRow('', '', 3)] }), async (url) => {
      const err = await fx.fetch(env(url), { currency: 'USD' }, NOW, {}).catch((e) => e)
      expect(err).toBeInstanceOf(DataFetchError)
      expect(String(err.message)).not.toContain(FX_KEY)
      expect(String(err.message)).not.toContain(url)
    })
  })

  it('currency 선택지는 정해진 10개', () => {
    const opts = fx.staticOptions!('currency', null)
    expect(opts.map((o) => o.code)).toEqual(['USD', 'JPY(100)', 'EUR', 'CNH', 'GBP', 'CHF', 'CAD', 'AUD', 'HKD', 'SGD'])
    expect(opts[1]).toEqual({ code: 'JPY(100)', name: '일본 엔(100엔)' })
  })
})

describe('stock', () => {
  const stock = SOURCES.stock!
  const items = (item: unknown) => ({
    status: 200,
    body: { response: { header: { resultCode: '00', resultMsg: 'NORMAL SERVICE.' }, body: { items: { item } } } },
  })

  it('basDt가 가장 큰 행의 종가와 등락률', async () => {
    await withServer(
      () => items([
        { basDt: '20261216', clpr: '70000', fltRt: '-.45' },
        { basDt: '20261217', clpr: '71500', fltRt: '1.23' },
      ]),
      async (url, requests) => {
        expect(await stock.fetch(env(url), { stock: '005930' }, NOW, {})).toEqual({ close: 71500, rate: 1.23 })
        const q = requests[0]!.url
        expect(q.pathname).toBe('/1160100/GetStockSecuritiesInfoService_V3/getStockPriceInfo')
        expect(q.searchParams.get('serviceKey')).toBe(STOCK_KEY)
        expect(q.searchParams.get('srtnCd')).toBe('005930')
        expect(q.searchParams.get('beginBasDt')).toBe('20261208')
        expect(q.searchParams.get('resultType')).toBe('json')
      },
    )
  })

  it('항목이 없으면 null', async () => {
    await withServer(() => items([]), async (url) => {
      expect(await stock.fetch(env(url), { stock: '005930' }, NOW, {})).toBeNull()
    })
  })

  it('응답이 늦으면 타임아웃 오류이고 메시지에 키가 없다', async () => {
    await withServer(() => ({ ...items([]), delayMs: 5000 }), async (url) => {
      const started = Date.now()
      const err = await stock.fetch(env(url, 200), { stock: '005930' }, NOW, {}).catch((e) => e)
      expect(Date.now() - started).toBeLessThan(2000)
      expect(err).toBeInstanceOf(DataFetchError)
      expect(String(err.message)).not.toContain(STOCK_KEY)
      expect(String(err.message)).not.toContain(url)
    })
  })

  it('종목이 없으면 부르지 않고 null', async () => {
    await withServer(() => items([{ basDt: '20261217', clpr: '71500', fltRt: '1.23' }]), async (url, requests) => {
      expect(await stock.fetch(env(url), {}, NOW, {})).toBeNull()
      expect(await stock.fetch(env(url), { stock: '' }, NOW, {})).toBeNull()
      expect(requests).toHaveLength(0)
    })
  })

  it('2xx가 아니면 오류', async () => {
    await withServer(() => ({ status: 500 }), async (url) => {
      const err = await stock.fetch(env(url), { stock: '005930' }, NOW, {}).catch((e) => e)
      expect(err).toBeInstanceOf(DataFetchError)
      expect(String(err.message)).not.toContain(STOCK_KEY)
    })
  })
})

describe('getJson', () => {
  it('2xx가 아니면 본문을 취소하고 오류', async () => {
    let cancelled = false
    const body = new ReadableStream({ cancel: () => { cancelled = true } })
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, { status: 503 }))
    try {
      const err = await getJson('http://example.invalid/x', env('http://example.invalid')).catch((e: Error) => e)
      expect(err).toBeInstanceOf(DataFetchError)
      expect((err as Error).message).toBe('http 503')
      expect(cancelled).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('config', () => {
  const base = { DATABASE_URL: 'x', JWT_SECRET: 'x', APNS_KEY_P8: 'x', APNS_KEY_ID: 'x', APNS_TEAM_ID: 'x' }

  it('DATA_SOURCES 기본값에는 stock이 없다', () => {
    const c = loadConfig(base)
    expect(c.data.sources).toEqual(['fx', 'weather', 'air', 'subway', 'bus', 'uv', 'pollen'])
    expect(c.data.keys).toEqual({ dataGoKr: undefined, koreaexim: undefined, seoulSubway: undefined })
    expect(c.data.bases).toEqual({
      koreaexim: 'https://oapi.koreaexim.go.kr',
      dataGoKr: 'https://apis.data.go.kr',
      seoulSubway: 'http://swopenapi.seoul.go.kr',
      seoulBus: 'http://ws.bus.go.kr',
      opinet: 'https://www.opinet.co.kr',
    })
  })

  it('DATA_SOURCES와 키를 읽는다', () => {
    const c = loadConfig({ ...base, DATA_SOURCES: 'fx, stock', KOREAEXIM_KEY: 'k1', DATA_GO_KR_KEY: 'k2', SEOUL_SUBWAY_KEY: 'k3' })
    expect(c.data.sources).toEqual(['fx', 'stock'])
    expect(c.data.keys).toEqual({ dataGoKr: 'k2', koreaexim: 'k1', seoulSubway: 'k3' })
  })
})

describe('data API', () => {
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

  const sourcesOf = async (config = testConfig()) => {
    const app = buildApp({ config, pool })
    const { auth } = await createTestUser(pool)
    const r = await app.inject({ method: 'GET', url: '/v1/data/sources', headers: auth })
    expect(r.statusCode).toBe(200)
    return r.json() as { id: string }[]
  }
  const withSources = (sources: string[], keys = testConfig().data.keys) =>
    testConfig({ data: { ...testConfig().data, sources, keys } })

  it('로그인이 필요하다', async () => {
    const app = buildApp({ config: testConfig(), pool })
    expect((await app.inject({ method: 'GET', url: '/v1/data/sources' })).statusCode).toBe(401)
    expect((await app.inject({ method: 'GET', url: '/v1/data/options?source=fx&input=currency' })).statusCode).toBe(401)
  })

  it('기본값에서는 stock이 빠진다', async () => {
    const list = await sourcesOf()
    expect(list.map((s) => s.id)).toEqual(['fx', 'weather', 'air', 'subway'])
    expect(list[0]).toEqual({
      id: 'fx',
      name: '환율',
      attribution: '한국수출입은행 · 현재환율',
      inputs: [{ name: 'currency', label: expect.any(String), parent: null }],
      values: [
        { key: 'rate', label: '환율', numeric: true, unit: '원', sample: expect.any(String), grade: false },
        { key: 'change', label: '전날 대비', numeric: true, unit: '원', sample: expect.any(String), grade: false },
      ],
    })
  })

  it('DATA_SOURCES=fx,stock 이고 키가 있으면 둘 다', async () => {
    const list = await sourcesOf(withSources(['fx', 'stock']))
    expect(list.map((s) => s.id)).toEqual(['fx', 'stock'])
  })

  it('키가 없는 소스는 빠진다', async () => {
    const list = await sourcesOf(withSources(['fx', 'stock'], { dataGoKr: 'k' }))
    expect(list.map((s) => s.id)).toEqual(['stock'])
  })

  it('static 선택지를 이름으로 거른다', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const { auth } = await createTestUser(pool)
    const r = await app.inject({ method: 'GET', url: `/v1/data/options?source=fx&input=currency&q=${encodeURIComponent('달러')}`, headers: auth })
    expect(r.statusCode).toBe(200)
    expect(r.json().options.map((o: { code: string }) => o.code)).toEqual(['USD', 'CAD', 'AUD', 'HKD', 'SGD'])
  })

  it('table 선택지는 data_options에서 이름으로 찾는다', async () => {
    await pool.query(
      `insert into data_options (source, input, code, name) values
       ('stock', 'stock', '005930', '삼성전자'), ('stock', 'stock', '000660', 'SK하이닉스'), ('stock', 'stock', '005935', '삼성전자우')`,
    )
    const app = buildApp({ config: withSources(['stock']), pool })
    const { auth } = await createTestUser(pool)
    const get = (qs: string) => app.inject({ method: 'GET', url: `/v1/data/options?source=stock&input=stock${qs}`, headers: auth })
    const r = await get(`&q=${encodeURIComponent('삼성')}`)
    expect(r.statusCode).toBe(200)
    expect(r.json().options).toEqual([{ code: '005930', name: '삼성전자' }, { code: '005935', name: '삼성전자우' }])
    // q가 없으면 이름순(정렬 순서는 DB collation에 따른다)
    expect((await get('')).json().options.map((o: { name: string }) => o.name).sort()).toEqual(['SK하이닉스', '삼성전자', '삼성전자우'].sort())
    expect((await get('&q=%25')).json().options).toEqual([])
  })

  it('꺼진 소스·없는 입력은 404', async () => {
    const app = buildApp({ config: testConfig(), pool })
    const { auth } = await createTestUser(pool)
    const get = (qs: string) => app.inject({ method: 'GET', url: `/v1/data/options?${qs}`, headers: auth })
    expect((await get('source=stock&input=stock')).statusCode).toBe(404)
    expect((await get('source=fx&input=nope')).statusCode).toBe(404)
    expect((await get('source=nope&input=currency')).statusCode).toBe(404)
  })
})
