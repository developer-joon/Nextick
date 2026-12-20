// 기상청 격자 CSV와 서울 실시간 도착 역정보 CSV로 선택지 JSON을 만든다.
// 사용: node scripts/build-options.mjs <격자.csv> <역정보.csv>
// 엑셀은 미리 UTF-8 CSV로 바꿔 둔다. 결과: content/data/weather-regions.json, content/data/subway-stations.json
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// RFC 4180: 따옴표 안의 쉼표·줄바꿈, "" 이스케이프를 처리한다. 첫 줄은 머리글.
function parseCsv(text) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  const s = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++ }
      else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++
      row.push(cell); rows.push(row); row = []; cell = ''
    } else cell += ch
  }
  if (cell !== '' || row.length > 0) { row.push(cell); rows.push(row) }
  const [header, ...body] = rows
  return body
    .filter((r) => r.some((c) => c.trim() !== ''))
    .map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? '').trim()])))
}

// 읍면동 없는 행. 시·군·구 행은 `시·도 시·군·구`, 시·군·구 행이 하나도 없는 시·도는 시·도 행 하나.
// 시·군·구 이름이 시·도와 같으면(세종) 시·도 이름만 쓴다.
function regions(rows) {
  const top = rows.filter((r) => !r['3단계'])
  const hasSub = new Set(top.filter((r) => r['2단계']).map((r) => r['1단계']))
  const out = []
  const seen = new Set()
  for (const r of top) {
    const [a, b] = [r['1단계'], r['2단계']]
    if (!b && hasSub.has(a)) continue
    // 시·도 행은 시·도 코드(앞 두 자리 뒤 0 여덟 개)만 쓴다. 이어도(5019000000) 같은 지점은 뺀다.
    if (!b && !/^\d{2}0{8}$/.test(r['행정구역코드'])) continue
    const name = !b || b === a ? a : `${a} ${b}`
    if (seen.has(name)) continue
    seen.add(name)
    const nx = Number(r['격자 X'])
    const ny = Number(r['격자 Y'])
    if (!Number.isInteger(nx) || !Number.isInteger(ny)) throw new Error(`bad grid: ${name}`)
    out.push({ code: r['행정구역코드'], name, nx, ny })
  }
  return out
}

// 역 이름(실시간 API가 받는 그대로)으로 묶고, 노선은 subwayId 순.
function stations(rows) {
  const byName = new Map()
  for (const r of rows) {
    const name = r.STATN_NM
    if (!name) continue
    const lines = byName.get(name) ?? new Map()
    lines.set(r.SUBWAY_ID, r['호선이름'])
    byName.set(name, lines)
  }
  return [...byName.entries()]
    .sort(([a], [b]) => a.localeCompare(b, 'ko'))
    .map(([name, lines]) => ({
      code: name,
      name,
      lines: [...lines.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, n]) => ({ id, name: n })),
    }))
}

const json = (items) => `[\n${items.map((i) => JSON.stringify(i)).join(',\n')}\n]\n`

const [gridCsv, stationCsv] = process.argv.slice(2)
if (!gridCsv || !stationCsv) {
  console.error('usage: node scripts/build-options.mjs <grid.csv> <stations.csv>')
  process.exit(1)
}
const out = (f) => fileURLToPath(new URL(`../content/data/${f}`, import.meta.url))
const w = regions(parseCsv(readFileSync(gridCsv, 'utf8')))
const s = stations(parseCsv(readFileSync(stationCsv, 'utf8')))
writeFileSync(out('weather-regions.json'), json(w))
writeFileSync(out('subway-stations.json'), json(s))
console.log(`weather regions ${w.length}, subway stations ${s.length}`)
