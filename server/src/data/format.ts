import { SOURCES } from './registry.js'
import type { SourceId, Value } from './types.js'

const GRADES = ['좋음', '보통', '나쁨', '매우나쁨']
const POLLEN_GRADES = ['낮음', '보통', '높음', '매우높음']

const fixed = (v: number, digits: number) =>
  v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
// 반올림해서 0이 되면 부호를 붙이지 않는다.
const signed = (v: number, digits: number) => {
  const r = Number(v.toFixed(digits))
  return (r > 0 ? '+' : r < 0 ? '-' : '') + fixed(Math.abs(r), digits)
}

export function display(source: SourceId, key: string, v: Value): string {
  if (typeof v === 'string') return v
  if (source === 'fx' && key === 'rate') return fixed(v, 1)
  if (source === 'fx' && key === 'change') return signed(v, 1)
  if (source === 'stock' && key === 'close') return fixed(v, 0)
  if (source === 'stock' && key === 'rate') return signed(v, 2)
  if (source === 'fuel' && key === 'price') return fixed(v, 0)
  if (source === 'fuel' && key === 'diff') return signed(v, 0)
  if (SOURCES[source].values.find((s) => s.key === key)?.grade) return (source === 'pollen' ? POLLEN_GRADES : GRADES)[v - 1] ?? String(v)
  return Number.isInteger(v) ? String(v) : v.toFixed(1)
}
