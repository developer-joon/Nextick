import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import type pg from 'pg'
import { buildApp } from '../src/app.js'
import type { DataEnv } from '../src/data/types.js'
import { SOURCES } from '../src/data/registry.js'
import { DataFetchError } from '../src/data/http.js'
import { createTestUser, resetDb, startFakeHttp, testConfig, testPool, type FakeHttpResponse, type FakeHttpRequest } from './helpers.js'

const DATA_KEY = 'secret-data-key-789'
const SUBWAY_KEY = 'secret-subway-key-012'
// 서울 2026-12-18(금) 12:00
const NOW = new Date('2026-12-18T03:00:00Z')

const fixture = (name: string): any => JSON.parse(readFileSync(new URL(`./fixtures/data/${name}.json`, import.meta.url), 'utf8'))

function env(url: string): DataEnv {
  return {
    bases: { koreaexim: url, dataGoKr: url, seoulSubway: url, seoulBus: url, opinet: url },
    keys: { dataGoKr: DATA_KEY, seoulSubway: SUBWAY_KEY },
    enabled: ['weather', 'air', 'subway'],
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

describe('weather', () => {
  const weather = SOURCES.weather
  const extras = { region: { nx: 60, ny: 127 } }
  const inputs = { region: '1111000000' }
  // 실황은 ncst, 예보는 base_time별 저장한 응답
  const byOp = (vilage: Record<string, unknown> = { '0200': fixture('weather-vilage-0200'), '1100': fixture('weather-vilage-1100') }, ncst: unknown = fixture('weather-ncst')) =>
    (r: FakeHttpRequest): FakeHttpResponse => {
      if (r.url.pathname.endsWith('/getUltraSrtNcst')) return { status: 200, body: ncst }
      return { status: 200, body: vilage[r.url.searchParams.get('base_time') ?? ''] ?? vilage['*'] }
    }

  it('실황·예보에서 값을 모두 만든다', async () => {
    await withServer(byOp(), async (url, requests) => {
      expect(await weather.fetch(env(url), inputs, NOW, extras)).toEqual({
        temp: 3.2, today_max: 9, today_min: -2, tomorrow_max: 7, tomorrow_min: -4, today_pop: 60, tomorrow_pop: 30, sky: '구름많음',
      })
      const ncst = requests.find((r) => r.url.pathname === '/1360000/VilageFcstInfoService_2.0/getUltraSrtNcst')!.url.searchParams
      expect(Object.fromEntries(ncst)).toEqual({
        serviceKey: DATA_KEY, dataType: 'JSON', numOfRows: '1000', pageNo: '1', base_date: '20261218', base_time: '1100', nx: '60', ny: '127',
      })
      const vilage = requests.filter((r) => r.url.pathname === '/1360000/VilageFcstInfoService_2.0/getVilageFcst')
      expect(vilage.map((r) => `${r.url.searchParams.get('base_date')} ${r.url.searchParams.get('base_time')}`).sort()).toEqual([
        '20261218 0200', '20261218 1100',
      ])
    })
  })

  it('01:30에는 실황 00시, 예보는 어제 23:00 발표 하나를 쓴다', async () => {
    const at0130 = new Date('2026-12-17T16:30:00Z')
    await withServer(byOp({ '*': fixture('weather-vilage-0200') }), async (url, requests) => {
      const v = await weather.fetch(env(url), inputs, at0130, extras)
      expect(v).toMatchObject({ today_max: 9, today_min: -2 })
      const ncst = requests.find((r) => r.url.pathname.endsWith('/getUltraSrtNcst'))!.url.searchParams
      expect([ncst.get('base_date'), ncst.get('base_time')]).toEqual(['20261218', '0000'])
      const vilage = requests.filter((r) => r.url.pathname.endsWith('/getVilageFcst'))
      expect(vilage.map((r) => `${r.url.searchParams.get('base_date')} ${r.url.searchParams.get('base_time')}`)).toEqual(['20261217 2300'])
    })
  })

  it('다음 시각 PTY 1이면 비', async () => {
    const v11 = fixture('weather-vilage-1100')
    for (const it of v11.response.body.items.item) if (it.category === 'PTY' && it.fcstTime === '1200') it.fcstValue = '1'
    await withServer(byOp({ '0200': fixture('weather-vilage-0200'), '1100': v11 }), async (url) => {
      expect((await weather.fetch(env(url), inputs, NOW, extras))?.sky).toBe('비')
    })
  })

  it("resultCode '03'(데이터 없음)이면 null", async () => {
    const none = { response: { header: { resultCode: '03', resultMsg: 'NO_DATA' } } }
    await withServer(byOp({ '*': none }, none), async (url) => {
      expect(await weather.fetch(env(url), inputs, NOW, extras)).toBeNull()
    })
  })

  it('그 밖 resultCode는 오류이고 메시지에 키가 없다', async () => {
    const bad = { response: { header: { resultCode: '30', resultMsg: 'SERVICE_KEY_IS_NOT_REGISTERED_ERROR' } } }
    await withServer(byOp({ '*': bad }, bad), async (url) => {
      const err = await weather.fetch(env(url), inputs, NOW, extras).catch((e) => e)
      expect(err).toBeInstanceOf(DataFetchError)
      expect(String(err.message)).not.toContain(DATA_KEY)
    })
  })

  it('일부 요청이 실패하면 성공한 요청의 값만 쓴다', async () => {
    const handler = (fail: (r: FakeHttpRequest) => boolean) => (r: FakeHttpRequest): FakeHttpResponse =>
      fail(r) ? { status: 500 } : byOp()(r)
    await withServer(handler((r) => r.url.pathname.endsWith('/getUltraSrtNcst')), async (url) => {
      expect(await weather.fetch(env(url), inputs, NOW, extras)).toEqual({
        today_max: 9, today_min: -2, tomorrow_max: 7, tomorrow_min: -4, today_pop: 60, tomorrow_pop: 30, sky: '구름많음',
      })
    })
    await withServer(handler((r) => r.url.pathname.endsWith('/getVilageFcst') && r.url.searchParams.get('base_time') === '1100'), async (url) => {
      expect(await weather.fetch(env(url), inputs, NOW, extras)).toEqual({ temp: 3.2, today_max: 9, today_min: -2 })
    })
  })

  it('요청이 모두 실패하면 오류', async () => {
    await withServer(() => ({ status: 500 }), async (url) => {
      expect(await weather.fetch(env(url), inputs, NOW, extras).catch((e) => e)).toBeInstanceOf(DataFetchError)
    })
  })

  it('격자(nx, ny)가 없으면 부르지 않고 null', async () => {
    await withServer(byOp(), async (url, requests) => {
      expect(await weather.fetch(env(url), inputs, NOW, {})).toBeNull()
      expect(await weather.fetch(env(url), inputs, NOW, { region: { nx: 'x', ny: 127 } })).toBeNull()
      expect(requests).toHaveLength(0)
    })
  })
})

describe('air', () => {
  const air = SOURCES.air
  const inputs = { station: '강남구' }

  it('숫자 4개', async () => {
    await withServer(() => ({ status: 200, body: fixture('air') }), async (url, requests) => {
      expect(await air.fetch(env(url), inputs, NOW, {})).toEqual({ pm10: 45, pm25: 20, pm10_grade: 2, pm25_grade: 1 })
      const q = requests[0]!.url
      expect(q.pathname).toBe('/B552584/ArpltnInforInqireSvc/getMsrstnAcctoRltmMesureDnsty')
      expect(Object.fromEntries(q.searchParams)).toEqual({
        serviceKey: DATA_KEY, returnType: 'json', numOfRows: '1', pageNo: '1', stationName: '강남구', dataTerm: 'DAILY', ver: '1.3',
      })
    })
  })

  it('"-"·null은 빼고, 1시간 등급이 없으면 24시간 등급을 쓴다', async () => {
    const body = fixture('air')
    Object.assign(body.response.body.items[0], { pm10Value: '-', pm10Grade1h: null, pm10Grade: '2' })
    await withServer(() => ({ status: 200, body }), async (url) => {
      expect(await air.fetch(env(url), inputs, NOW, {})).toEqual({ pm25: 20, pm10_grade: 2, pm25_grade: 1 })
    })
  })

  it('등급이 1~4 정수가 아니면 뺀다', async () => {
    const body = fixture('air')
    Object.assign(body.response.body.items[0], { pm10Grade1h: '5', pm10Grade: '0', pm25Grade1h: '2.5', pm25Grade: '3' })
    await withServer(() => ({ status: 200, body }), async (url) => {
      expect(await air.fetch(env(url), inputs, NOW, {})).toEqual({ pm10: 45, pm25: 20, pm25_grade: 3 })
    })
  })

  it('빈 items면 null', async () => {
    const body = fixture('air')
    body.response.body.items = []
    await withServer(() => ({ status: 200, body }), async (url) => {
      expect(await air.fetch(env(url), inputs, NOW, {})).toBeNull()
    })
  })

  it('등급은 좋음~매우나쁨으로 보인다', async () => {
    const { display } = await import('../src/data/format.js')
    expect([1, 2, 3, 4].map((g) => display('air', 'pm10_grade', g))).toEqual(['좋음', '보통', '나쁨', '매우나쁨'])
  })
})

describe('subway', () => {
  const subway = SOURCES.subway
  const inputs = { station: '강남', line: '1002', direction: '내선' }

  it('맞는 행을 도착 순으로, 받은 뒤 지난 시간을 뺀 분', async () => {
    await withServer(() => ({ status: 200, body: fixture('subway') }), async (url, requests) => {
      expect(await subway.fetch(env(url), inputs, NOW, {})).toEqual({ next: 3, second: 9 })
      expect(requests[0]!.url.pathname).toBe(`/api/subway/${SUBWAY_KEY}/json/realtimeStationArrival/0/50/${encodeURIComponent('강남')}`)
    })
  })

  it("barvlDt가 0이면 arvlMsg2를 읽는다('도착'은 0)", async () => {
    const body = fixture('subway')
    body.realtimeArrivalList = [
      { subwayId: '1002', updnLine: '내선', barvlDt: '0', recptnDt: '2026-12-18 11:59:30', arvlMsg2: '전역 도착' },
      { subwayId: '1002', updnLine: '내선', barvlDt: '0', recptnDt: '2026-12-18 11:59:30', arvlMsg2: '5분 20초 후 (역삼)' },
      { subwayId: '1002', updnLine: '내선', barvlDt: '0', recptnDt: '2026-12-18 11:59:30', arvlMsg2: '[3]번째 전역 (선릉)' },
    ]
    await withServer(() => ({ status: 200, body }), async (url) => {
      expect(await subway.fetch(env(url), inputs, NOW, {})).toEqual({ next: 0, second: 5 })
    })
  })

  it('맞는 행이 없으면 null', async () => {
    await withServer(() => ({ status: 200, body: fixture('subway') }), async (url) => {
      expect(await subway.fetch(env(url), { ...inputs, line: '1009' }, NOW, {})).toBeNull()
    })
  })

  it('INFO-200이면 null', async () => {
    const body = { errorMessage: { status: 500, code: 'INFO-200', message: '해당하는 데이터가 없습니다.', total: 0 } }
    await withServer(() => ({ status: 200, body }), async (url) => {
      expect(await subway.fetch(env(url), inputs, NOW, {})).toBeNull()
    })
  })

  it('ERROR-337(호출 초과)이면 오류이고 메시지에 키·URL이 없다', async () => {
    const body = { errorMessage: { status: 500, code: 'ERROR-337', message: '일일 트래픽 초과', total: 0 } }
    await withServer(() => ({ status: 200, body }), async (url) => {
      const err = await subway.fetch(env(url), inputs, NOW, {}).catch((e) => e)
      expect(err).toBeInstanceOf(DataFetchError)
      expect(String(err.message)).not.toContain(SUBWAY_KEY)
      expect(String(err.message)).not.toContain(url)
    })
  })

  it('2xx가 아니면 오류이고 메시지에 키가 없다', async () => {
    await withServer(() => ({ status: 500 }), async (url) => {
      const err = await subway.fetch(env(url), inputs, NOW, {}).catch((e) => e)
      expect(err).toBeInstanceOf(DataFetchError)
      expect(String(err.message)).not.toContain(SUBWAY_KEY)
    })
  })
})

describe('sources', () => {
  it('ttl·maxAge·미리 받기·출처', () => {
    const m = 60_000
    expect([SOURCES.weather, SOURCES.air, SOURCES.subway].map((s) => [s.name, s.ttlMs, s.maxAgeMs, s.prefetch, s.attribution])).toEqual([
      ['날씨', 60 * m, 360 * m, true, '기상청 · 단기예보'],
      ['미세먼지', 30 * m, 180 * m, true, '한국환경공단 에어코리아 · 실시간 측정 자료(미확인 자료일 수 있어요)'],
      ['지하철 도착', m, 2 * m, false, '서울특별시 · 지하철 실시간 도착정보'],
    ])
  })
})

describe('options API', () => {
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

  const getter = async () => {
    const app = buildApp({ config: testConfig(), pool })
    const { auth } = await createTestUser(pool)
    return async (qs: string) => {
      const r = await app.inject({ method: 'GET', url: `/v1/data/options?${qs}`, headers: auth })
      expect(r.statusCode).toBe(200)
      return r.json().options as { code: string; name: string }[]
    }
  }

  it('지하철 노선은 역 extra에서, 방향은 노선에 따라', async () => {
    await pool.query(
      `insert into data_options (source, input, code, name, extra) values ('subway', 'station', '강남', '강남', $1)`,
      [JSON.stringify({ lines: [{ id: '1002', name: '2호선' }, { id: '1077', name: '신분당선' }] })],
    )
    const get = await getter()
    expect(await get(`source=subway&input=line&parent=${encodeURIComponent('강남')}`)).toEqual([
      { code: '1002', name: '2호선' }, { code: '1077', name: '신분당선' },
    ])
    expect(await get('source=subway&input=direction&parent=1002')).toEqual([{ code: '내선', name: '내선' }, { code: '외선', name: '외선' }])
    expect(await get('source=subway&input=direction&parent=1077')).toEqual([{ code: '상행', name: '상행' }, { code: '하행', name: '하행' }])
  })

  it('fromParent에서 id·name이 문자열인 객체가 아닌 원소는 뺀다', async () => {
    await pool.query(
      `insert into data_options (source, input, code, name, extra) values ('subway', 'station', '강남', '강남', $1)`,
      [JSON.stringify({ lines: [null, 'x', { id: 1002, name: '2호선' }, { id: '1077' }, { id: '1077', name: '신분당선' }] })],
    )
    const get = await getter()
    expect(await get(`source=subway&input=line&parent=${encodeURIComponent('강남')}`)).toEqual([{ code: '1077', name: '신분당선' }])
  })

  it('static 선택지는 코드로도 찾는다', async () => {
    const get = await getter()
    expect((await get('source=fx&input=currency&q=usd')).map((o) => o.code)).toEqual(['USD'])
  })

  it('table 선택지는 코드로도 찾는다', async () => {
    await pool.query(
      `insert into data_options (source, input, code, name) values ('air', 'station', 'A1', '강남구'), ('air', 'station', 'B2', '서초구')`,
    )
    const get = await getter()
    expect(await get('source=air&input=station&q=b2')).toEqual([{ code: 'B2', name: '서초구' }])
    expect(await get(`source=air&input=station&q=${encodeURIComponent('강남')}`)).toEqual([{ code: 'A1', name: '강남구' }])
  })
})
