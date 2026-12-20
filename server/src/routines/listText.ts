export type ListFormat = 'vocab' | 'sentence' | 'exercise' | 'custom'

export const LIST_COLUMNS = {
  vocab: ['단어', '뜻', '예문'],
  sentence: ['문장', '설명'],
  exercise: ['운동', '횟수'],
} as const

export function listRequired(format: ListFormat): number {
  return format === 'vocab' ? 2 : 1
}

export function listItemText(format: ListFormat, fields: string[]): { title: string; body: string } {
  const f = fields.map((x) => x.trim())
  const at = (i: number) => f[i] ?? ''
  switch (format) {
    case 'vocab':
      return { title: `${at(0)} · ${at(1)}`, body: at(2) }
    case 'sentence':
      return { title: at(0), body: at(1) }
    case 'exercise':
      return { title: at(1) ? `${at(0)} · ${at(1)}` : at(0), body: '' }
    case 'custom':
      return { title: at(0), body: f.slice(1).filter((x) => x !== '').join(' · ') }
  }
}
