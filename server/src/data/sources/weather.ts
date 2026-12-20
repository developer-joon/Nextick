import { DateTime } from 'luxon'
import { DataFetchError, getJson } from '../http.js'
import type { DataEnv, Fetched, Source } from '../types.js'

type Item = { category?: string; fcstDate?: string; fcstTime?: string; fcstValue?: string; obsrValue?: string }

const ISSUE_HOURS = [23, 20, 17, 14, 11, 8, 5, 2]
const SKY: Record<string, string> = { '1': '맑음', '3': '구름많음', '4': '흐림' }
const PTY: Record<string, string> = { '1': '비', '4': '비', '2': '비·눈', '3': '눈' }

const num = (v: unknown): number | null => {
  if (typeof v !== 'string' || v.trim() === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}
const slot = (i: Item) => DateTime.fromFormat(`${i.fcstDate}${i.fcstTime}`, 'yyyyMMddHHmm', { zone: 'Asia/Seoul' })

// 발표 후 15분이 지난 가장 최근 단기예보 발표 시각.
function latestIssue(now: DateTime): DateTime {
  for (const day of [now.startOf('day'), now.startOf('day').minus({ days: 1 })]) {
    for (const h of ISSUE_HOURS) {
      const t = day.set({ hour: h })
      if (t.plus({ minutes: 15 }) <= now) return t
    }
  }
  throw new Error('unreachable')
}

async function items(env: DataEnv, op: string, base: DateTime, nx: number, ny: number): Promise<Item[]> {
  const url = new URL(`/1360000/VilageFcstInfoService_2.0/${op}`, env.bases.dataGoKr)
  url.search = new URLSearchParams({
    serviceKey: env.keys.dataGoKr ?? '', dataType: 'JSON', numOfRows: '1000', pageNo: '1',
    base_date: base.toFormat('yyyyMMdd'), base_time: base.toFormat('HHmm'), nx: String(nx), ny: String(ny),
  }).toString()
  const res = (await getJson(url.toString(), env)) as { response?: { header?: { resultCode?: string }; body?: { items?: { item?: Item | Item[] } } } }
  const code = res?.response?.header?.resultCode
  if (code === '03') return [] // 데이터 없음
  if (code !== '00') throw new DataFetchError(`resultCode ${code}`)
  const raw = res.response?.body?.items?.item
  return Array.isArray(raw) ? raw : raw ? [raw] : []
}

export const weather: Source = {
  id: 'weather',
  name: '날씨',
  attribution: '기상청 · 단기예보',
  ttlMs: 3_600_000,
  maxAgeMs: 6 * 3_600_000,
  prefetch: true,
  inputs: [{ name: 'region', label: '지역', options: 'table' }],
  values: [
    { key: 'temp', label: '현재 기온', numeric: true, unit: '°C', sample: '3.2' },
    { key: 'today_max', label: '오늘 최고 기온', numeric: true, unit: '°C', sample: '9' },
    { key: 'today_min', label: '오늘 최저 기온', numeric: true, unit: '°C', sample: '-2' },
    { key: 'tomorrow_max', label: '내일 최고 기온', numeric: true, unit: '°C', sample: '7' },
    { key: 'tomorrow_min', label: '내일 최저 기온', numeric: true, unit: '°C', sample: '-4' },
    { key: 'today_pop', label: '오늘 강수확률', numeric: true, unit: '%', sample: '60' },
    { key: 'tomorrow_pop', label: '내일 강수확률', numeric: true, unit: '%', sample: '30' },
    { key: 'sky', label: '하늘 상태', numeric: false, unit: '', sample: '구름많음' },
  ],
  async fetch(env, _inputs, nowDate, extras) {
    const { nx, ny } = extras.region ?? {}
    if (typeof nx !== 'number' || typeof ny !== 'number' || !Number.isFinite(nx) || !Number.isFinite(ny)) return null

    const now = DateTime.fromJSDate(nowDate, { zone: 'Asia/Seoul' })
    const today = now.toFormat('yyyyMMdd')
    const tomorrow = now.plus({ days: 1 }).toFormat('yyyyMMdd')
    // 실황: 정시 자료는 40분 뒤에 나온다.
    const ncstBase = now.minute < 40 ? now.startOf('hour').minus({ hours: 1 }) : now.startOf('hour')
    // 오늘 최고·최저는 오늘 02:00 발표(02:15 전이면 어제 23:00 발표), 나머지는 최신 발표.
    const todayIssue = now.startOf('day').set({ hour: 2 })
    const firstBase = now >= todayIssue.plus({ minutes: 15 }) ? todayIssue : todayIssue.minus({ hours: 3 })
    const latestBase = latestIssue(now)
    // 일부 요청이 실패하면 성공한 요청의 값만 쓴다. 모두 실패하면 오류.
    const calls = [
      items(env, 'getUltraSrtNcst', ncstBase, nx, ny),
      items(env, 'getVilageFcst', firstBase, nx, ny),
      ...(+latestBase === +firstBase ? [] : [items(env, 'getVilageFcst', latestBase, nx, ny)]),
    ]
    const settled = await Promise.allSettled(calls)
    const failed = settled.filter((r) => r.status === 'rejected')
    if (failed.length === settled.length) throw failed[0]!.reason
    const got = settled.map((r) => (r.status === 'fulfilled' ? r.value : []))
    const ncst = got[0] ?? []
    const first = got[1] ?? []
    const last = got[2] ?? first

    const pick = (list: Item[], category: string, date: string) =>
      num(list.find((i) => i.category === category && i.fcstDate === date)?.fcstValue)
    const maxPop = (date: string, from?: DateTime) => {
      const pops = last
        .filter((i) => i.category === 'POP' && i.fcstDate === date && (!from || slot(i) >= from))
        .map((i) => num(i.fcstValue))
        .filter((n): n is number => n !== null)
      return pops.length > 0 ? Math.max(...pops) : null
    }
    // 지금 이후 첫 시각의 강수 형태, 없으면 하늘 상태.
    const next = last
      .filter((i) => i.category === 'PTY' && slot(i) >= now)
      .sort((a, b) => +slot(a) - +slot(b))[0]
    const at = (category: string) =>
      last.find((i) => i.category === category && i.fcstDate === next?.fcstDate && i.fcstTime === next?.fcstTime)?.fcstValue
    const sky = !next ? null : next.fcstValue === '0' ? SKY[at('SKY') ?? ''] ?? null : PTY[next.fcstValue ?? ''] ?? null

    const values: [string, number | string | null][] = [
      ['temp', num(ncst.find((i) => i.category === 'T1H')?.obsrValue)],
      ['today_max', pick(first, 'TMX', today)],
      ['today_min', pick(first, 'TMN', today)],
      ['tomorrow_max', pick(last, 'TMX', tomorrow)],
      ['tomorrow_min', pick(last, 'TMN', tomorrow)],
      ['today_pop', maxPop(today, now)],
      ['tomorrow_pop', maxPop(tomorrow)],
      ['sky', sky],
    ]
    const out: Fetched = {}
    for (const [k, v] of values) if (v !== null) out[k] = v
    return Object.keys(out).length > 0 ? out : null
  },
}
