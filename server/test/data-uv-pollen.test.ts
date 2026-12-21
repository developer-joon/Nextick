import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import type { DataEnv } from '../src/data/types.js'
import { SOURCES } from '../src/data/registry.js'
import { display } from '../src/data/format.js'
import { startFakeHttp, type FakeHttpResponse, type FakeHttpRequest } from './helpers.js'

const DATA_KEY = 'secret-data-key-789'
// 서울 2026-12-21(월) 12:00 / 05:00
const NOON = new Date('2026-12-21T03:00:00Z')
const EARLY = new Date('2026-12-20T20:00:00Z')

const fixture = (name: string): any => JSON.parse(readFileSync(new URL(`./fixtures/data/${name}.json`, import.meta.url), 'utf8'))

function env(url: string): DataEnv {
  return {
    bases: { koreaexim: url, dataGoKr: url, seoulSubway: url, seoulBus: url, opinet: url },
    keys: { dataGoKr: DATA_KEY },
    enabled: ['uv', 'pollen'],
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

const uvBody = (fields: Record<string, string>) => {
  const f = fixture('uv')
  f.response.body.items.item[0] = { code: 'A07_2', areaNo: '1111000000', date: '2026122106', ...fields }
  return f
}

describe('uv', () => {
  const uv = SOURCES.uv
  const inputs = { region: '1111000000' }

  it('today max: 요청은 오늘 06시 발표, 값은 h0~h15 중 최댓값', async () => {
    await withServer(() => ({ status: 200, body: fixture('uv') }), async (url, requests) => {
      expect(await uv.fetch(env(url), inputs, NOON, {})).toEqual({ uv_max: 1, uv_level: '낮음' })
      expect(requests[0]!.url.pathname).toBe('/1360000/LivingWthrIdxServiceV5/getUVIdxV5')
      expect(Object.fromEntries(requests[0]!.url.searchParams)).toEqual({
        serviceKey: DATA_KEY, areaNo: '1111000000', time: '2026122106', dataType: 'JSON', pageNo: '1', numOfRows: '10',
      })
    })
  })

  it('7시 전이면 어제 18시 발표를 쓰고 21일 값은 h6~h27', async () => {
    // h3(21일 00시 이전)=9는 제외, h6~h27 중 최댓값 4
    const body = uvBody({ h0: '9', h3: '9', h6: '1', h9: '4', h27: '3', h30: '9' })
    await withServer(() => ({ status: 200, body }), async (url, requests) => {
      expect(await uv.fetch(env(url), inputs, EARLY, {})).toEqual({ uv_max: 4, uv_level: '보통' })
      expect(requests[0]!.url.searchParams.get('time')).toBe('2026122018')
    })
  })

  it('level bounds', async () => {
    const cases: [string, string][] = [['2', '낮음'], ['3', '보통'], ['5', '보통'], ['6', '높음'], ['7', '높음'], ['8', '매우높음'], ['10', '매우높음'], ['11', '위험']]
    for (const [v, level] of cases) {
      await withServer(() => ({ status: 200, body: uvBody({ h0: v }) }), async (url) => {
        expect(await uv.fetch(env(url), inputs, NOON, {})).toEqual({ uv_max: Number(v), uv_level: level })
      })
    }
  })

  it('오늘 값이 없으면 null', async () => {
    await withServer(() => ({ status: 200, body: uvBody({ h0: '', h3: '' }) }), async (url) => {
      expect(await uv.fetch(env(url), inputs, NOON, {})).toBeNull()
    })
  })
})

describe('pollen', () => {
  const pollen = SOURCES.pollen
  const inputs = { region: '1111000000', kind: 'oak' }
  const ok = () => ({ status: 200, body: fixture('pollen-oak') })

  it('grades: 0~3을 1~4로, 참나무 경로', async () => {
    await withServer(ok, async (url, requests) => {
      expect(await pollen.fetch(env(url), inputs, NOON, {})).toEqual({ today: 3, tomorrow: 4 })
      expect(requests[0]!.url.pathname).toBe('/1360000/HealthWthrIdxServiceV3/getOakPollenRiskIdxV3')
      expect(Object.fromEntries(requests[0]!.url.searchParams)).toEqual({
        serviceKey: DATA_KEY, areaNo: '1111000000', time: '2026122106', dataType: 'JSON', pageNo: '1', numOfRows: '10',
      })
    })
  })

  it('before 7am shifts days', async () => {
    await withServer(ok, async (url, requests) => {
      expect(await pollen.fetch(env(url), inputs, EARLY, {})).toEqual({ today: 4, tomorrow: 2 })
      expect(requests[0]!.url.searchParams.get('time')).toBe('2026122018')
    })
  })

  it('off season(99)와 03은 null', async () => {
    await withServer(() => ({ status: 200, body: fixture('pollen-offseason') }), async (url) => {
      expect(await pollen.fetch(env(url), inputs, NOON, {})).toBeNull()
    })
    const nodata = fixture('pollen-offseason')
    nodata.response.header.resultCode = '03'
    await withServer(() => ({ status: 200, body: nodata }), async (url) => {
      expect(await pollen.fetch(env(url), inputs, NOON, {})).toBeNull()
    })
  })

  it('weeds op name', async () => {
    await withServer(ok, async (url, requests) => {
      await pollen.fetch(env(url), { ...inputs, kind: 'weeds' }, NOON, {})
      expect(requests[0]!.url.pathname).toBe('/1360000/HealthWthrIdxServiceV3/getWeedsPollenRiskndxV3')
    })
  })

  it('pine op name, 알 수 없는 종류는 null', async () => {
    await withServer(ok, async (url, requests) => {
      await pollen.fetch(env(url), { ...inputs, kind: 'pine' }, NOON, {})
      expect(requests[0]!.url.pathname).toBe('/1360000/HealthWthrIdxServiceV3/getPinePollenRiskIdxV3')
      expect(await pollen.fetch(env(url), { ...inputs, kind: 'x' }, NOON, {})).toBeNull()
      expect(requests).toHaveLength(1)
    })
  })

  it('kind 선택지', () => {
    expect(pollen.staticOptions?.('kind', null)).toEqual([
      { code: 'oak', name: '참나무' }, { code: 'pine', name: '소나무' }, { code: 'weeds', name: '잡초' },
    ])
  })
})

describe('display', () => {
  it('pollen 등급 표시', () => {
    expect(display('pollen', 'today', 3)).toBe('높음')
    expect(display('pollen', 'tomorrow', 4)).toBe('매우높음')
    expect(display('air', 'pm10_grade', 3)).toBe('나쁨')
  })
})
