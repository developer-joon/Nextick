import { DateTime } from 'luxon'
import { DataFetchError, getJson } from '../http.js'
import type { Fetched, Source } from '../types.js'

type Row = { subwayId?: string; updnLine?: string; barvlDt?: string; recptnDt?: string; arvlMsg2?: string }

// 남은 초. 읽을 수 없으면 null.
function remaining(row: Row, now: Date): number | null {
  const barvl = Number(row.barvlDt)
  if (row.barvlDt && Number.isFinite(barvl) && barvl > 0) {
    const recptn = DateTime.fromFormat(row.recptnDt ?? '', 'yyyy-MM-dd HH:mm:ss', { zone: 'Asia/Seoul' })
    if (!recptn.isValid) return null
    const elapsed = Math.max(0, (now.getTime() - recptn.toMillis()) / 1000)
    return Math.max(0, barvl - elapsed)
  }
  // barvlDt가 0이면 안내 문구를 읽는다.
  const msg = row.arvlMsg2 ?? ''
  if (/도착|진입|출발/.test(msg)) return 0
  const m = msg.match(/(?:(\d+)분)?\s*(?:(\d+)초)?\s*후/)
  if (!m || (m[1] === undefined && m[2] === undefined)) return null
  return Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)
}

export const subway: Source = {
  id: 'subway',
  name: '지하철 도착',
  attribution: '서울특별시 · 지하철 실시간 도착정보',
  ttlMs: 60_000,
  maxAgeMs: 2 * 60_000,
  prefetch: false,
  inputs: [
    { name: 'station', label: '역', options: 'table' },
    { name: 'line', label: '노선', parent: 'station', options: { fromParent: 'lines' } },
    { name: 'direction', label: '방향', parent: 'line', options: 'static' },
  ],
  values: [
    { key: 'next', label: '다음 열차', numeric: true, unit: '분', sample: '3' },
    { key: 'second', label: '그다음 열차', numeric: true, unit: '분', sample: '9' },
  ],
  staticOptions: (input, parent) => {
    if (input !== 'direction') return []
    return (parent === '1002' ? ['내선', '외선'] : ['상행', '하행']).map((d) => ({ code: d, name: d }))
  },
  async fetch(env, inputs, now) {
    // 키가 URL 경로에 들어간다. getJson 오류 메시지에는 URL이 들어가지 않는다.
    const path = `/api/subway/${encodeURIComponent(env.keys.seoulSubway ?? '')}/json/realtimeStationArrival/0/50/${encodeURIComponent(inputs.station ?? '')}`
    const res = (await getJson(new URL(path, env.bases.seoulSubway).toString(), env)) as {
      errorMessage?: { code?: string }; code?: string; realtimeArrivalList?: Row[]
    }
    const code = res?.errorMessage?.code ?? res?.code
    if (code === 'INFO-200') return null
    if (code !== undefined && code !== 'INFO-000') throw new DataFetchError(`code ${code}`)
    const secs = (res.realtimeArrivalList ?? [])
      .filter((r) => r.subwayId === inputs.line && r.updnLine === inputs.direction)
      .map((r) => remaining(r, now))
      .filter((s): s is number => s !== null)
      .sort((a, b) => a - b)
      .map((s) => Math.floor(s / 60))
    if (secs.length === 0) return null
    const out: Fetched = { next: secs[0]! }
    if (secs.length > 1) out.second = secs[1]!
    return out
  },
}
