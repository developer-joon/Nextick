import { describe, expect, it } from 'vitest'
import { generateNickname, normalizeNickname } from '../src/accounts/nickname.js'

describe('nickname', () => {
  it('generateNickname은 12자 이하이고 normalizeNickname을 통과한다', () => {
    for (let i = 0; i < 1000; i++) {
      const n = generateNickname()
      expect(n.length).toBeLessThanOrEqual(12)
      expect(normalizeNickname(n)).toBe(n)
    }
  })

  it('normalizeNickname', () => {
    expect(normalizeNickname('  수달  ')).toBe('수달')
    expect(normalizeNickname('a')).toBeNull()
    expect(normalizeNickname('가나다라마바사아자차카타파')).toBeNull()
    expect(normalizeNickname('수달🦦')).toBeNull()
    expect(normalizeNickname('Otter_1')).toBeNull()
    expect(normalizeNickname('수달Otter12')).toBe('수달Otter12')
  })
})
