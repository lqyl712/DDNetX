/**
 * 规则表：v22 基线（外壳 + 按 system 分派的实体规则）。
 *
 * 为什么是"表"不是"一堆 if"：DDNet 日志文案随客户端版本变，
 * 解析失败必须能被枚举和统计，因此每种事件行型都独立成一条规则，
 * 带 id、带锚点正则、带构造器，便于按版本替换与命中率统计。
 *
 * 重要：这里所有规则的输入都是**已剥掉外壳（时间戳/级别/system）**、
 * 并已剥掉 `*** ` 前缀的**内容**，见 envelope.ts 与 index.ts 的分派。
 * 外壳本身由 parseEnvelope 负责，规则不再参与。
 *
 * 文案来源：DDNet 客户端（src/game/client）输出，以及第三方 serverlog 工具
 * jxls13/teetui 的实现文档（"wording mirrors the DDNet client"）：
 *   `'%s' entered and joined the game`      —— 进服
 *   `'%s' has left the game (%s)`           —— 离服（括号里是原因，可能为空）
 *   `'%s' joined the spectators`            —— 转观战
 *   `'%s' finished in %s`                   —— 完成
 * 注意名字两侧是**字面单引号**，不是引号包裹的占位符。
 *
 * 服务器自定义提示常带 `*** ` 前缀且去掉引号（`*** MoShui entered the game`），
 * 因此同一语义保留两条规则：真实文案优先，裸文案兼容其次。
 */

import { parseFinishTime, sanitizeName, splitClanAndName } from './normalize'
import type { GameEvent, LogRule, RuleSet } from './types'

/** 昵称里的单引号一律排除，避免 `'a' 'b'` 这类行被贪婪吃成同一个名字。 */
const QUOTED_NAME = "'([^']{1,64})'"

/** 裸名字（无引号形态）：不允许含冒号，避免把 `Name: text` 误吃成名字。 */
const BARE_NAME = '([^:]{1,64}?)'

/** 由 `[Clan] Name` 展示名拆出通用字段；空名字返回 null，让该行落 unknown。 */
function person(display: string): { name: string; clan: string } | null {
  const parsed = splitClanAndName(display)
  if (!parsed.name) {
    return null
  }
  return { name: parsed.name, clan: parsed.clan }
}

const RULES: LogRule[] = [
  // ── 自己进服（必须在 join 之前：`you entered the game` 也能匹配裸 join）──
  {
    id: 'self-join',
    re: /^you\s+entered(?:\s+and\s+joined)?\s+the\s+game\s*$/i,
    build(_m, _content, raw): GameEvent | null {
      return { kind: 'self-join', serverKey: null, map: '', raw }
    }
  },

  // ── 真实文案（客户端单引号形态，优先级最高）─────────────────────────
  {
    id: 'join',
    re: new RegExp('^' + QUOTED_NAME + ' entered and joined the game\\s*$', 'i'),
    build(m, _content, raw): GameEvent | null {
      const who = person(m[1] ?? '')
      return who ? { kind: 'join', ...who, raw } : null
    }
  },
  {
    id: 'leave',
    // reason 可能为空，也兼容不带空格 `game(reason)`
    re: new RegExp('^' + QUOTED_NAME + ' has left the game\\s*(?:\\((.*)\\))?\\s*$', 'i'),
    build(m, _content, raw): GameEvent | null {
      const who = person(m[1] ?? '')
      return who ? { kind: 'leave', ...who, raw } : null
    }
  },
  {
    id: 'spectator',
    re: new RegExp('^' + QUOTED_NAME + ' joined the spectators\\s*$', 'i'),
    build(m, _content, raw): GameEvent | null {
      const who = person(m[1] ?? '')
      return who ? { kind: 'spectator', ...who, raw } : null
    }
  },
  {
    id: 'finish',
    re: new RegExp('^' + QUOTED_NAME + ' finished in ([0-9:.,]+)\\s*$', 'i'),
    build(m, _content, raw): GameEvent | null {
      const who = person(m[1] ?? '')
      const timeMs = parseFinishTime(m[2] ?? '')
      if (!who || timeMs === null) {
        return null
      }
      // map 由上下文补（日志行本身不含地图名）。
      return { kind: 'finish', name: who.name, map: null, timeMs, raw }
    }
  },

  // ── 兼容规则：`*** ` 已剥离后的裸文案（服务器自定义提示）──────────────
  {
    id: 'join-bare',
    re: new RegExp('^' + BARE_NAME + '\\s+entered(?:\\s+and\\s+joined)?\\s+the\\s+game\\s*$', 'i'),
    build(m, _content, raw): GameEvent | null {
      const who = person(sanitizeName(m[1] ?? ''))
      return who ? { kind: 'join', ...who, raw } : null
    }
  },
  {
    id: 'leave-bare',
    re: new RegExp('^' + BARE_NAME + '\\s+(?:left|leaves)\\s+the\\s+game\\s*$', 'i'),
    build(m, _content, raw): GameEvent | null {
      const who = person(sanitizeName(m[1] ?? ''))
      return who ? { kind: 'leave', ...who, raw } : null
    }
  },
  {
    id: 'spectator-bare',
    re: new RegExp('^' + BARE_NAME + '\\s+joined\\s+the\\s+spectators\\s*$', 'i'),
    build(m, _content, raw): GameEvent | null {
      const who = person(sanitizeName(m[1] ?? ''))
      return who ? { kind: 'spectator', ...who, raw } : null
    }
  },
  {
    id: 'finish-bare',
    re: new RegExp('^' + BARE_NAME + '\\s+finished\\s+in\\s+([0-9:.,]+)\\s*$', 'i'),
    build(m, _content, raw): GameEvent | null {
      const who = person(sanitizeName(m[1] ?? ''))
      const timeMs = parseFinishTime(m[2] ?? '')
      if (!who || timeMs === null) {
        return null
      }
      return { kind: 'finish', name: who.name, map: null, timeMs, raw }
    }
  },

  // ── 服务器广播：换图 ────────────────────────────────────────────
  {
    id: 'map-change',
    // 覆盖 `map changed to X` / `the map is now X` / `current map: X`
    re: /^(?:the\s+)?(?:current\s+)?map\s*(?:changed\s+to|is\s+now|set\s+to|:)\s*(.+)$/i,
    build(m, _content, raw): GameEvent | null {
      const map = sanitizeName(m[1] ?? '')
      if (!map) {
        return null
      }
      return { kind: 'map-change', map, raw }
    }
  }
]

/** 只有换图一类；broadcast 频道按规格只认它，其余落 unknown。 */
const BROADCAST_RULES: LogRule[] = RULES.filter((rule) => rule.id === 'map-change')

export const V20_RULESET: RuleSet = {
  version: 'v20',
  rules: RULES,
  broadcastRules: BROADCAST_RULES
}

export const V21_RULESET: RuleSet = {
  version: 'v21',
  // M0 阶段 v21 沿用 v20 规则：没有真实 v21 日志前不臆造差异，
  // 单独导出是为了让版本选择逻辑有落点，M1 再按实测拆分。
  rules: RULES,
  broadcastRules: BROADCAST_RULES
}

/** v22 起解析按外壳 + system 分派；规则表与 v20/v21 同源，分派逻辑才是差异所在。 */
export const V22_RULESET: RuleSet = {
  version: 'v22',
  rules: RULES,
  broadcastRules: BROADCAST_RULES
}

/**
 * 按客户端版本选规则集。
 * 版本号缺失或无法识别时返回 v20（基线）——解析不因版本未知而停摆；
 * 22 及以上视为当前外壳格式（v22）。
 */
export function pickRuleSet(clientVersion: string | null | undefined): RuleSet {
  const raw = String(clientVersion ?? '').trim()
  if (!raw) {
    return V20_RULESET
  }
  const match = /^(\d+)/.exec(raw)
  if (!match) {
    return V20_RULESET
  }
  const major = Number(match[1])
  if (!Number.isFinite(major)) {
    return V20_RULESET
  }
  if (major >= 22) {
    return V22_RULESET
  }
  return major >= 21 ? V21_RULESET : V20_RULESET
}
