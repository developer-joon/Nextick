// 영어 단어 자료 JSON으로 공개 전 루틴 JSON(초안)을 만든다.
// 사용: node scripts/build-words-routine.mjs
// 입력: content/words/ngsl-300.json (단어 자료, 원본)
// 결과: content/drafts/english-words-300.json  (시드가 읽는 official/ 이 아니라 drafts/ 에 둔다)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const { words } = JSON.parse(readFileSync(`${root}content/words/ngsl-300.json`, 'utf8'))

const routine = {
  slug: 'english-words-300',
  categoryId: 'study',
  kind: 'list',
  name: '영어 단어 300',
  emoji: '📖',
  description: '하루 3개씩 100일, 꼭 알아야 할 영어 단어를 알림으로 받아요',
  buttonLabel: '외웠어요',
  listPerDay: 3,
  listSendMode: 'each',
  items: words.map((w) => ({ title: `${w.word} · ${w.meaning}`, body: `${w.example}\n${w.exampleKo}` })),
}

mkdirSync(`${root}content/drafts`, { recursive: true })
writeFileSync(`${root}content/drafts/english-words-300.json`, JSON.stringify(routine, null, 2) + '\n')
console.log(`${routine.items.length} items`)
