import i18n from '@/i18n'

// 地图类型的中文名已迁入 i18n；此处仅保留排序顺序表（不含文案）。

const MAP_TYPE_ORDER = [
  'novice',
  'moderate',
  'brutal',
  'insane',
  'dummy',
  'oldschool',
  'race',
  'ddmax',
  'ddmax.easy',
  'ddmax.next',
  'ddmax.pro',
  'ddmax.nut',
  'solo',
  'event',
  'fun'
]

function normalizeType(type: string): string {
  return (type ?? '').trim().toLowerCase()
}

function mapTypeKey(type: string): string {
  return `mapType.${normalizeType(type).replace(/\./g, '_')}`
}

export function mapTypeLabel(type: string): string {
  const normalized = normalizeType(type)
  if (!normalized) {
    return '—'
  }
  const key = mapTypeKey(type)
  return i18n.global.te(key) ? i18n.global.t(key) : type.trim()
}

export function typeOrderIndex(type: string): number {
  const index = MAP_TYPE_ORDER.indexOf(normalizeType(type))
  return index === -1 ? MAP_TYPE_ORDER.length : index
}

export function compareTypeOrder(left: string, right: string): number {
  return typeOrderIndex(left) - typeOrderIndex(right) || left.localeCompare(right)
}
