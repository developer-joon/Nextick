import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type pg from 'pg'
import type { DataEnv, Source } from '../src/data/types.js'
import { SOURCES } from '../src/data/registry.js'
import { inputKey, readCache, refresh } from '../src/data/cache.js'
import { display } from '../src/data/format.js'
import { resetDb, startFakeHttp, testPool, type FakeHttpResponse } from './helpers.js'

const NOW = new Date('2026-12-18T03:00:00Z')
const at = (ms: number) => new Date(NOW.getTime() + ms)
const HOUR = 3_600_000

describe('inputKey', () => {
  it('키를 정렬해 k=v를 &로 잇는다', () => {
    expect(inputKey({ b: '2', a: '1' })).toBe('a=1&b=2')
  })
})

describe('refresh', () => {
  let pool: pg.Pool
  let fake: Awaited<ReturnType<typeof startFakeHttp>>
  let response: FakeHttpResponse
  let env: DataEnv
  const fx = SOURCES.fx!
  const inputs = { currency: 'USD' }
  const ok = (rate: string): FakeHttpResponse => ({ status: 200, body: [{ result: 1, cur_unit: 'USD', deal_bas_r: rate }] })

  beforeAll(async () => {
    pool = testPool()
    fake = await startFakeHttp(() => response)
    env = { bases: { koreaexim: fake.url, dataGoKr: fake.url, seoulSubway: fake.url, seoulBus: fake.url, opinet: fake.url }, keys: { koreaexim: 'k' }, enabled: ['fx'], timeoutMs: 1000 }
  })
  afterAll(async () => {
    await fake.close()
    await pool.end()
  })
  beforeEach(async () => {
    await resetDb(pool)
    fake.requests.length = 0
    response = ok('1,380.5')
  })

  it('캐시를 채운다', async () => {
    expect(await readCache(pool, 'fx', inputs)).toBeNull()
    await refresh(pool, env, fx, inputs, NOW, fx.ttlMs)
    expect(await readCache(pool, 'fx', inputs)).toEqual({ values: { rate: 1380.5, change: 0 }, fetchedAt: NOW })
  })

  it('ttl 안이면 다시 부르지 않는다', async () => {
    await refresh(pool, env, fx, inputs, NOW, fx.ttlMs)
    const n = fake.requests.length
    await refresh(pool, env, fx, inputs, at(HOUR - 1000), fx.ttlMs)
    expect(fake.requests.length).toBe(n)
    await refresh(pool, env, fx, inputs, at(HOUR + 1000), fx.ttlMs)
    expect(fake.requests.length).toBeGreaterThan(n)
  })

  it('실패 뒤 60초 안에는 다시 부르지 않고 61초 뒤엔 부른다. 실패해도 이전 값은 남는다', async () => {
    await refresh(pool, env, fx, inputs, NOW, fx.ttlMs)
    response = { status: 500 }
    const t0 = at(2 * HOUR)
    await expect(refresh(pool, env, fx, inputs, t0, fx.ttlMs)).resolves.toBeUndefined()
    const n = fake.requests.length
    await refresh(pool, env, fx, inputs, new Date(t0.getTime() + 59_000), fx.ttlMs)
    expect(fake.requests.length).toBe(n)
    await refresh(pool, env, fx, inputs, new Date(t0.getTime() + 61_000), fx.ttlMs)
    expect(fake.requests.length).toBeGreaterThan(n)
    expect(await readCache(pool, 'fx', inputs)).toEqual({ values: { rate: 1380.5, change: 0 }, fetchedAt: NOW })
  })

  it('table 입력의 data_options extra를 fetch에 넘긴다(캐시 키에는 넣지 않는다)', async () => {
    await pool.query(`insert into data_options (source, input, code, name, extra) values ('weather', 'region', 'R1', '서울특별시 종로구', '{"nx":60,"ny":127}')`)
    let got: unknown
    const weather: Source = { ...SOURCES.weather, fetch: async (_e, _i, _n, extras) => { got = extras; return { temp: 1 } } }
    await refresh(pool, env, weather, { region: 'R1' }, NOW, weather.ttlMs)
    expect(got).toEqual({ region: { nx: 60, ny: 127 } })
    expect(await readCache(pool, 'weather', { region: 'R1' })).toEqual({ values: { temp: 1 }, fetchedAt: NOW })
  })

  it('table 입력의 data_options 행이 없으면 부르지 않고 실패로 남긴다', async () => {
    let called = false
    const weather: Source = { ...SOURCES.weather, fetch: async () => { called = true; return { temp: 1 } } }
    await expect(refresh(pool, env, weather, { region: 'nope' }, NOW, weather.ttlMs)).resolves.toBeUndefined()
    expect(called).toBe(false)
    const { rows } = await pool.query('select values, failed_at from data_cache where source = $1', ['weather'])
    expect(rows).toEqual([{ values: null, failed_at: NOW }])
  })

  it('처음부터 실패하면 캐시가 없다', async () => {
    response = { status: 500 }
    await refresh(pool, env, fx, inputs, NOW, fx.ttlMs)
    expect(await readCache(pool, 'fx', inputs)).toBeNull()
  })
})

describe('display', () => {
  it('환율', () => {
    expect(display('fx', 'rate', 1380.5)).toBe('1,380.5')
    expect(display('fx', 'rate', 905.13)).toBe('905.1')
    expect(display('fx', 'change', 4.2)).toBe('+4.2')
    expect(display('fx', 'change', -4.2)).toBe('-4.2')
    expect(display('fx', 'change', 0)).toBe('0.0')
  })

  it('주가', () => {
    expect(display('stock', 'close', 71500)).toBe('71,500')
    expect(display('stock', 'rate', 1.23)).toBe('+1.23')
    expect(display('stock', 'rate', -0.45)).toBe('-0.45')
  })

  it('등급과 그 밖 숫자', () => {
    expect([1, 2, 3, 4].map((g) => display('air', 'pm10_grade', g))).toEqual(['좋음', '보통', '나쁨', '매우나쁨'])
    expect(display('air', 'pm10', 45)).toBe('45')
    expect(display('air', 'pm10', 12.34)).toBe('12.3')
    expect(display('weather', 'sky', '맑음')).toBe('맑음')
  })
})
