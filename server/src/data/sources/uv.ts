import { DateTime } from 'luxon'
import { DataFetchError, getJson } from '../http.js'
import type { Source } from '../types.js'

// 발표 시각: 서울 7시 이후면 오늘 06시, 그 전이면 어제 18시. 공통(꽃가루도 같다).
export function issueTime(now: Date): DateTime {
  const seoul = DateTime.fromJSDate(now, { zone: 'Asia/Seoul' })
  return seoul.hour >= 7 ? seoul.startOf('day').set({ hour: 6 }) : seoul.startOf('day').minus({ days: 1 }).set({ hour: 18 })
}

const level = (n: number) => (n <= 2 ? '낮음' : n <= 5 ? '보통' : n <= 7 ? '높음' : n <= 10 ? '매우높음' : '위험')

export const uv: Source = {
  id: 'uv',
  name: '자외선',
  attribution: '기상청 · 생활기상지수',
  ttlMs: 3 * 3_600_000,
  maxAgeMs: 6 * 3_600_000,
  prefetch: true,
  inputs: [{ name: 'region', label: '지역', options: 'table' }],
  values: [
    { key: 'uv_max', label: '자외선 지수', numeric: true, unit: '', sample: '7' },
    { key: 'uv_level', label: '자외선 단계', numeric: false, unit: '', sample: '높음' },
  ],
  async fetch(env, inputs, now) {
    const base = issueTime(now)
    const url = new URL('/1360000/LivingWthrIdxServiceV5/getUVIdxV5', env.bases.dataGoKr)
    url.search = new URLSearchParams({
      serviceKey: env.keys.dataGoKr ?? '', areaNo: inputs.region ?? '', time: base.toFormat('yyyyMMddHH'),
      dataType: 'JSON', pageNo: '1', numOfRows: '10',
    }).toString()
    const res = (await getJson(url.toString(), env)) as { response?: { header?: { resultCode?: string }; body?: { items?: { item?: Record<string, unknown>[] } } } }
    const code = res?.response?.header?.resultCode
    if (code === '03') return null // 데이터 없음
    if (code !== '00') throw new DataFetchError(`resultCode ${code}`)
    const item = res.response?.body?.items?.item?.[0]
    if (!item) return null
    // hN은 요청한 발표 시각 + N시간. 서울 날짜가 오늘인 슬롯의 최댓값.
    const today = DateTime.fromJSDate(now, { zone: 'Asia/Seoul' }).toFormat('yyyyMMdd')
    let max: number | null = null
    for (const [k, v] of Object.entries(item)) {
      const m = k.match(/^h(\d+)$/)
      if (!m || (typeof v !== 'string' && typeof v !== 'number') || String(v).trim() === '') continue
      const n = Number(v)
      if (!Number.isFinite(n) || base.plus({ hours: Number(m[1]) }).toFormat('yyyyMMdd') !== today) continue
      if (max === null || n > max) max = n
    }
    return max === null ? null : { uv_max: max, uv_level: level(max) }
  },
}
