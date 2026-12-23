import { describe, it, expect } from 'vitest'
import { categoryIdFor } from '../src/push/category.js'
import fixture from './fixtures/category-ids.json' with { type: 'json' }

describe('categoryIdFor', () => {
  it.each(fixture)('$label → $categoryId', ({ label, categoryId }) => {
    expect(categoryIdFor(label)).toBe(categoryId)
  })
  it('snooze false면 기존 ID 뒤에 .n, true·생략이면 그대로', () => {
    const { label, categoryId } = fixture[0]!
    expect(categoryIdFor(label, { snooze: false })).toBe(`${categoryId}.n`)
    expect(categoryIdFor(label, { snooze: true })).toBe(categoryId)
  })
})
