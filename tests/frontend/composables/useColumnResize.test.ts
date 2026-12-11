import { beforeEach, describe, expect, it } from 'vitest'
import { useColumnResize } from '@/composables/useColumnResize'

function pointerDown(clientX: number): PointerEvent {
  return new MouseEvent('pointerdown', { button: 0, clientX }) as unknown as PointerEvent
}

function pointerMove(clientX: number): void {
  window.dispatchEvent(Object.assign(new Event('pointermove'), { clientX }))
}

describe('useColumnResize', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('exposes defaults and a grid template with a trailing flexible column', () => {
    const { widths, gridTemplate } = useColumnResize({
      storageKey: 'ddnetx:test:defaults',
      defaults: [100, 60]
    })
    expect(widths.value).toEqual([100, 60])
    expect(gridTemplate.value).toBe('100px 60px minmax(0, 1fr)')
  })

  it('resizes a column via pointer drag and persists the widths', () => {
    const { widths, startResize } = useColumnResize({
      storageKey: 'ddnetx:test:drag',
      defaults: [100, 60]
    })

    startResize(0, pointerDown(200))
    pointerMove(260)
    window.dispatchEvent(new Event('pointerup'))

    expect(widths.value[0]).toBe(160)
    expect(JSON.parse(window.localStorage.getItem('ddnetx:test:drag') ?? '[]')).toEqual([160, 60])
  })

  it('never shrinks a column below the minimum width', () => {
    const { widths, startResize } = useColumnResize({
      storageKey: 'ddnetx:test:min',
      defaults: [100, 60],
      min: 48
    })

    startResize(0, pointerDown(200))
    pointerMove(-100)
    window.dispatchEvent(new Event('pointerup'))

    expect(widths.value[0]).toBe(48)
  })

  it('restores the defaults when reset', () => {
    const { widths, startResize, resetColumns } = useColumnResize({
      storageKey: 'ddnetx:test:reset',
      defaults: [100, 60]
    })

    startResize(0, pointerDown(200))
    pointerMove(300)
    window.dispatchEvent(new Event('pointerup'))
    expect(widths.value[0]).not.toBe(100)

    resetColumns()
    expect(widths.value).toEqual([100, 60])
  })

  it('ignores malformed persisted widths', () => {
    window.localStorage.setItem('ddnetx:test:bad', JSON.stringify(['x', 'y']))
    const { widths } = useColumnResize({
      storageKey: 'ddnetx:test:bad',
      defaults: [100, 60]
    })
    expect(widths.value).toEqual([100, 60])
  })
})
