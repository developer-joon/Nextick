import { DateTime } from 'luxon'
import { DataFetchError, getJson } from '../http.js'
import type { DataEnv, Fetched, Source } from '../types.js'

const CURRENCIES = [
  ['USD', '미국 달러'], ['JPY(100)', '일본 엔(100엔)'], ['EUR', '유로'], ['CNH', '중국 위안'], ['GBP', '영국 파운드'],
  ['CHF', '스위스 프랑'], ['CAD', '캐나다 달러'], ['AUD', '호주 달러'], ['HKD', '홍콩 달러'], ['SGD', '싱가포르 달러'],
] as const

type Row = { result?: number; cur_unit?: string; deal_bas_r?: string }

// day부터 하루씩 거슬러 최대 7일, 빈 배열이 아닌 첫 날의 행들과 그 날짜.
async function firstDay(env: DataEnv, day: DateTime): Promise<{ day: DateTime; rows: Row[] } | null> {
  for (let i = 0; i < 7; i++) {
    const d = day.minus({ days: i })
    const url = new URL('/site/program/financial/exchangeJSON', env.bases.koreaexim)
    url.search = new URLSearchParams({ authkey: env.keys.koreaexim ?? '', searchdate: d.toFormat('yyyyMMdd'), data: 'AP01' }).toString()
    const rows = await getJson(url.toString(), env)
    if (!Array.isArray(rows)) throw new DataFetchError('unexpected response')
    const bad = (rows as Row[]).find((r) => r?.result !== 1)
    if (bad) throw new DataFetchError(`result ${bad.result}`)
    if (rows.length > 0) return { day: d, rows }
  }
  return null
}

const rateOf = (rows: Row[], currency: string): number | null => {
  const r = rows.find((x) => x.cur_unit === currency)
  const n = Number(r?.deal_bas_r?.replace(/,/g, ''))
  return r && r.deal_bas_r && Number.isFinite(n) ? n : null
}

export const fx: Source = {
  id: 'fx',
  name: '환율',
  attribution: '한국수출입은행 · 현재환율',
  ttlMs: 3_600_000,
  maxAgeMs: 4 * 86_400_000,
  prefetch: true,
  inputs: [{ name: 'currency', label: '통화', options: 'static' }],
  values: [
    { key: 'rate', label: '환율', numeric: true, unit: '원', sample: '1,380.5' },
    { key: 'change', label: '전날 대비', numeric: true, unit: '원', sample: '+4.2' },
  ],
  staticOptions: (input) => (input === 'currency' ? CURRENCIES.map(([code, name]) => ({ code, name })) : []),
  async fetch(env, inputs, now) {
    const today = DateTime.fromJSDate(now, { zone: 'Asia/Seoul' }).startOf('day')
    const cur = await firstDay(env, today)
    if (!cur) return null
    const rate = rateOf(cur.rows, inputs.currency ?? '')
    if (rate === null) return null
    const prev = await firstDay(env, cur.day.minus({ days: 1 }))
    const prevRate = prev ? rateOf(prev.rows, inputs.currency ?? '') : null
    // 전 영업일 값이 없으면 change 없이 돌려준다(그 값을 쓰는 알림은 기본 문구로 간다).
    const out: Fetched = { rate }
    if (prevRate !== null) out.change = Math.round((rate - prevRate) * 10) / 10
    return out
  },
}
