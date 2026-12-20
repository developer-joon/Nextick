import { DataFetchError, getJson } from '../http.js'
import type { DataEnv, Fetched, Source } from '../types.js'

type Item = Record<string, unknown>

// "-", 빈 문자열, null, 숫자 아닌 값은 없는 값이다.
const num = (v: unknown): number | null => {
  if (typeof v !== 'string' && typeof v !== 'number') return null
  if (typeof v === 'string' && v.trim() === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}
// 등급은 1~4 정수만 쓴다.
const grade = (v: unknown): number | null => {
  const n = num(v)
  return n !== null && Number.isInteger(n) && n >= 1 && n <= 4 ? n : null
}

export const air: Source = {
  id: 'air',
  name: '미세먼지',
  attribution: '한국환경공단 에어코리아 · 실시간 측정 자료(미확인 자료일 수 있어요)',
  ttlMs: 30 * 60_000,
  maxAgeMs: 3 * 3_600_000,
  prefetch: true,
  inputs: [{ name: 'station', label: '측정소', options: 'table' }],
  values: [
    { key: 'pm10', label: '미세먼지', numeric: true, unit: '㎍/㎥', sample: '45' },
    { key: 'pm25', label: '초미세먼지', numeric: true, unit: '㎍/㎥', sample: '20' },
    { key: 'pm10_grade', label: '미세먼지 등급', numeric: true, unit: '', sample: '보통', grade: true },
    { key: 'pm25_grade', label: '초미세먼지 등급', numeric: true, unit: '', sample: '좋음', grade: true },
  ],
  async fetch(env, inputs) {
    const url = new URL('/B552584/ArpltnInforInqireSvc/getMsrstnAcctoRltmMesureDnsty', env.bases.dataGoKr)
    url.search = new URLSearchParams({
      serviceKey: env.keys.dataGoKr ?? '', returnType: 'json', numOfRows: '1', pageNo: '1',
      stationName: inputs.station ?? '', dataTerm: 'DAILY', ver: '1.3',
    }).toString()
    const res = (await getJson(url.toString(), env)) as { response?: { header?: { resultCode?: string }; body?: { items?: Item[] } } }
    const code = res?.response?.header?.resultCode
    if (code !== '00') throw new DataFetchError(`resultCode ${code}`)
    const item = res.response?.body?.items?.[0]
    if (!item) return null
    const out: Fetched = {}
    const pairs: [string, number | null][] = [
      ['pm10', num(item.pm10Value)],
      ['pm25', num(item.pm25Value)],
      ['pm10_grade', grade(item.pm10Grade1h) ?? grade(item.pm10Grade)],
      ['pm25_grade', grade(item.pm25Grade1h) ?? grade(item.pm25Grade)],
    ]
    for (const [k, v] of pairs) if (v !== null) out[k] = v
    return Object.keys(out).length > 0 ? out : null
  },
}

// 측정소 전체 목록. 코드는 측정소 이름, 이름 뒤에 주소를 괄호로 붙인다.
export async function airStations(env: DataEnv): Promise<{ code: string; name: string }[]> {
  const url = new URL('/B552584/MsrstnInfoInqireSvc/getMsrstnList', env.bases.dataGoKr)
  url.search = new URLSearchParams({ serviceKey: env.keys.dataGoKr ?? '', returnType: 'json', numOfRows: '1000', pageNo: '1' }).toString()
  const res = (await getJson(url.toString(), env)) as { response?: { header?: { resultCode?: string }; body?: { items?: Item[] } } }
  const code = res?.response?.header?.resultCode
  if (code !== '00') throw new DataFetchError(`resultCode ${code}`)
  const out: { code: string; name: string }[] = []
  for (const i of res.response?.body?.items ?? []) {
    const name = typeof i.stationName === 'string' ? i.stationName.trim() : ''
    const addr = typeof i.addr === 'string' ? i.addr.trim() : ''
    if (name) out.push({ code: name, name: addr ? `${name} (${addr})` : name })
  }
  return out
}
