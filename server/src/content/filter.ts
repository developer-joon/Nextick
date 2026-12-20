import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export type FilterLists = { banned: string[]; allow: string[] }

export function normalizeForFilter(s: string): string {
  return s.normalize('NFC').toLowerCase().replace(/[^\p{L}\s]/gu, '').replace(/\s+/g, ' ').trim()
}

// 공백으로 나눈 뒤, 한 글자짜리 토큰이 연달아 있으면 붙인다('씨 발' -> '씨발').
function tokenize(s: string): string[] {
  const out: string[] = []
  let run = ''
  for (const tok of normalizeForFilter(s).split(' ')) {
    if (tok === '') continue
    if ([...tok].length === 1) {
      run += tok
      continue
    }
    if (run) out.push(run)
    run = ''
    out.push(tok)
  }
  if (run) out.push(run)
  return out
}

// src/content 와 dist/content 모두 서버 패키지 루트 아래 content/ 로 두 단계 위다.
function readList(name: string): string[] {
  const path = fileURLToPath(new URL(`../../content/${name}`, import.meta.url))
  return readFileSync(path, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'))
}

let cached: FilterLists | undefined
function defaultLists(): FilterLists {
  return (cached ??= { banned: readList('banned-words.txt'), allow: readList('banned-allow.txt') })
}

export function findBannedWord(
  texts: Record<string, string | string[]>,
  lists: FilterLists = defaultLists(),
): { field: string } | null {
  const allow = lists.allow.map((w) => normalizeForFilter(w).replace(/ /g, '')).filter((w) => w !== '')
  const banned = lists.banned.map((w) => normalizeForFilter(w).replace(/ /g, '')).filter((w) => w !== '')
  for (const [field, value] of Object.entries(texts)) {
    for (const v of Array.isArray(value) ? value : [value]) {
      for (let tok of tokenize(v)) {
        for (const a of allow) tok = tok.split(a).join('')
        if (banned.some((w) => tok.includes(w))) return { field }
      }
    }
  }
  return null
}
