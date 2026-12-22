import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { mkdtemp, copyFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type pg from 'pg'
import { seedOfficial } from '../src/seed.js'
import { testPool, resetDb } from './helpers.js'

const content = resolve(import.meta.dirname, '../content')
const slug = 'english-words-300'

type Word = { rank: number; word: string; meaning: string; example: string; exampleKo: string }
async function loadWords(): Promise<Word[]> {
  return JSON.parse(await readFile(join(content, 'words/ngsl-300.json'), 'utf8')).words
}

let pool: pg.Pool
beforeAll(() => {
  pool = testPool()
})
afterAll(async () => {
  await pool.end()
})
beforeEach(async () => {
  await resetDb(pool)
})

describe('NGSL 300 단어 자료', () => {
  it('300개, 중복·빈 칸 없음, 순위 801~1400, 순위 오름차순', async () => {
    const words = await loadWords()
    expect(words).toHaveLength(300)
    expect(new Set(words.map((w) => w.word)).size).toBe(300)
    for (const w of words) {
      for (const k of ['word', 'meaning', 'example', 'exampleKo'] as const) expect(w[k].trim(), `${w.word}.${k}`).not.toBe('')
      expect(w.rank).toBeGreaterThanOrEqual(801)
      expect(w.rank).toBeLessThanOrEqual(1400)
      expect(w.example.split(/\s+/).length, w.word).toBeLessThanOrEqual(15)
    }
    expect(words.map((w) => w.rank)).toEqual([...words.map((w) => w.rank)].sort((a, b) => a - b))
  })
})

describe('drafts/english-words-300.json', () => {
  it('시드에 넣으면 목록형 루틴이 만들어진다', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'words-'))
    await copyFile(join(content, 'drafts', `${slug}.json`), join(tmp, `${slug}.json`))
    expect(await seedOfficial(pool, tmp)).toEqual({ upserted: 1 })
    const t = (await pool.query(`select * from templates where slug = $1`, [slug])).rows[0]
    expect(t).toMatchObject({ kind: 'list', list_per_day: 3, category_id: 'study', button_label: '외웠어요', list_send_mode: 'each', is_official: true })
    const items = (await pool.query(`select title, body from template_items where template_id = $1 order by position`, [t.id])).rows
    expect(items).toHaveLength(300)
    const first = (await loadWords())[0]!
    expect(items[0]).toEqual({ title: `${first.word} · ${first.meaning}`, body: `${first.example}\n${first.exampleKo}` })
  })

  it('실제 official/ 시드에는 들어 있지 않다', async () => {
    await seedOfficial(pool, join(content, 'official'))
    const { rows } = await pool.query(`select 1 from templates where slug = $1`, [slug])
    expect(rows).toHaveLength(0)
  })
})
