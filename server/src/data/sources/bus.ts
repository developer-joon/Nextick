import { DataFetchError, getJson } from '../http.js'
import type { Fetched, Source } from '../types.js'

type Item = Record<string, unknown>
type Child = { id: string; name: string }

// 서울 도착 안내 문구의 분. 읽을 수 없으면 null(운행종료·출발대기·회차대기 등).
export function seoulMinutes(msg: string): number | null {
  if (msg.includes('곧 도착')) return 0
  if (/^\d+초\s*후/.test(msg)) return 0
  const m = msg.match(/(\d+)분[^후]*후/)
  return m ? Number(m[1]) : null
}

const list = (v: unknown): Item[] => (Array.isArray(v) ? v : v && typeof v === 'object' ? [v as Item] : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')

// 정류장 코드: S+서울 ARS, G+경기 stationId. 그 밖은 null.
function region(stop: string): { kind: 'S' | 'G'; id: string } | null {
  const kind = stop[0]
  return (kind === 'S' || kind === 'G') && stop.length > 1 ? { kind, id: stop.slice(1) } : null
}

// 서울: 성공 headerCd '0', 결과 없음 '4'(null)
async function seoulItems(env: Parameters<Source['fetch']>[0], ars: string): Promise<Item[] | null> {
  const url = new URL('/api/rest/stationinfo/getStationByUid', env.bases.seoulBus)
  url.searchParams.set('serviceKey', env.keys.dataGoKr ?? '')
  url.searchParams.set('arsId', ars)
  url.searchParams.set('resultType', 'json')
  const res = (await getJson(url.toString(), env)) as { msgHeader?: { headerCd?: unknown }; msgBody?: { itemList?: unknown } }
  const code = str(res?.msgHeader?.headerCd)
  if (code === '4') return null
  if (code !== '0') throw new DataFetchError(`headerCd ${code}`)
  return list(res.msgBody?.itemList)
}

// 경기: 성공 resultCode 0, 결과 없음 4(null)
async function gyeonggiItems(env: Parameters<Source['fetch']>[0], stationId: string): Promise<Item[] | null> {
  const url = new URL('/6410000/busarrivalservice/v2/getBusArrivalListv2', env.bases.dataGoKr)
  url.searchParams.set('serviceKey', env.keys.dataGoKr ?? '')
  url.searchParams.set('stationId', stationId)
  url.searchParams.set('format', 'json')
  const res = (await getJson(url.toString(), env)) as { response?: { msgHeader?: { resultCode?: unknown }; msgBody?: { busArrivalList?: unknown } } }
  const code = Number(res?.response?.msgHeader?.resultCode)
  if (code === 4) return null
  if (code !== 0) throw new DataFetchError(`resultCode ${str(res?.response?.msgHeader?.resultCode)}`)
  return list(res.response?.msgBody?.busArrivalList)
}

// 경기: 초(predictTimeSec)를 분으로 내림, 비었으면 분(predictTime)을 그대로
function gyeonggiMinutes(row: Item, n: 1 | 2): number | null {
  const sec = str(row[`predictTimeSec${n}`])
  if (sec !== '' && Number.isFinite(Number(sec))) return Math.floor(Number(sec) / 60)
  const min = str(row[`predictTime${n}`])
  return min !== '' && Number.isFinite(Number(min)) ? Number(min) : null
}

export const bus: Source = {
  id: 'bus',
  name: '버스 도착',
  attribution: '서울특별시·경기도 · 버스 도착 정보',
  ttlMs: 60_000,
  maxAgeMs: 2 * 60_000,
  prefetch: false,
  inputs: [
    { name: 'stop', label: '정류장', options: 'table' },
    { name: 'route', label: '노선', parent: 'stop', options: { fromParent: 'routes', refresh: true } },
  ],
  values: [
    { key: 'next', label: '다음 버스', numeric: true, unit: '분', sample: '4' },
    { key: 'second', label: '그다음 버스', numeric: true, unit: '분', sample: '12' },
  ],
  async listChildren(env, _input, parentCode) {
    const r = region(parentCode)
    if (!r) return []
    if (r.kind === 'S') {
      const rows = (await seoulItems(env, r.id)) ?? []
      return rows.map((o): Child => {
        const dir = str(o.adirection)
        return { id: str(o.busRouteId), name: dir ? `${str(o.rtNm)} (${dir} 방향)` : str(o.rtNm) }
      })
    }
    const rows = (await gyeonggiItems(env, r.id)) ?? []
    return rows.map((o): Child => ({ id: str(o.routeId), name: str(o.routeDestName) ? `${str(o.routeName)} (${str(o.routeDestName)} 방향)` : str(o.routeName) }))
  },
  async fetch(env, inputs) {
    const r = region(inputs.stop ?? '')
    if (!r) return null
    let times: (number | null)[]
    if (r.kind === 'S') {
      const row = (await seoulItems(env, r.id))?.find((o) => str(o.busRouteId) === inputs.route)
      times = row ? [seoulMinutes(str(row.arrmsg1)), seoulMinutes(str(row.arrmsg2))] : []
    } else {
      const row = (await gyeonggiItems(env, r.id))?.find((o) => str(o.routeId) === inputs.route)
      times = row ? [gyeonggiMinutes(row, 1), gyeonggiMinutes(row, 2)] : []
    }
    const [next, second] = times
    if (next === null || next === undefined) return null
    const out: Fetched = { next }
    if (second !== null && second !== undefined) out.second = second
    return out
  },
}
