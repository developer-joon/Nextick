import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export type FilterLists = { banned: string[]; allow: string[] }

export function normalizeForFilter(s: string): string {
  return s.normalize('NFC').toLowerCase().replace(/[^\p{L}]/gu, '')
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
  const allow = lists.allow.map((w) => w.normalize('NFC').toLowerCase())
  const banned = lists.banned.map(normalizeForFilter).filter((w) => w !== '')
  for (const [field, value] of Object.entries(texts)) {
    const values = Array.isArray(value) ? value : [value]
    for (const v of values) {
      let t = v.normalize('NFC').toLowerCase()
      for (const a of allow) t = t.split(a).join('')
      const n = normalizeForFilter(t)
      if (banned.some((w) => n.includes(w))) return { field }
    }
  }
  return null
}
