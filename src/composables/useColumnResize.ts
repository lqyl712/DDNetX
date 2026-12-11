import { computed, ref } from 'vue'

interface ColumnResizeOptions {
  storageKey: string
  defaults: number[]
  min?: number
}

function clampWidths(value: unknown, defaults: number[], min: number): number[] | null {
  if (!Array.isArray(value) || value.length !== defaults.length) {
    return null
  }
  if (!value.every((item) => typeof item === 'number' && Number.isFinite(item))) {
    return null
  }
  return value.map((item) => Math.max(min, Math.round(item as number)))
}

export function useColumnResize(options: ColumnResizeOptions) {
  const min = options.min ?? 48
  const widths = ref<number[]>(readWidths())
  const gridTemplate = computed(
    () => `${widths.value.map((width) => `${width}px`).join(' ')} minmax(0, 1fr)`
  )
  // 固定列宽之和：拖宽后用于给表格/网格设置 min-width，配合滚动容器产生横向滚动。
  const minWidth = computed(() => widths.value.reduce((total, width) => total + width, 0))

  let activeIndex = -1
  let startX = 0
  let startWidth = 0

  function readWidths(): number[] {
    try {
      const stored = clampWidths(
        JSON.parse(window.localStorage.getItem(options.storageKey) ?? 'null'),
        options.defaults,
        min
      )
      if (stored) {
        return stored
      }
    } catch {
      // Local persistence is optional for the resize interaction.
    }
    return [...options.defaults]
  }

  function persist(): void {
    try {
      window.localStorage.setItem(options.storageKey, JSON.stringify(widths.value))
    } catch {
      // Local persistence is optional for the resize interaction.
    }
  }

  function handleMove(event: PointerEvent): void {
    if (activeIndex < 0) {
      return
    }
    const next = Math.max(min, Math.round(startWidth + event.clientX - startX))
    widths.value = widths.value.map((width, index) =>
      index === activeIndex ? next : width
    )
  }

  function handleUp(): void {
    activeIndex = -1
    window.removeEventListener('pointermove', handleMove)
    window.removeEventListener('pointerup', handleUp)
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    persist()
  }

  function startResize(index: number, event: PointerEvent): void {
    if (event.button !== 0) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    activeIndex = index
    startX = event.clientX
    startWidth = widths.value[index] ?? min
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleUp)
  }

  function resetColumns(): void {
    widths.value = [...options.defaults]
    persist()
  }

  return { widths, gridTemplate, minWidth, startResize, resetColumns }
}
