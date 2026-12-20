import { describe, it, expect } from 'vitest'
import { listItemText, listRequired, LIST_COLUMNS } from '../src/routines/listText.js'

describe('listText', () => {
  it('vocab', () => {
    expect(listItemText('vocab', ['deadline', '마감 기한', 'The deadline is next Friday.'])).toEqual({
      title: 'deadline · 마감 기한',
      body: 'The deadline is next Friday.',
    })
    expect(listItemText('vocab', [' a ', ' b '])).toEqual({ title: 'a · b', body: '' })
  })
  it('sentence', () => {
    expect(listItemText('sentence', ['문장', '설명'])).toEqual({ title: '문장', body: '설명' })
    expect(listItemText('sentence', ['문장'])).toEqual({ title: '문장', body: '' })
  })
  it('exercise', () => {
    expect(listItemText('exercise', ['스쿼트', '15회'])).toEqual({ title: '스쿼트 · 15회', body: '' })
    expect(listItemText('exercise', ['스쿼트', ''])).toEqual({ title: '스쿼트', body: '' })
  })
  it('custom', () => {
    expect(listItemText('custom', ['제목', '', ' 둘 ', '셋'])).toEqual({ title: '제목', body: '둘 · 셋' })
  })
  it('필수 칸 수와 칸 이름', () => {
    expect(listRequired('vocab')).toBe(2)
    expect(listRequired('sentence')).toBe(1)
    expect(listRequired('exercise')).toBe(1)
    expect(listRequired('custom')).toBe(1)
    expect(LIST_COLUMNS.vocab).toEqual(['단어', '뜻', '예문'])
    expect(LIST_COLUMNS.sentence).toEqual(['문장', '설명'])
    expect(LIST_COLUMNS.exercise).toEqual(['운동', '횟수'])
  })
})
