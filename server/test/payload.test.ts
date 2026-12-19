import { describe, it, expect } from 'vitest'
import { buildPayload, truncateUtf8 } from '../src/push/payload.js'

describe('buildPayload', () => {
  it('카테고리와 deliveryId를 넣는다', () => {
    const p: any = buildPayload({ id: 'd1', routineId: 'r1', title: '영어 단어', body: 'apple', buttonLabel: '외웠어요', sendAt: new Date() })
    expect(p.aps.category).toBe('nt.544f59751e2d')
    expect(p.deliveryId).toBe('d1')
    expect(p.routineId).toBe('r1')
    expect(p.aps['thread-id']).toBe('r1')
    expect(p.aps.sound).toBe('default')
  })
  it('unitKey와 routineName을 넣고, 옛 행은 null', () => {
    const p: any = buildPayload({ id: 'd', routineId: 'r', title: 't', body: 'b', buttonLabel: '완료', sendAt: new Date(), unitKey: 'item:1', routineName: '여행' })
    expect(p.unitKey).toBe('item:1')
    expect(p.routineName).toBe('여행')
    const legacy: any = buildPayload({ id: 'd', routineId: 'r', title: 't', body: 'b', buttonLabel: '완료', sendAt: new Date() })
    expect(legacy.unitKey).toBeNull()
    expect(legacy.routineName).toBeNull()
  })
  it('긴 한글 본문은 4096바이트 안으로 자르고 …로 끝낸다', () => {
    const p = buildPayload({ id: 'd', routineId: 'r', title: '제목', body: '가'.repeat(3000), buttonLabel: '완료', sendAt: new Date() }) as any
    expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThanOrEqual(4096)
    expect(p.aps.alert.body.endsWith('…')).toBe(true)
    expect(p.aps.alert.title).toBe('제목')
  })
  it('본문을 줄여도 넘으면 제목도 자른다', () => {
    const p = buildPayload({ id: 'd', routineId: 'r', title: '나'.repeat(3000), body: '가'.repeat(3000), buttonLabel: '완료', sendAt: new Date() }) as any
    expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThanOrEqual(4096)
    expect(p.aps.alert.title.endsWith('…')).toBe(true)
  })
  it('따옴표처럼 이스케이프되는 문자가 많아도 4096바이트 안이다', () => {
    const p = buildPayload({ id: 'd', routineId: 'r', title: 't', body: '"'.repeat(5000), buttonLabel: '완료', sendAt: new Date() }) as any
    expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThanOrEqual(4096)
  })
  it('짧은 알림은 그대로 둔다', () => {
    const p = buildPayload({ id: 'd', routineId: 'r', title: 'a', body: 'b', buttonLabel: '완료', sendAt: new Date() }) as any
    expect(p.aps.alert).toEqual({ title: 'a', body: 'b' })
  })
})

describe('truncateUtf8', () => {
  it('이모지를 반으로 자르지 않는다', () => {
    expect(truncateUtf8('ab😀', 5)).toBe('ab')
    expect(truncateUtf8('ab😀', 6)).toBe('ab😀')
  })
  it('한글을 글자 경계에서 자른다', () => {
    expect(truncateUtf8('가나다', 7)).toBe('가나')
  })
})
