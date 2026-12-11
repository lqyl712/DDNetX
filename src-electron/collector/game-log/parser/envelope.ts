/**
 * DDNet 日志外壳解析。
 *
 * 格式来源：DDNet 源码 src/base/log.cpp:104
 *   str_format(Msg.m_aLine, sizeof(Msg.m_aLine), "%s %c %s: ", Msg.m_aTimestamp, "EWIDT"[level], Msg.m_aSystem);
 *
 * 于是每一行都是「三段外壳 + 内容」：
 *   2026-12-08 20:37:35 I chat/server: *** 'MoShui' entered and joined the game
 *   └─ 时间戳 ────────┘ │ └ system ──┘ └─ 内容 ────────────────────────┘
 *                       └ 级别（E/W/I/D/T）
 *
 * 关键结论：时间戳、级别、system 都不是内容的一部分。旧的
 * `^(.{1,64}?):\s+(.+)$` 会把 "2026-12-08 20:37:35 I chat/server" 当成玩家名，
 * 因此解析必须先剥外壳，再按 system 分派。
 *
 * **时间戳分隔符已用真实日志校准**：本机
 * %APPDATA%/DDNet/ddnet-logs/ddnet.log 的 141 行样本全部是 `YYYY-MM-DD HH:MM:SS`
 * （连字符），不是斜杠。斜杠形态保留为兼容分支——不同 str_timestamp_format
 * 变体确实存在，代价只是正则多一个字符类。
 *
 * 解析不出外壳 → 返回 null，由上层落 unknown 并保留原文用于校准。
 */

/** 级别字符表：与 log.cpp 里的 "EWIDT" 顺序一致。 */
export type LogLevel = 'E' | 'W' | 'I' | 'D' | 'T'

export interface LogEnvelope {
  /** 完整时间戳，如 "2026-12-08 20:37:35"。 */
  timestamp: string
  /** 日期部分 "2026-12-08"。 */
  date: string
  /** 时间部分 "20:37:35"。 */
  time: string
  /** 级别字符。 */
  level: LogLevel
  /** system 标识：chat/all、chat/team、chat/whisper、chat/server、chat/client、broadcast、motd… */
  system: string
  /** 外壳之后的所有内容（可能为空串）。 */
  content: string
  /**
   * `date + ' ' + time`，即游戏本地时钟的可排序字符串。
   *
   * 与 timestamp 同值但语义不同：timestamp 是外壳原文，at 是导出给事件的排序键，
   * 上层（chat_messages、保留期清理）只认这一个字段。
   */
  at: string
}

/**
 * 外壳正则。
 *
 * - 行首锚定；
 * - 日期同时接受 `-` 与 `/` 分隔（真实样本是 `-`）；
 * - 日期与时间之间允许任意空白（空格/制表符）；
 * - system 允许 `chat/all` 这种带斜杠的形态；
 * - 冒号后只吃**一个**可选空格，其余全部归 content（内容开头的空格可能有意义）。
 */
export const ENVELOPE_PATTERN =
  /^(\d{4}[-/]\d{2}[-/]\d{2})\s+(\d{2}:\d{2}:\d{2})\s+([EWIDT])\s+([A-Za-z][\w/]*):\s?(.*)$/

export function parseEnvelope(line: string): LogEnvelope | null {
  const raw = typeof line === 'string' ? line : String(line ?? '')
  if (!raw) {
    return null
  }
  // 尾部 \r 来自 CRLF 文件；不剥掉会让 content 带上回车，影响后续 === 比较。
  const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw
  const match = ENVELOPE_PATTERN.exec(text)
  if (!match) {
    return null
  }

  const date = match[1]
  const time = match[2]

  return {
    timestamp: `${date} ${time}`,
    date,
    time,
    level: match[3] as LogLevel,
    system: match[4],
    content: match[5] ?? '',
    at: `${date} ${time}`
  }
}
