/** 判断值是否为普通对象（排除数组与 null）。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 宽松数值转换，非有限值时回退到 fallback。 */
export function toNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

/** 宽松数值转换，非有限值返回 undefined。 */
export function optionalNumber(value: unknown): number | undefined {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/** 宽松数值转换，null/undefined/非有限值返回 null。 */
export function nullableNumber(value: unknown): number | null {
  const parsed = Number(value)
  return value !== null && value !== undefined && Number.isFinite(parsed) ? parsed : null
}

/** 解析 JSON 文本为对象，失败或非对象时返回空对象。 */
export function parseJsonObject(value: unknown): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(value)) as unknown
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}
