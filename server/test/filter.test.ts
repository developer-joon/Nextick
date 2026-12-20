import { describe, it, expect } from 'vitest'
import { findBannedWord, normalizeForFilter } from '../src/content/filter.js'

const L = { banned: ['씨발', 'sibal'], allow: ['시발점', '시발역'] }

describe('filter', () => {
  it('정규화는 소문자·NFC로 맞추고 글자가 아닌 문자를 지운다', () => {
    expect(normalizeForFilter('씨.발  SI-bal!')).toBe('씨발 sibal')
  })
  it('공백·기호로 쪼갠 금칙어를 잡는다', () => {
    expect(findBannedWord({ name: '씨 발 루틴' }, L)).toEqual({ field: 'name' })
    expect(findBannedWord({ name: '씨.발' }, L)).toEqual({ field: 'name' })
    expect(findBannedWord({ name: 'SIBAL' }, L)).toEqual({ field: 'name' })
  })
  it('허용 단어는 통과한다', () => {
    expect(findBannedWord({ name: '시발점 정리' }, L)).toBeNull()
  })
  it('배열 값은 키 하나로 본다', () => {
    expect(findBannedWord({ name: '정상', items: ['좋은 글', '씨발'] }, L)).toEqual({ field: 'items' })
    expect(findBannedWord({ name: '정상', items: ['좋은 글'] }, L)).toBeNull()
  })
  it('기본 파일을 읽어 비어 있지 않고 동작한다', () => {
    expect(findBannedWord({ a: 'sibal' })).toEqual({ field: 'a' })
    expect(findBannedWord({ a: '시발점 정리' })).toBeNull()
    expect(findBannedWord({ a: '영어 단어 외우기' })).toBeNull()
  })
  it('기본 목록은 경계를 넘는 일반 문구를 막지 않는다', () => {
    for (const t of ['박씨 발견', '김씨 발주', '새끼 야외', '신제품 출시 발표', '오류 시 발생', '질병 신고', '쇼핑몰 카드', '하이 동네 이야기', '남자 위생 관리', '엄마 약 챙기기', '개성 관계 정리', '맘 충전', '창 녀석'])
      expect(findBannedWord({ name: t })).toBeNull()
    expect(findBannedWord({ name: '씨 발 시발 놈' })).toEqual({ field: 'name' })
  })
  it('기본 목록은 욕설 원형과 띄어 쓴 변형을 잡는다', () => {
    for (const t of ['시발', '병신', '존나', '몰카', '씨 발', '씨.발', '시 발 놈', 'SIBAL', 's i b a l', '이 병신아'])
      expect(findBannedWord({ name: t })).toEqual({ field: 'name' })
  })
})
