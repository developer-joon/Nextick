import { describe, it, expect } from 'vitest'
import { categoryIdFor } from '../src/push/category.js'
import fixture from './fixtures/category-ids.json' with { type: 'json' }

describe('categoryIdFor', () => {
  it.each(fixture)('$label → $categoryId', ({ label, categoryId }) => {
    expect(categoryIdFor(label)).toBe(categoryId)
  })
})
