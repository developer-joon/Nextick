import { DateTime } from 'luxon'
import { DataFetchError, getJson } from '../http.js'
import type { Source } from '../types.js'

type Item = { basDt?: string; clpr?: string; fltRt?: string }

export const stock: Source = {
  id: 'stock',
  name: '주가',
  attribution: '금융위원회 · 주식시세정보',
  ttlMs: 3_600_000,
  maxAgeMs: 4 * 86_400_000,
  prefetch: true,
  inputs: [{ name: 'stock', label: '종목', options: 'table' }],
  values: [
    { key: 'close', label: '전날 종가', numeric: true, unit: '원', sample: '71,500' },
    { key: 'rate', label: '등락률', numeric: true, unit: '%', sample: '+1.23' },
  ],
  async fetch(env, inputs, now) {
    if (!inputs.stock) return null
    const begin = DateTime.fromJSDate(now, { zone: 'Asia/Seoul' }).minus({ days: 10 }).toFormat('yyyyMMdd')
    const url = new URL('/1160100/GetStockSecuritiesInfoService_V3/getStockPriceInfo', env.bases.dataGoKr)
    url.search = new URLSearchParams({
      serviceKey: env.keys.dataGoKr ?? '', resultType: 'json', numOfRows: '10', srtnCd: inputs.stock ?? '', beginBasDt: begin,
    }).toString()
    const res = (await getJson(url.toString(), env)) as { response?: { header?: { resultCode?: string }; body?: { items?: { item?: Item | Item[] } } } }
    const code = res?.response?.header?.resultCode
    if (code !== '00') throw new DataFetchError(`resultCode ${code}`)
    const raw = res.response?.body?.items?.item
    const items = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter((i) => i.basDt)
    if (items.length === 0) return null
    const latest = items.reduce((a, b) => (b.basDt! > a.basDt! ? b : a))
    const close = Number(latest.clpr)
    const rate = Number(latest.fltRt)
    if (!latest.clpr || !Number.isFinite(close) || !latest.fltRt || !Number.isFinite(rate)) return null
    return { close, rate }
  },
}
