import { describe, expect, it } from 'vitest'
import { formatLocationLabel } from '@/utils/format'

describe('formatLocationLabel', () => {
  it('maps DDNet region codes to Chinese country names', () => {
    expect(formatLocationLabel('as:cn')).toBe('中国')
    expect(formatLocationLabel('eu:de')).toBe('德国')
    expect(formatLocationLabel('eu:ru')).toBe('俄罗斯')
  })

  it('falls back to an uppercase code for unknown regions', () => {
    expect(formatLocationLabel('xx:zz')).toBe('XX:ZZ')
  })
})
