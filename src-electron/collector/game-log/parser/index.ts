/**
 * 日志解析入口：外壳 + 按 system 分派（两段解析）。
 *
 * 第一段：parseEnvelope 把 `<时间戳> <级别> <system>: <内容>` 剥成外壳 + 内容。
 * 第二段：按 envelope.system 决定内容怎么解释：
 *   chat/all      → `Name: text` 即聊天，否则尝试系统事件规则
 *   chat/team     → 聊天（channel='team'）
 *   chat/whisper  → 聊天（channel='whisper'）
 *   chat/server   → 先试进服/离服/观战/完成，都不匹配则当 server 频道消息
 *   chat/client   → 聊天（channel='client'）
 *   broadcast     → 只试换图，否则 unknown
 *   其它          → 尝试老格式事件规则，否则 unknown
 *
 * 契约：`parseLine` **永不返回 null**。识别不了的行一律 `{ kind: 'unknown', raw }`，
 * 让上层把样本落盘并计数——"格式一变就静默丢数据"是 H3 的老毛病，不能在解析层重犯。
 *
 * 解析层只做单行事实化：
 * - 不猜身份（不做大小写归一、不做改名合并）；
 * - 不猜服务器（serverKey 由调用方从 Presence 传入）；
 * - 跨行信息（当前地图）通过 ParseContext 补，parser 自身不持有状态。
 */

import { parseEnvelope } from './envelope'
import {
  MAX_NAME_LENGTH,
  normalizeSystem,
  sanitizeName,
  splitClanAndName,
  stripStarsPrefix
} from './normalize'
import { pickRuleSet } from './rules'
import type { LogEnvelope } from './envelope'
import type {
  ChatChannel,
  ChatDirection,
  GameEvent,
  LogRule,
  ParseContext,
  RuleSet
} from './types'

export * from './envelope'
export * from './types'
export {
  normalizeSystem,
  parseFinishTime,
  sanitizeName,
  splitClanAndName,
  stripStarsPrefix,
  toIsoTimestamp,
  MAX_NAME_LENGTH
} from './normalize'
export { pickRuleSet, V20_RULESET, V21_RULESET, V22_RULESET } from './rules'

function unknown(raw: string, at?: string): GameEvent {
  return at ? { kind: 'unknown', raw, at } : { kind: 'unknown', raw }
}

/** system → 纯聊天频道；不是纯聊天频道时返回 null。 */
function chatChannelOf(system: string): ChatChannel | null {
  switch (system) {
    case 'chat/all':
      return 'all'
    case 'chat/team':
      return 'team'
    case 'chat/whisper':
      return 'whisper'
    case 'chat/client':
      return 'client'
    default:
      return null
  }
}

/**
 * `Name: text` 拆分——**只切第一个 `": "`**。
 *
 * 真实日志里聊天正文自己就带冒号，不能贪婪：
 *   2026-12-08 20:39:27 I chat/all: 最高城: 日富美suki: 恰恰
 *   → name='最高城'  text='日富美suki: 恰恰'
 *   2026-12-08 20:40:19 I chat/all: MoShui: Dorothy丶c:
 *   → name='MoShui'  text='Dorothy丶c:'
 *
 * 用 indexOf 而不是正则，就是为了让「第一个」这件事在代码里显式成立；
 * 名字限长 64（含 clan 前缀），超长说明不是聊天行。
 */
export function splitChatMessage(content: string): { name: string; text: string } | null {
  const text = typeof content === 'string' ? content : String(content ?? '')
  const index = text.indexOf(': ')
  if (index <= 0) {
    return null
  }
  const rawName = text.slice(0, index)
  if (rawName.length > MAX_NAME_LENGTH) {
    return null
  }
  const name = sanitizeName(rawName)
  if (!name) {
    return null
  }
  return { name, text: text.slice(index + 2) }
}

/**
 * 私聊专用拆分：`→ Name: text` / `← Name: text`。
 *
 * 真实日志（本机 ddnet.log 第 540 行起）：
 *   2026-12-08 21:11:52 I chat/whisper: → MoShui: 1
 *   2026-12-08 21:11:56 I chat/whisper: → MoShui:  1
 * 箭头是 U+2192 / U+2190，后面可能紧跟一个空格。
 *
 * **只在 chat/whisper 分支调用**：chat/all 与 chat/team 的正文里玩家完全可能
 * 自己打箭头字符，那里当方向解析就会把名字切错。
 *
 * 正文统一 trim —— `→ MoShui:  1` 的双空格属于排版噪音，首空格无意义。
 */
export function splitWhisper(content: string): {
  direction: ChatDirection
  name: string
  text: string
} | null {
  const text = typeof content === 'string' ? content : String(content ?? '')
  // 箭头直接写字面量（→ U+2192 / ← U+2190）：项目规范禁止 \uXXXX 转义。
  const match = /^([→←])\s*(.{1,64}?):\s*(.*)$/.exec(text)
  if (!match) {
    return null
  }
  const name = sanitizeName(match[2] ?? '')
  if (!name) {
    return null
  }
  return {
    direction: match[1] === '→' ? 'out' : 'in',
    name,
    text: String(match[3] ?? '').trim()
  }
}

/** 按表顺序跑规则；命中并构造成功即返回，否则 null。 */
function runRules(
  rules: readonly LogRule[],
  content: string,
  raw: string,
  at: string | undefined
): GameEvent | null {
  for (const rule of rules) {
    let match: RegExpExecArray | null
    try {
      match = rule.re.exec(content)
    } catch {
      // 规则正则自身坏掉不应拖垮整行解析。
      continue
    }
    if (!match) {
      continue
    }
    let event: GameEvent | null
    try {
      event = rule.build(match, content, raw)
    } catch {
      continue
    }
    if (!event) {
      continue
    }
    return at ? { ...event, at } : event
  }
  return null
}

/** chat 频道事件统一出口。direction 只对 whisper 有值。 */
function chatEvent(
  channel: ChatChannel,
  name: string,
  text: string,
  raw: string,
  at?: string,
  direction?: ChatDirection
): GameEvent {
  const base = direction
    ? { kind: 'chat' as const, name, text, channel, direction, raw }
    : { kind: 'chat' as const, name, text, channel, raw }
  return at ? { ...base, at } : base
}

/**
 * 从一行日志里提取「当前连接的服务器地址」。
 *
 * 为什么需要：chat_messages.server_key 一直是空串（W4），聊天记录因此无法按
 * 服务器分组，也解释不了「这句话是在哪个服说的」。日志本身不把 serverKey 放进
 * 每条聊天行，但客户端连接服务器时会写一行：
 *
 *   2026-12-08 20:37:49 I client: connecting to '118.25.11.154:8313'
 *
 * 这是实测格式（docs/architecture/LOG-FORMAT.md 的样本第 10 行）。
 * 另外兼容 `server: host:port` 形态：部分服务器/版本会把地址写进 server 系统行。
 *
 * 返回值统一规范化（去协议前缀、host 小写、端口取数值），与 DdnetApi.toServerKeyOf
 * 的口径一致，避免同一个服出现两种 key。
 */
export function extractServerKey(line: string): string | null {
  const envelope = parseEnvelope(typeof line === 'string' ? line : String(line ?? ''))
  if (!envelope) {
    return null
  }
  return serverKeyFromEnvelope(envelope)
}

/**
 * 外壳层提取：只认「连接服务器」的两类写法，其余一律不猜。
 *
 *   client: connecting to '1.2.3.4:8303'   ← 内容层（实测主路径）
 *   server: 1.2.3.4:8303                   ← system 是 server，内容就是地址
 *
 * 第二种的 `server:` 属于外壳而不是内容，所以不能只在 content 上匹配。
 */
function serverKeyFromEnvelope(envelope: LogEnvelope): string | null {
  const text = String(envelope.content ?? '').trim()
  if (!text) {
    return null
  }
  const connecting = /^connecting to\s+'([^']+)'/i.exec(text)
  if (connecting) {
    return normalizeServerKey(connecting[1] ?? '')
  }
  // system 为 server（或 server/xxx）时，整段内容就是地址。
  if (/^server(?:\/|$)/i.test(envelope.system.trim())) {
    return normalizeServerKey(text.split(/\s+/)[0] ?? '')
  }
  return null
}

/** host:port 规范化；结构不合法时返回 null（宁可留空，也不要写进垃圾 key）。 */
export function normalizeServerKey(raw: string): string | null {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) {
    return null
  }
  const withoutProtocol = trimmed.replace(/^[a-z][a-z0-9.+-]*:\/\//i, '')
  const separator = withoutProtocol.lastIndexOf(':')
  if (separator <= 0 || separator === withoutProtocol.length - 1) {
    return null
  }
  const host = withoutProtocol.slice(0, separator)
  const port = Number(withoutProtocol.slice(separator + 1))
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    return null
  }
  return host.toLowerCase() + ':' + String(port)
}

/** 第一段 + 第二段的分派主体。 */
export function parseEnvelopedEvent(
  line: string,
  envelope: LogEnvelope,
  set: RuleSet,
  // 保留参数位：调用方按统一签名传 context，当前规则集尚未用到它。
  _context?: ParseContext
): GameEvent {
  const raw = line
  const at = envelope.at
  const system = normalizeSystem(envelope.system)
  const original = String(envelope.content ?? '')
  // 服务器系统提示固定带 `*** `（实测 /^\*{3}\s?/）；剥掉后规则表才能复用同一批文案。
  const starred = original.startsWith('***')
  const content = stripStarsPrefix(original).trim()

  const rules = set?.rules ?? []
  const eventRules = rules.filter((rule) => rule.id !== 'map-change' && rule.id !== 'chat')
  const broadcastRules = set?.broadcastRules ?? rules.filter((rule) => rule.id === 'map-change')

  // ── 纯聊天频道 ───────────────────────────────────────────────
  const channel = chatChannelOf(system)
  if (channel) {
    if (!content) {
      return unknown(raw, at)
    }
    // 私聊先认箭头（→ 我发出 / ← 我收到），箭头规则只在这个分支生效：
    // chat/all、chat/team 的正文里玩家会自己打箭头，不能当方向。
    if (channel === 'whisper') {
      const whisper = splitWhisper(content)
      if (whisper) {
        return chatEvent(channel, whisper.name, whisper.text, raw, at, whisper.direction)
      }
    }
    // chat/all 里也可能夹着系统提示（部分服务器把 `*** X entered the game` 发到 all），
    // 规格要求先当聊天，解析不出 `Name: text` 再回退到系统事件规则。
    const chat = splitChatMessage(content)
    if (chat) {
      return chatEvent(channel, chat.name, chat.text, raw, at)
    }
    const event = runRules(eventRules, content, raw, at)
    return event ?? unknown(raw, at)
  }

  // ── chat/server：系统提示优先，兜底当服务器频道消息 ─────────────────
  if (system === 'chat/server') {
    if (!content) {
      return unknown(raw, at)
    }
    const event = runRules(eventRules, content, raw, at)
    if (event) {
      return event
    }
    // `*** ` 开头的是服务器系统通知（`*** Welcome to DDraceNetwork!`、
    // `*** You are now in a solo part`、`*** 'NAME' would have timed out…`）：
    // 整段就是公告正文，**不能**按 `Name: text` 切——那句
    // `*** DDraceNetwork Mod. Version: 0.6, 20.3` 会把 "DDraceNetwork Mod. Version"
    // 误当成玩家名。
    if (starred) {
      return chatEvent('server', '', content, raw, at)
    }
    const chat = splitChatMessage(content)
    if (chat) {
      return chatEvent('server', chat.name, chat.text, raw, at)
    }
    // 没有 `Name: text` 形态：整段就是服务器公告，归到 server 频道。
    return chatEvent('server', '', content, raw, at)
  }

  // ── broadcast：只认换图 ─────────────────────────────────────
  if (system === 'broadcast') {
    if (!content) {
      return unknown(raw, at)
    }
    const event = runRules(broadcastRules, content, raw, at)
    return event ?? unknown(raw, at)
  }

  // ── 其它 system（client / motd / engine / game / …）────────────
  if (!content) {
    return unknown(raw, at)
  }
  const event = runRules(rules, content, raw, at)
  return event ?? unknown(raw, at)
}

/** 解析单行。永不返回 null，永不抛错。 */
export function parseLine(line: string, set: RuleSet, context?: ParseContext): GameEvent {
  const raw = typeof line === 'string' ? line : String(line ?? '')
  const envelope = parseEnvelope(raw)
  if (!envelope) {
    // 外壳都解析不出来：整行原样落 unknown，保留用于格式校准。
    return unknown(raw)
  }
  try {
    return finalize(parseEnvelopedEvent(raw, envelope, set, context), context)
  } catch {
    return unknown(raw, envelope.at)
  }
}

/** 批量解析：空行也产出 unknown，保持行与事件一一对应，便于统计命中率。 */
export function parseLines(
  lines: ReadonlyArray<string>,
  set: RuleSet,
  context?: ParseContext
): GameEvent[] {
  return lines.map((line) => parseLine(line, set, context))
}

/**
 * 统一补全：
 * - join/leave/spectator 从 `[Clan] Name` 里拆出 clan；
 * - self-join 的地图与服务器键来自上下文（日志行本身不含）；
 * - finish 的地图来自上下文。
 */
export function finalize(event: GameEvent, context?: ParseContext): GameEvent {
  if (event.kind === 'join' || event.kind === 'leave' || event.kind === 'spectator') {
    if (event.clan) {
      return event
    }
    const { clan, name } = splitClanAndName(event.name)
    if (!clan && name === event.name) {
      return event
    }
    return { ...event, clan, name }
  }

  if (event.kind === 'self-join') {
    const map = event.map || context?.lastMap || ''
    const serverKey = event.serverKey ?? context?.serverKey ?? null
    if (map === event.map && serverKey === event.serverKey) {
      return event
    }
    return { ...event, map, serverKey }
  }

  if (event.kind === 'finish' && event.map === null && context?.lastMap) {
    return { ...event, map: context.lastMap }
  }

  return event
}

/**
 * 有状态封装：跟踪当前地图，供 self-join / finish 补全。
 * 无 IO，纯内存；tail 回调里按批喂行即可。
 */
export class GameLogParser {
  private readonly set: RuleSet
  private lastMap: string | null = null
  private serverKey: string | null = null
  /**
   * 最近一次从日志里看到的「正在连接的服务器」。
   *
   * 与 serverKey 的区别：serverKey 是**外部注入**的（Presence 知道玩家在哪个服），
   * lastServer 是**日志自身**推出的（客户端写了 connecting to ...）。
   * 聊天落库需要后者——采集管线独立于 Presence 运行，没有外部注入可用。
   */
  private lastServer: string | null = null

  constructor(clientVersion: string | null = null, opts: { ruleSet?: RuleSet } = {}) {
    this.set = opts.ruleSet ?? pickRuleSet(clientVersion)
  }

  get ruleSetVersion(): string {
    return this.set.version
  }

  get currentMap(): string | null {
    return this.lastMap
  }

  setServerKey(serverKey: string | null): void {
    this.serverKey = serverKey ? String(serverKey).trim() || null : null
  }

  /** 日志自身推出的当前服务器 key（来自 connecting to / server: 行），可为 null。 */
  get currentServerKey(): string | null {
    return this.lastServer
  }

  parse(line: string): GameEvent {
    // lastMap 必须在解析这一行时就是"本行之前"的地图，所以先取值再更新。
    const event = parseLine(line, this.set, {
      lastMap: this.lastMap,
      serverKey: this.serverKey
    })
    if (event.kind === 'map-change') {
      this.lastMap = event.map
    }
    // 服务器切换是「跨行状态」，必须在每次 parse 时更新，不能只依赖调用方显式 set。
    const discovered = extractServerKey(line)
    if (discovered) {
      this.lastServer = discovered
    }
    return event
  }

  parseAll(lines: ReadonlyArray<string>): GameEvent[] {
    return lines.map((line) => this.parse(line))
  }
}
