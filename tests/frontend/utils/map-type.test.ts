import { describe, expect, it } from 'vitest'
import { compareTypeOrder, mapTypeLabel, typeOrderIndex } from '@/utils/map-type'

describe('mapTypeLabel', () => {
  it('translates known DDNet map types', () => {
    expect(mapTypeLabel('Novice')).toBe('新手')
    expect(mapTypeLabel('Moderate')).toBe('中阶')
    expect(mapTypeLabel('Brutal')).toBe('高阶')
    expect(mapTypeLabel('Insane')).toBe('疯狂')
    expect(mapTypeLabel('ddmax.pro')).toBe('古典.Pro')
  })

  it('falls back to the raw type for unknown values', () => {
    expect(mapTypeLabel('Weird')).toBe('Weird')
    expect(mapTypeLabel('')).toBe('—')
  })
})

describe('compareTypeOrder', () => {
  it('orders known types by the canonical sequence and unknown types last', () => {
    expect(typeOrderIndex('novice')).toBeLessThan(typeOrderIndex('brutal'))
    expect(typeOrderIndex('brutal')).toBeLessThan(typeOrderIndex('unknown'))

    const sorted = ['Insane', 'Novice', 'Moderate', 'Bogus'].sort(compareTypeOrder)
    expect(sorted).toEqual(['Novice', 'Moderate', 'Insane', 'Bogus'])
  })
})

