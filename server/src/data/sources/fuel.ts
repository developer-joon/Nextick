import { DataFetchError, getJson } from '../http.js'
import type { DataEnv, Source } from '../types.js'

const FUELS = [{ code: 'B027', name: '휘발유' }, { code: 'D047', name: '경유' }]

type Oil = { PRODCD?: string; PRICE?: number; DIFF?: number; AREA_CD?: string; AREA_NM?: string }

// 오피넷 응답의 RESULT.OIL 배열. 모양이 다르면 DataFetchError. 키가 든 URL은 오류에 담지 않는다.
async function oils(env: DataEnv, path: string, params: Record<string, string>): Promise<Oil[]> {
  const url = new URL(path, env.bases.opinet)
  url.search = new URLSearchParams({ out: 'json', code: env.keys.opinet ?? '', ...params }).toString()
  const res = (await getJson(url.toString(), env)) as { RESULT?: { OIL?: Oil[] } }
  const list = res?.RESULT?.OIL
  if (!Array.isArray(list)) throw new DataFetchError('unexpected response')
  return list
}

export const fuel: Source = {
  id: 'fuel',
  name: '유가',
  attribution: '한국석유공사 오피넷 · 지역별 평균 가격',
  ttlMs: 6 * 3_600_000,
  maxAgeMs: 24 * 3_600_000,
  prefetch: true,
  inputs: [
    { name: 'region', label: '지역', options: 'table' },
    { name: 'fuel', label: '연료', options: 'static' },
  ],
  values: [
    { key: 'price', label: '평균 가격', numeric: true, unit: '원', sample: '1,712' },
    { key: 'diff', label: '전날 대비', numeric: true, unit: '원', sample: '+3' },
  ],
  staticOptions: (input) => (input === 'fuel' ? FUELS : []),
  async fetch(env, inputs) {
    const region = inputs.region
    if (!region || !inputs.fuel) return null
    const list = await oils(env, '/api/avgSigunPrice.do', { sido: region.slice(0, 2), sigun: region })
    const item = list.find((o) => o.PRODCD === inputs.fuel)
    if (!item || !Number.isFinite(item.PRICE) || !Number.isFinite(item.DIFF)) return null
    return { price: item.PRICE!, diff: item.DIFF! }
  },
}

// 시·도 목록을 받고 시·도마다 시군구 목록을 받는다. 하나라도 실패하면 던진다.
export async function fuelRegions(env: DataEnv): Promise<{ code: string; name: string }[]> {
  const out: { code: string; name: string }[] = []
  for (const sido of await oils(env, '/api/areaCode.do', {})) {
    if (!sido.AREA_CD || !sido.AREA_NM) continue
    for (const a of await oils(env, '/api/areaCode.do', { area: sido.AREA_CD })) {
      if (a.AREA_CD && a.AREA_NM) out.push({ code: a.AREA_CD, name: `${sido.AREA_NM} ${a.AREA_NM}` })
    }
  }
  return out
}
