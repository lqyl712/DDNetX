import { describe, expect, it } from 'vitest'
import { toHistoryFromIso, toHistoryToIso } from '@/utils/history-date'

describe('history date boundaries', () => {
  it('converts a date input to the start of the local day as ISO', () => {
    expect(toHistoryFromIso('2026-10-08')).toBe(
      new Date(2026, 9, 8, 0, 0, 0, 0).toISOString()
    )
  })

  it('converts the to date to the final millisecond of the local day', () => {
    expect(toHistoryToIso('2026-10-08')).toBe(
      new Date(2026, 9, 8, 23, 59, 59, 999).toISOString()
    )
  })

  it('rejects empty and impossible dates', () => {
    expect(toHistoryFromIso('')).toBeUndefined()
    expect(toHistoryToIso('2026-02-30')).toBeUndefined()
  })
})
