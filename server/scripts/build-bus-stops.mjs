// 전국 버스정류장 위치정보 CSV로 서울·경기 정류장 선택지 JSON을 만든다.
// 사용: node scripts/build-bus-stops.mjs <정류장.csv>  (CP949 원본은 `iconv -f cp949 -t utf-8`로 UTF-8 변환해 둔다)
// 결과: content/data/bus-stops.json ([{code, name}], 코드순)
//   서울: 번호 SEB…, 모바일단축번호(ARS)가 있고 0이 아닌 행 -> 코드 `S`+ARS, 이름 `정류장명 (ARS · 서울)`
//   경기: 번호 GGB…, 도시명이 `경기도 `로 시작 -> 코드 `G`+정류소 ID, 이름 `정류장명 (ARS · 시·군)`, ARS가 없으면 `정류장명 (시·군)`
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

function stops(rows) {
  const byCode = new Map()
  let seoul = 0
  let gyeonggi = 0
  for (const r of rows) {
    const id = r['정류장번호']
    const name = r['정류장명']
    const ars = r['모바일단축번호']
    if (!name) continue
    if (id.startsWith('SEB')) {
      if (!ars || ars === '0') continue
      if (!byCode.has(`S${ars}`)) seoul++
      byCode.set(`S${ars}`, `${name} (${ars} · 서울)`)
    } else if (id.startsWith('GGB') && r['도시명'].startsWith('경기도 ')) {
      const city = r['도시명'].slice('경기도 '.length)
      const code = `G${id.slice(3)}`
      if (!byCode.has(code)) gyeonggi++
      byCode.set(code, ars && ars !== '0' ? `${name} (${ars} · ${city})` : `${name} (${city})`)
    }
  }
  const list = [...byCode.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([code, name]) => ({ code, name }))
  return { list, seoul, gyeonggi }
}

const [csv] = process.argv.slice(2)
if (!csv) {
  console.error('usage: node scripts/build-bus-stops.mjs <stops.csv>')
  process.exit(1)
}
const { list, seoul, gyeonggi } = stops(parseCsv(readFileSync(csv, 'utf8')))
const json = `[\n${list.map((i) => JSON.stringify(i)).join(',\n')}\n]\n`
writeFileSync(fileURLToPath(new URL('../content/data/bus-stops.json', import.meta.url)), json)
console.log(`bus stops ${list.length} (seoul ${seoul}, gyeonggi ${gyeonggi})`)
