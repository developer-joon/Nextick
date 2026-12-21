import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import type pg from 'pg'
import { loadConfig } from '../src/config.js'
import { display } from '../src/data/format.js'
import { syncOptions } from '../src/data/options.js'
import { dataEnvFromConfig, enabledSources, SOURCES } from '../src/data/registry.js'
import type { DataEnv } from '../src/data/types.js'
import { resetDb, startFakeHttp, testPool, type FakeHttpRequest, type FakeHttpResponse } from './helpers.js'

const KEY = 'secret-opinet-key-789'
const NOW = new Date('2026-12-21T03:00:00Z')
const fixture = (f: string) => readFileSync(new URL(`./fixtures/data/${f}`, import.meta.url), 'utf8')

function env(url: string): DataEnv {
  return {
    bases: { koreaexim: url, dataGoKr: url, seoulSubway: url, seoulBus: url, opinet: url },
    keys: { opinet: KEY },
    enabled: ['fuel'],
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

const raw = (f: string): FakeHttpResponse => ({ status: 200, body: JSON.parse(fixture(f)) })

describe('fuel', () => {
  const fuel = SOURCES.fuel

  it('fuel price: 시군 평균 가격과 전날 대비', async () => {
    await withServer(() => raw('fuel-sigun.json'), async (url, requests) => {
      expect(await fuel.fetch(env(url), { region: '0101', fuel: 'B027' }, NOW, {})).toEqual({ price: 2071.29, diff: 2.86 })
      expect(display('fuel', 'price', 2071.29)).toBe('2,071')
      expect(display('fuel', 'diff', 2.86)).toBe('+3')
      const q = requests[0]!.url
      expect(q.pathname).toBe('/api/avgSigunPrice.do')
      expect(q.searchParams.get('code')).toBe(KEY)
      expect(q.searchParams.get('out')).toBe('json')
      expect(q.searchParams.get('sido')).toBe('01')
      expect(q.searchParams.get('sigun')).toBe('0101')
    })
  })

  it('fuel missing product: 없는 연료는 null', async () => {
    await withServer(() => raw('fuel-sigun.json'), async (url) => {
      expect(await fuel.fetch(env(url), { region: '0101', fuel: 'K015' }, NOW, {})).toBeNull()
    })
  })

  it('입력이 없으면 null, 오류 메시지에 키가 없다', async () => {
    await withServer(() => ({ status: 500, body: 'x' }), async (url, requests) => {
      expect(await fuel.fetch(env(url), { fuel: 'B027' }, NOW, {})).toBeNull()
      expect(requests).toHaveLength(0)
      const err = await fuel.fetch(env(url), { region: '0101', fuel: 'B027' }, NOW, {}).catch((e) => e)
      expect(String(err.message)).not.toContain(KEY)
    })
  })

  it('연료 선택지는 휘발유·경유', () => {
    expect(fuel.staticOptions?.('fuel', null)).toEqual([{ code: 'B027', name: '휘발유' }, { code: 'D047', name: '경유' }])
    expect(fuel.ttlMs).toBe(6 * 3600_000)
    expect(fuel.maxAgeMs).toBe(24 * 3600_000)
    expect(fuel.prefetch).toBe(true)
  })
})

describe('fuel region sync', () => {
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

  const handler = (failArea?: string) => (r: FakeHttpRequest): FakeHttpResponse => {
    const area = r.url.searchParams.get('area')
    if (area === failArea) return { status: 500, body: 'x' }
    if (!area) return raw('fuel-area-sido.json')
    if (area === '01') return raw('fuel-area-01.json')
    return { status: 200, body: { RESULT: { OIL: [{ AREA_CD: '0201', AREA_NM: '수원시' }] } } }
  }
  const rows = async () =>
    (await pool.query<{ code: string; name: string }>(`select code, name from data_options where source = 'fuel' and input = 'region' order by code`)).rows

  it('fuel region sync: 시·도마다 시군 목록을 받는다', async () => {
    await withServer(handler(), async (url, requests) => {
      expect(await syncOptions(pool, env(url), NOW)).toEqual({ fuel: 3 })
      expect(await rows()).toContainEqual({ code: '0101', name: '서울 종로구' })
      expect(await rows()).toContainEqual({ code: '0201', name: '경기 수원시' })
      expect(requests.map((r) => r.url.searchParams.get('area'))).toEqual([null, '01', '02'])
      expect(requests.every((r) => r.url.pathname === '/api/areaCode.do' && r.url.searchParams.get('code') === KEY)).toBe(true)
    })
  })

  it('시·도 하나가 실패하면 기존 목록을 그대로 둔다', async () => {
    await pool.query(`insert into data_options (source, input, code, name) values ('fuel', 'region', '9999', '옛 지역')`)
    await withServer(handler('02'), async (url) => {
      expect(await syncOptions(pool, env(url), NOW)).toEqual({ fuel: 'failed' })
      expect(await rows()).toEqual([{ code: '9999', name: '옛 지역' }])
    })
  })
})

describe('fuel off by default', () => {
  const base = { DATABASE_URL: 'x', JWT_SECRET: 'x', APNS_KEY_P8: 'x', APNS_KEY_ID: 'x', APNS_TEAM_ID: 'x' }

  it('기본값에서는 fuel이 꺼져 있다', () => {
    const e = dataEnvFromConfig(loadConfig({ ...base, OPINET_KEY: 'k' }))
    expect(e.enabled).not.toContain('fuel')
    expect(e.keys.opinet).toBe('k')
    expect(e.bases.opinet).toBe('https://www.opinet.co.kr')
  })

  it('OPINET_KEY가 없으면 DATA_SOURCES에 있어도 빠진다', () => {
    const off = dataEnvFromConfig(loadConfig({ ...base, DATA_SOURCES: 'fuel' }))
    expect(enabledSources(off).map((s) => s.id)).toEqual([])
    const on = dataEnvFromConfig(loadConfig({ ...base, DATA_SOURCES: 'fuel', OPINET_KEY: 'k', OPINET_BASE_URL: 'http://x' }))
    expect(enabledSources(on).map((s) => s.id)).toEqual(['fuel'])
    expect(on.bases.opinet).toBe('http://x')
  })
})
