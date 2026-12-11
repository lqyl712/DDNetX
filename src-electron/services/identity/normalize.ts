/**
 * 名字 / 战队规范化（DB v2 身份模型）。
 *
 * 规则见 docs/architecture/IDENTITY-DESIGN.md 第三节：
 *   NFKC 归一 → 去零宽字符 → trim → 小写
 *
 * 刻意**不做**的两件事：
 *   - 不做拼音转换：「小阳」与「xiaoyang」是两个字符串，合并会错。
 *   - 不折叠内部空格：DDNet 允许名字含空格，折叠会让不同人撞名。
 *
 * 零宽字符用码点常量表达，而不是源码里的 \uXXXX 转义：
 * 项目 scripts/check-unicode.mjs 把 \uXXXX 视为 P1 违规。
 */

/** 零宽空格 / 零宽非连接符 / 零宽连接符 / BOM。 */
const ZERO_WIDTH_CODE_POINTS = new Set([0x200b, 0x200c, 0x200d, 0xfeff])

function stripZeroWidth(value: string): string {
  let result = ''
  for (const char of value) {
    if (!ZERO_WIDTH_CODE_POINTS.has(char.codePointAt(0) ?? 0)) {
      result += char
    }
  }
  return result
}

/** 玩家名规范化：全角→半角、去零宽、trim、小写。 */
export function normalizeName(raw: string): string {
  if (typeof raw !== 'string') return ''
  return stripZeroWidth(raw.normalize('NFKC')).trim().toLowerCase()
}

/** 战队名规范化：规则与名字完全一致（战队同样会带全角/零宽字符）。 */
export function normalizeClan(raw: string): string {
  if (typeof raw !== 'string') return ''
  return stripZeroWidth(raw.normalize('NFKC')).trim().toLowerCase()
}

/** 编辑距离（Levenshtein），自己实现，不引依赖。 */
export function levenshtein(left: string, right: string): number {
  const a = Array.from(left)
  const b = Array.from(right)
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length

  let previous = new Array<number>(b.length + 1)
  let current = new Array<number>(b.length + 1)
  for (let index = 0; index <= b.length; index += 1) {
    previous[index] = index
  }

  for (let row = 1; row <= a.length; row += 1) {
    current[0] = row
    for (let column = 1; column <= b.length; column += 1) {
      const substitution = previous[column - 1] + (a[row - 1] === b[column - 1] ? 0 : 1)
      current[column] = Math.min(previous[column] + 1, current[column - 1] + 1, substitution)
    }
    const swap = previous
    previous = current
    current = swap
  }

  return previous[b.length]
}

/**
 * 名字相似度：1 - 编辑距离 / 较长长度，范围 [0, 1]。
 * 两端都为空时视为完全相同；一端为空时相似度为 0。
 */
export function nameSimilarity(left: string, right: string): number {
  if (left === right) return 1
  const a = Array.from(left)
  const b = Array.from(right)
  if (a.length === 0 || b.length === 0) return 0
  const distance = levenshtein(left, right)
  return 1 - distance / Math.max(a.length, b.length)
}
