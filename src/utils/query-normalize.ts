/**
 * 查询参数归一化。
 *
 * 数字输入框配合 `v-model.number` 时，清空输入会得到空串 `''`（Vue 的
 * number 修饰符解析失败时原样返回），而 `:min` / `:max` 只约束控件本身，
 * 不约束用户手动输入或粘贴的值。把这类脏值原样下发会让后端的 zod 校验
 * 直接拒绝整个请求（例如地图难度要求 int 1-10），最终整页被 catch 成
 * 「加载失败」。因此所有可选数字查询参数都先过这里归一化：
 * 空值 / NaN / 非整数 / 越界一律视为「未设置」。
 */

export interface IntRange {
  min: number
  max: number
}

/** 地图难度区间，与后端 `validation.ts` 的 int 1-10 保持一致。 */
export const DIFFICULTY_RANGE: IntRange = { min: 1, max: 10 }

/**
 * 把任意输入归一化为区间内的整数；无法解析或越界时返回 `undefined`。
 */
export function normalizeIntInRange(value: unknown, range: IntRange): number | undefined {
  if (value === null || value === undefined || value === '') {
    return undefined
  }
  const parsed = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    return undefined
  }
  if (parsed < range.min || parsed > range.max) {
    return undefined
  }
  return parsed
}

/** 地图难度归一化：1-10 的整数，其余情况返回 `undefined`（不参与筛选）。 */
export function normalizeDifficulty(value: unknown): number | undefined {
  return normalizeIntInRange(value, DIFFICULTY_RANGE)
}

/**
 * 查询条件指纹：缓存 key 必须带上它，否则「搜索结果」会覆盖「全量缓存」，
 * 下一次进页面就会拿着搜索结果的缓存当作全量数据展示。
 */
export function queryFingerprint(filters: Record<string, unknown>): string {
  const normalized: Record<string, string | number> = {}
  for (const key of Object.keys(filters).sort()) {
    const value = filters[key]
    if (value === undefined || value === null || value === '') {
      continue
    }
    normalized[key] = typeof value === 'number' ? value : String(value)
  }
  return JSON.stringify(normalized)
}
