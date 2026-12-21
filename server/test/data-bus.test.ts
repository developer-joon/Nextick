import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import type pg from 'pg'
import { buildApp } from '../src/app.js'
import { DataFetchError } from '../src/data/http.js'
import { evaluate } from '../src/data/evaluate.js'
import { refreshChildren } from '../src/data/options.js'
import { SOURCES } from '../src/data/registry.js'
import { seoulMinutes } from '../src/data/sources/bus.js'
import type { DataEnv } from '../src/data/types.js'
import { createTestUser, resetDb, startFakeHttp, testConfig, testPool, type FakeHttpRequest, type FakeHttpResponse } from './helpers.js'

const DATA_KEY = 'secret-bus-key-654'
// 서울 2026-12-18(금) 12:00
const NOW = new Date('2026-12-18T03:00:00Z')
const bus = SOURCES.bus

const fixture = (name: string): any => JSON.parse(readFileSync(new URL(`./fixtures/data/${name}.json`, import.meta.url), 'utf8'))

function env(url: string): DataEnv {
  return {
    bases: { koreaexim: url, dataGoKr: url, seoulSubway: url, seoulBus: url, opinet: url },
    keys: { dataGoKr: DATA_KEY },
    enabled: ['bus'],
    timeoutMs: 3000,
  }
}

// 서울 정류소 조회와 경기 도착 목록을 경로로 나눠 응답한다.
const byRegion = (r: FakeHttpRequest): FakeHttpResponse =>
  r.url.pathname.startsWith('/api/rest/stationinfo') ? { status: 200, body: fixture('bus-seoul') } : { status: 200, body: fixture('bus-gg') }

async function withServer<T>(handler: (r: FakeHttpRequest) => FakeHttpResponse, fn: (url: string, requests: FakeHttpRequest[]) => Promise<T>) {
  const s = await startFakeHttp(handler)
  try {
    return await fn(s.url, s.requests)
  } finally {
    await s.close()
  }
}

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

describe('bus', () => {
  it('seoul arrival', async () => {
    await withServer(byRegion, async (url, requests) => {
      expect(await bus.fetch(env(url), { stop: 'S01001', route: '100100073' }, NOW, {})).toEqual({ next: 4, second: 12 })
      expect(requests[0]!.url.pathname).toBe('/api/rest/stationinfo/getStationByUid')
      expect(requests[0]!.url.searchParams.get('arsId')).toBe('01001')
      expect(requests[0]!.url.searchParams.get('serviceKey')).toBe(DATA_KEY)
    })
  })

  it('seoul second missing', async () => {
    await withServer(byRegion, async (url) => {
      expect(await bus.fetch(env(url), { stop: 'S01001', route: '204000046' }, NOW, {})).toEqual({ next: 19 })
    })
  })

  it('seoul ended route', async () => {
    await withServer(byRegion, async (url) => {
      expect(await bus.fetch(env(url), { stop: 'S01001', route: '228000449' }, NOW, {})).toBeNull()
    })
  })

  it('seoul message forms', () => {
    expect(seoulMinutes('곧 도착')).toBe(0)
    expect(seoulMinutes('3분20초후[2번째 전]')).toBe(3)
    expect(seoulMinutes('4분후[1번째 전]')).toBe(4)
    expect(seoulMinutes('40초후')).toBe(0)
    expect(seoulMinutes('회차대기')).toBeNull()
    expect(seoulMinutes('출발대기')).toBeNull()
    expect(seoulMinutes('운행종료')).toBeNull()
  })

  it('gyeonggi arrival', async () => {
    await withServer(byRegion, async (url, requests) => {
      const get = (route: string) => bus.fetch(env(url), { stop: 'G200000078', route }, NOW, {})
      expect(await get('200000337')).toEqual({ next: 12, second: 33 })
      expect(requests[0]!.url.pathname).toBe('/6410000/busarrivalservice/v2/getBusArrivalListv2')
      expect(requests[0]!.url.searchParams.get('stationId')).toBe('200000078')
      expect(await get('200000120')).toEqual({ next: 8 })
      expect(await get('200000074')).toBeNull()
    })
  })

  it('other stop codes are null', async () => {
    await withServer(byRegion, async (url, requests) => {
      expect(await bus.fetch(env(url), { stop: 'X1', route: '1' }, NOW, {})).toBeNull()
      expect(requests).toHaveLength(0)
    })
  })

  it('routes listed per region', async () => {
    await withServer(byRegion, async (url) => {
      const seoul = await bus.listChildren!(env(url), 'route', 'S01001')
      expect(seoul).toHaveLength(13)
      expect(seoul[0]).toEqual({ id: '100100073', name: '470 (상암차고지 방향)' })
      const gg = await bus.listChildren!(env(url), 'route', 'G200000078')
      expect(gg).toHaveLength(15)
      expect(gg).toContainEqual({ id: '200000337', name: '9100 (국가기록원성남분원.코이카 방향)' })
    })
  })

  it('no result is empty list and null', async () => {
    const seoulNone = { msgHeader: { headerCd: '4' }, msgBody: {} }
    const ggNone = { response: { msgHeader: { resultCode: 4 } } }
    await withServer((r) => ({ status: 200, body: r.url.pathname.startsWith('/api/') ? seoulNone : ggNone }), async (url) => {
      expect(await bus.listChildren!(env(url), 'route', 'S01001')).toEqual([])
      expect(await bus.listChildren!(env(url), 'route', 'G200000078')).toEqual([])
      expect(await bus.fetch(env(url), { stop: 'S01001', route: '1' }, NOW, {})).toBeNull()
      expect(await bus.fetch(env(url), { stop: 'G200000078', route: '1' }, NOW, {})).toBeNull()
    })
  })

  it('gyeonggi route name without destination has no empty parentheses', async () => {
    const noDest = fixture('bus-gg')
    const list = noDest.response.msgBody.busArrivalList
    list[0].routeDestName = ''
    await withServer(() => ({ status: 200, body: noDest }), async (url) => {
      const routes = await bus.listChildren!(env(url), 'route', 'G200000078')
      expect(routes[0]!.name).toBe(String(list[0].routeName))
    })
  })

  it('key never in error', async () => {
    await withServer(() => ({ status: 500, body: {} }), async (url) => {
      for (const stop of ['S01001', 'G200000078']) {
        const err = await bus.fetch(env(url), { stop, route: '1' }, NOW, {}).catch((e) => e)
        expect(err).toBeInstanceOf(DataFetchError)
        expect(err.message).not.toContain(DATA_KEY)
      }
    })
  })

  it('other header code is an error without key', async () => {
    await withServer(() => ({ status: 200, body: { msgHeader: { headerCd: '7' } } }), async (url) => {
      const err = await bus.fetch(env(url), { stop: 'S01001', route: '1' }, NOW, {}).catch((e) => e)
      expect(err).toBeInstanceOf(DataFetchError)
      expect(err.message).toBe('headerCd 7')
    })
  })
})

describe('출근길 버스 문구', () => {
  it('그다음 버스를 몰라도 다음 버스가 있으면 기본 문구 대신 채운 문구를 보낸다', () => {
    const t = JSON.parse(readFileSync(new URL('../content/official/bus-commute.json', import.meta.url), 'utf8'))
    const out = evaluate(t.workflow, t.cycleTitle, t.cycleBody, { values: { next: 19 }, fetchedAt: NOW }, NOW, bus)
    expect(out).toMatchObject({ kind: 'send', title: '🚌 다음 버스 19분 뒤', body: '늦지 않게 나가세요.' })
  })
})

describe('refreshChildren', () => {
  const stopRow = () => pool.query(`insert into data_options (source, input, code, name) values ('bus', 'stop', 'S01001', '종로2가사거리') on conflict do nothing`)
  const extra = async () => (await pool.query(`select extra from data_options where source = 'bus' and input = 'stop' and code = 'S01001'`)).rows[0].extra
  const routeSpec = bus.inputs.find((i) => i.name === 'route')!

  it('24시간 안이면 부르지 않고, 지나면 다시 부르고, 실패하면 그대로 둔다', async () => {
    await stopRow()
    let fail = false
    await withServer((r) => (fail ? { status: 500 } : byRegion(r)), async (url, requests) => {
      await refreshChildren(pool, env(url), bus, routeSpec, 'S01001', NOW)
      expect(requests).toHaveLength(1)
      const first = await extra()
      expect(first.routes).toHaveLength(13)
      expect(first.routesAt).toBe(NOW.toISOString())

      await refreshChildren(pool, env(url), bus, routeSpec, 'S01001', new Date(NOW.getTime() + 23 * 3600_000))
      expect(requests).toHaveLength(1)
      await refreshChildren(pool, env(url), bus, routeSpec, 'S01001', new Date(NOW.getTime() + 25 * 3600_000))
      expect(requests).toHaveLength(2)

      fail = true
      await refreshChildren(pool, env(url), bus, routeSpec, 'S01001', new Date(NOW.getTime() + 60 * 3600_000))
      expect(requests).toHaveLength(3)
      expect((await extra()).routes).toHaveLength(13)
    })
  })

  it('a failure is not retried within 10 minutes', async () => {
    await stopRow()
    await withServer(() => ({ status: 500 }), async (url, requests) => {
      await refreshChildren(pool, env(url), bus, routeSpec, 'S01001', NOW)
      expect(requests).toHaveLength(1)
      await refreshChildren(pool, env(url), bus, routeSpec, 'S01001', new Date(NOW.getTime() + 5 * 60_000))
      expect(requests).toHaveLength(1)
      await refreshChildren(pool, env(url), bus, routeSpec, 'S01001', new Date(NOW.getTime() + 11 * 60_000))
      expect(requests).toHaveLength(2)
    })
  })

  it('an empty list is not retried within 10 minutes', async () => {
    await stopRow()
    const none = { msgHeader: { headerCd: '4' }, msgBody: {} }
    await withServer(() => ({ status: 200, body: none }), async (url, requests) => {
      await refreshChildren(pool, env(url), bus, routeSpec, 'S01001', NOW)
      expect(requests).toHaveLength(1)
      await refreshChildren(pool, env(url), bus, routeSpec, 'S01001', new Date(NOW.getTime() + 5 * 60_000))
      expect(requests).toHaveLength(1)
      await refreshChildren(pool, env(url), bus, routeSpec, 'S01001', new Date(NOW.getTime() + 11 * 60_000))
      expect(requests).toHaveLength(2)
    })
  })

  it('정류장 행이 없으면 아무것도 하지 않는다', async () => {
    await withServer(byRegion, async (url, requests) => {
      await refreshChildren(pool, env(url), bus, routeSpec, 'S99999', NOW)
      expect(requests).toHaveLength(0)
    })
  })
})

describe('options route', () => {
  async function setup(handler: (r: FakeHttpRequest) => FakeHttpResponse, fn: (a: ReturnType<typeof buildApp>, auth: Record<string, string>, requests: FakeHttpRequest[]) => Promise<void>) {
    await withServer(handler, async (url, requests) => {
      const base = testConfig()
      const config = testConfig({ data: { ...base.data, sources: ['bus'], bases: { ...base.data.bases, dataGoKr: url, seoulBus: url, opinet: url } } })
      const a = buildApp({ config, pool })
      const { auth } = await createTestUser(pool)
      await fn(a, auth, requests)
    })
  }
  const get = (a: ReturnType<typeof buildApp>, auth: Record<string, string>) =>
    a.inject({ method: 'GET', url: '/v1/data/options?source=bus&input=route&parent=S01001', headers: auth })
  const extra = async () => (await pool.query(`select extra from data_options where source = 'bus' and input = 'stop' and code = 'S01001'`)).rows[0].extra
  const ago = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString()

  beforeEach(async () => {
    await pool.query(`insert into data_options (source, input, code, name) values ('bus', 'stop', 'S01001', '종로2가사거리')`)
  })

  it('options route refresh', async () => {
    await setup(byRegion, async (a, auth, requests) => {
      const r = await get(a, auth)
      expect(r.statusCode).toBe(200)
      expect(r.json().options).toHaveLength(13)
      expect(r.json().options[0]).toEqual({ code: '100100073', name: '470 (상암차고지 방향)' })
      const saved = await extra()
      expect(saved.routes).toHaveLength(13)
      expect(typeof saved.routesAt).toBe('string')
      expect(requests).toHaveLength(1)

      await pool.query(`update data_options set extra = extra || $1 where source = 'bus' and input = 'stop' and code = 'S01001'`, [JSON.stringify({ routesAt: ago(23) })])
      await get(a, auth)
      expect(requests).toHaveLength(1)

      await pool.query(`update data_options set extra = extra || $1 where source = 'bus' and input = 'stop' and code = 'S01001'`, [JSON.stringify({ routesAt: ago(25) })])
      await get(a, auth)
      expect(requests).toHaveLength(2)
    })
  })

  it('실패하면 저장된 목록을 그대로 돌려준다', async () => {
    await setup(byRegion, async (a, auth) => {
      await get(a, auth)
    })
    await setup(() => ({ status: 500 }), async (a, auth, requests) => {
      await pool.query(`update data_options set extra = extra || $1 where source = 'bus' and input = 'stop' and code = 'S01001'`, [JSON.stringify({ routesAt: ago(30) })])
      const r = await get(a, auth)
      expect(requests).toHaveLength(1)
      expect(r.json().options).toHaveLength(13)
    })
  })
})

describe('start', () => {
  it('start validates picked route', async () => {
    await pool.query(`insert into data_options (source, input, code, name) values ('bus', 'stop', 'S01001', '종로2가사거리')`)
    await withServer(byRegion, async (url) => {
      const base = testConfig()
      const config = testConfig({ data: { ...base.data, sources: ['bus'], bases: { ...base.data.bases, dataGoKr: url, seoulBus: url, opinet: url } } })
      const a = buildApp({ config, pool })
      const { auth } = await createTestUser(pool)
      await a.inject({ method: 'GET', url: '/v1/data/options?source=bus&input=route&parent=S01001', headers: auth })

      const workflow = {
        source: 'bus',
        inputs: { stop: { mode: 'pick', value: null }, route: { mode: 'pick', value: null } },
        values: [{ key: 'next', label: '다음 버스' }], condition: null, fallback: { title: '버스', body: '' }, detail: '',
      }
      const created = await a.inject({ method: 'POST', url: '/v1/templates', headers: auth, payload: {
        kind: 'cycle', name: '버스', categoryId: 'travel', published: true,
        cycle: { unit: 'day', interval: 1, count: 5, title: '{{다음 버스}}분 뒤 도착', body: '', workflow },
      } })
      expect(created.statusCode).toBe(201)
      const go = (route: string) => a.inject({ method: 'POST', url: `/v1/templates/${created.json().templateId}/start`, headers: auth, payload: {
        startDate: '2099-03-09', notifyTime: '09:00', timeZone: 'Asia/Seoul', dataInputs: { cycle: { stop: 'S01001', route } },
      } })
      const ok = await go('100100073')
      expect(ok.statusCode).toBe(201)
      const bad = await go('999')
      expect(bad.statusCode).toBe(400)
      expect(bad.json()).toEqual({ error: 'invalid_input' })
    })
  })
})
