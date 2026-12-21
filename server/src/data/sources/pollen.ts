import { DataFetchError, getJson } from '../http.js'
import type { Fetched, Source } from '../types.js'
import { issueTime } from './uv.js'

// 종류별 오퍼레이션(잡초는 Riskndx 철자 그대로)
const OPS: Record<string, string> = {
  oak: 'getOakPollenRiskIdxV3',
  pine: 'getPinePollenRiskIdxV3',
  weeds: 'getWeedsPollenRiskndxV3',
}
const KINDS = [{ code: 'oak', name: '참나무' }, { code: 'pine', name: '소나무' }, { code: 'weeds', name: '잡초' }]

// 응답 0~3 → 등급 1~4. 빈 값·범위 밖은 없는 값.
const grade = (v: unknown): number | null => {
  if ((typeof v !== 'string' && typeof v !== 'number') || String(v).trim() === '') return null
  const n = Number(v)
  return Number.isInteger(n) && n >= 0 && n <= 3 ? n + 1 : null
}

export const pollen: Source = {
  id: 'pollen',
  name: '꽃가루',
  attribution: '기상청 · 보건기상지수',
  ttlMs: 3 * 3_600_000,
  maxAgeMs: 6 * 3_600_000,
  prefetch: true,
  inputs: [
    { name: 'region', label: '지역', options: 'table' },
    { name: 'kind', label: '종류', options: 'static' },
  ],
  values: [
    { key: 'today', label: '오늘 꽃가루', numeric: true, unit: '', sample: '높음', grade: true },
    { key: 'tomorrow', label: '내일 꽃가루', numeric: true, unit: '', sample: '보통', grade: true },
  ],
  staticOptions: (input) => (input === 'kind' ? KINDS : []),
  async fetch(env, inputs, now) {
    const op = OPS[inputs.kind ?? '']
    if (!op) return null
    const base = issueTime(now)
    const url = new URL(`/1360000/HealthWthrIdxServiceV3/${op}`, env.bases.dataGoKr)
    url.search = new URLSearchParams({
      serviceKey: env.keys.dataGoKr ?? '', areaNo: inputs.region ?? '', time: base.toFormat('yyyyMMddHH'),
      dataType: 'JSON', pageNo: '1', numOfRows: '10',
    }).toString()
    const res = (await getJson(url.toString(), env)) as { response?: { header?: { resultCode?: string }; body?: { items?: { item?: Record<string, unknown>[] } } } }
    const code = res?.response?.header?.resultCode
    if (code === '99' || code === '03') return null // 제공 기간 아님·데이터 없음
    if (code !== '00') throw new DataFetchError(`resultCode ${code}`)
    const item = res.response?.body?.items?.item?.[0]
    if (!item) return null
    // 발표가 어제(새벽)면 응답의 today는 어제 값이다.
    const early = base.hour === 18
    const out: Fetched = {}
    const today = grade(early ? item.tomorrow : item.today)
    const tomorrow = grade(early ? item.dayaftertomorrow : item.tomorrow)
    if (today !== null) out.today = today
    if (tomorrow !== null) out.tomorrow = tomorrow
    return Object.keys(out).length > 0 ? out : null
  },
}
