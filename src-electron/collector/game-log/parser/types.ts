/**
 * 日志解析的类型契约。
 *
 * 与 architecture-v2 §A.3 的 GameEvent 对齐，但按 M0 规格补上了 `raw`：
 * 解析层只负责把一行文本变成结构化事实，身份合并（AliasKey / serverKey）
 * 留给 M2 的 event-merge，所以这里保留玩家名与原始行。
 *
 * v22 起每个事件还带 `at`（外壳时间戳 `YYYY/MM/DD HH:MM:SS`）：
 * 排序、保留期清理、聊天落库都靠它，不能等落库时再猜。
 */

/**
 * 聊天频道。
 *
 * server / client 是 v22 新增：DDNet 的 chat/server 里既有服务器系统提示，
 * 也有以服务器名义发出的消息，对外都归到这两个频道而不是丢掉。
 */
export type ChatChannel = 'all' | 'team' | 'whisper' | 'server' | 'client'

/** 所有事件共有的字段。 */
export interface EventBase {
  /** 外壳时间戳；无法解析外壳来的事件（unknown）没有该字段。 */
  at?: string
  /** 原始整行（含外壳），落盘校准用。 */
  raw: string
}

/**
 * 私聊方向。
 *
 * DDNet 的 chat/whisper 在名字前带一个箭头（U+2192 / U+2190）：
 *   → MoShui: 1   —— 我发给 MoShui（out），冒号前是**接收者**
 *   ← MoShui: 1   —— MoShui 发给我（in），冒号前是**发送者**
 * 只有 whisper 有方向；其它频道的正文里出现箭头是玩家自己打的字，不能当方向。
 */
export type ChatDirection = 'in' | 'out'

export type GameEvent =
  | ({ kind: 'join'; name: string; clan: string } & EventBase)
  | ({ kind: 'leave'; name: string; clan: string } & EventBase)
  /**
   * 观战：`'NAME' joined the spectators`。
   *
   * 这是 M0-9 规格 union 之外的**一处新增**，因为二选一都有语义损失：
   * 归为 leave 会把还在服务器里观战的人误判离线；归为 join 又会把人算成玩家。
   * 单独一类让 M2 的 event-merge 自行决定（presence 应视为"在线但不游戏"）。
   */
  | ({ kind: 'spectator'; name: string; clan: string } & EventBase)
  | ({ kind: 'chat'; name: string; text: string; channel: ChatChannel; direction?: ChatDirection } & EventBase)
  | ({ kind: 'finish'; name: string; map: string | null; timeMs: number } & EventBase)
  | ({ kind: 'map-change'; map: string } & EventBase)
  | ({ kind: 'self-join'; serverKey: string | null; map: string } & EventBase)
  | ({ kind: 'unknown'; raw: string } & EventBase)

export type GameEventKind = GameEvent['kind']

export interface LogRule {
  /** 规则 id（通常是事件 kind，便于诊断时统计命中率）。 */
  id: string
  /** 匹配用正则，必须自带行首/行尾锚点；输入是**剥掉外壳与 `*** ` 前缀之后**的内容。 */
  re: RegExp
  /** 由匹配结果构造事件；返回 null 表示本条规则放弃，继续尝试后续规则。 */
  build(m: RegExpMatchArray, content: string, raw: string): GameEvent | null
}

export interface RuleSet {
  /** 规则集版本，例如 'v22'；用于日志与解析失败上报。 */
  version: string
  rules: LogRule[]
  /**
   * `broadcast` 频道专用规则。
   *
   * 广播里会出现 `*** map changed to X`、`*** kill messages` 等大量与事件无关的通知，
   * 因此这里只放换图一类；命中不了就落 unknown，不会被宽松规则误吃成聊天或进服。
   */
  broadcastRules?: LogRule[]
}

/** 解析上下文：可选，用于跨行补全（self-join 的地图来自先前 map-change）。 */
export interface ParseContext {
  /** 最近一次已知地图，供 self-join 使用。 */
  lastMap?: string | null
  /** 当前服务器键（如 `1.2.3.4:8303`），来自 Presence 或 UI，日志本身不含。 */
  serverKey?: string | null
}
