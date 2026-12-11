import { describe, expect, it } from 'vitest'
import {
  DIFFICULTY_RANGE,
  normalizeDifficulty,
  normalizeIntInRange,
  queryFingerprint
} from '@/utils/query-normalize'

describe('normalizeIntInRange', () => {
  it('keeps integers inside the range', () => {
    expect(normalizeIntInRange(5, DIFFICULTY_RANGE)).toBe(5)
    expect(normalizeIntInRange(1, DIFFICULTY_RANGE)).toBe(1)
    expect(normalizeIntInRange(10, DIFFICULTY_RANGE)).toBe(10)
  })

  it('treats empty input as unset', () => {
    // v-model.number 清空输入框时得到的是空串，必须当作「未设置」而不是 0。
    expect(normalizeIntInRange('', DIFFICULTY_RANGE)).toBeUndefined()
    expect(normalizeIntInRange(null, DIFFICULTY_RANGE)).toBeUndefined()
    expect(normalizeIntInRange(undefined, DIFFICULTY_RANGE)).toBeUndefined()
    expect(normalizeIntInRange('   ', DIFFICULTY_RANGE)).toBeUndefined()
  })

  it('rejects NaN and non-integers', () => {
    expect(normalizeIntInRange(Number.NaN, DIFFICULTY_RANGE)).toBeUndefined()
    expect(normalizeIntInRange('abc', DIFFICULTY_RANGE)).toBeUndefined()
    expect(normalizeIntInRange(2.5, DIFFICULTY_RANGE)).toBeUndefined()
  })

  it('rejects out-of-range values instead of clamping them', () => {
    expect(normalizeIntInRange(0, DIFFICULTY_RANGE)).toBeUndefined()
    expect(normalizeIntInRange(-3, DIFFICULTY_RANGE)).toBeUndefined()
    expect(normalizeIntInRange(11, DIFFICULTY_RANGE)).toBeUndefined()
    expect(normalizeIntInRange(999, DIFFICULTY_RANGE)).toBeUndefined()
  })

  it('parses numeric strings', () => {
    expect(normalizeIntInRange(' 7 ', DIFFICULTY_RANGE)).toBe(7)
  })
})

describe('normalizeDifficulty', () => {
  it('matches the backend int 1-10 contract', () => {
    expect(normalizeDifficulty(3)).toBe(3)
    expect(normalizeDifficulty('')).toBeUndefined()
    expect(normalizeDifficulty(0)).toBeUndefined()
    expect(normalizeDifficulty(12)).toBeUndefined()
  })
})

describe('queryFingerprint', () => {
  it('is stable regardless of key order', () => {
    expect(queryFingerprint({ search: 'a', type: 'b' })).toBe(
      queryFingerprint({ type: 'b', search: 'a' })
    )
  })

  it('ignores unset values so "empty" and "absent" share a cache key', () => {
    expect(queryFingerprint({ search: '', type: undefined, mapper: null })).toBe(
      queryFingerprint({})
    )
  })

  it('separates different queries', () => {
    expect(queryFingerprint({ search: 'abc' })).not.toBe(queryFingerprint({ search: 'abd' }))
    expect(queryFingerprint({ difficulty: 1 })).not.toBe(queryFingerprint({ difficulty: 2 }))
  })
})
