/**
 * 日志文本规范化：颜色码、名字、clan、完成时间、系统标识。
 *
 * 纯函数，无 IO。解析层只做"把一行变干净"，不做语义归一
 * （大小写、别名合并属于 M2 的 event-merge）。
 */

/** ANSI 颜色码：ESC[0m、ESC[1;31m、ESC[42m。用 String.fromCharCode 构造避免源码里出现控制字符。 */
const ANSI_PATTERN = new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g')

/** 名字长度上限：防止畸形行把整行当成名字。 */
export const MAX_NAME_LENGTH = 64

/**
 * 服务器系统提示的固定前缀。
 *
 * 真实日志（本机 ddnet.log 141 行）里 chat/server 的每条系统提示都是
 * `*** ` 开头——**恰好三个星号 + 一个空格**，不是 1~3 个星号的容错集合：
 *   *** 'MoShui' entered and joined the game
 *   *** 'MoShui' has left the game (Timeout Protection used)
 *   *** You are now in a solo part
 * 按真实形态精确匹配，避免把真的以 `* ` 开头的聊天正文误剥。
 */
const STARS_PREFIX = /^\*{3}\s?/

/** 去掉 ANSI 颜色码、trim、限长 64。 */
export function sanitizeName(input: string): string {
  const stripped = String(input ?? '').replace(ANSI_PATTERN, '')
  const trimmed = stripped.trim()
  return trimmed.length <= MAX_NAME_LENGTH
    ? trimmed
    : trimmed.slice(0, MAX_NAME_LENGTH)
}

/** 去掉开头的 `*** `（1~3 个星号 + 空白），只剥一次。 */
export function stripStarsPrefix(input: string): string {
  return String(input ?? '').replace(STARS_PREFIX, '')
}

/**
 * 拆分 `[Clan] Name` 形式的展示名。
 * 无 clan 前缀 → clan 为空串；只有 `[Clan]` 而无名字 → 整串当名字，不当 clan。
 */
export function splitClanAndName(display: string): { clan: string; name: string } {
  const cleaned = sanitizeName(display)
  const match = /^\[([^\]]{0,32})\]\s*(.+)$/.exec(cleaned)
  if (!match) {
    return { clan: '', name: cleaned }
  }
  const clan = sanitizeName(match[1])
  const name = sanitizeName(match[2])
  if (!name) {
    return { clan: '', name: cleaned }
  }
  return { clan, name }
}

/**
 * 把 `1:23.456` / `0:45.12` / `1:02:03.4` / 欧洲逗号写法解析成毫秒。
 *
 * 支持 1–3 段（秒 / 分:秒 / 时:分:秒），小数只允许出现在最后一段。
 * 任何非法输入返回 null —— 解析层宁可产出 unknown，也不塞一个假 0 进去。
 */
export function parseFinishTime(input: string): number | null {
  const text = String(input ?? '').trim()
  if (!text) {
    return null
  }
  if (!/^[0-9]+(?:[,.:][0-9]+)*$/.test(text)) {
    return null
  }

  const segments = text.split(':')
  if (segments.length === 0 || segments.length > 3) {
    return null
  }

  const lastIndex = segments.length - 1
  const last = /^([0-9]+)(?:[,.](\d+))?$/.exec(segments[lastIndex])
  if (!last) {
    return null
  }

  let fractionMs = 0
  if (last[2]) {
    // 1 位 = 百毫秒，3 位以上截断到毫秒。
    fractionMs = Number((last[2] + '000').slice(0, 3))
  }

  let totalSeconds = Number(last[1])
  let scale = 60
  for (let i = lastIndex - 1; i >= 0; i -= 1) {
    if (!/^[0-9]+$/.test(segments[i])) {
      return null
    }
    totalSeconds += Number(segments[i]) * scale
    scale *= 60
  }

  if (!Number.isFinite(totalSeconds) || !Number.isFinite(fractionMs)) {
    return null
  }
  return totalSeconds * 1000 + fractionMs
}

/**
 * system 标识 → 分派用的标准频道名（小写）。
 *
 * DDNet 客户端实际写法是 `chat/all`、`chat/team` 这些；但不同版本/服务器可能写成
 * `chat/allteam`、`game/chat`(老式) 之类，因此这里做一次宽松归一：
 * 把斜杠与下划线统一成 `/`，去掉前后空白与首尾斜杠，其余原样保留。
 */
export function normalizeSystem(input: string): string {
  return String(input ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^\/+|\/+$/g, '')
}

/**
 * `YYYY-MM-DD` + `HH:MM:SS` → 规范 ISO8601（本地时区无关的纯字符串比较用）。
 *
 * 真实日志的日期分隔符是连字符；斜杠形态作为兼容分支一并接受。
 * 解析失败返回 null，由调用方用 created_at 兜底 —— 不编造时间戳。
 */
export function toIsoTimestamp(date: string, time: string): string | null {
  const dateMatch = /^(\d{4})[-/](\d{2})[-/](\d{2})$/.exec(String(date ?? '').trim())
  const timeMatch = /^(\d{2}):(\d{2}):(\d{2})$/.exec(String(time ?? '').trim())
  if (!dateMatch || !timeMatch) {
    return null
  }
  const year = Number(dateMatch[1])
  const month = Number(dateMatch[2])
  const day = Number(dateMatch[3])
  const hour = Number(timeMatch[1])
  const minute = Number(timeMatch[2])
  const second = Number(timeMatch[3])
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null
  }
  // 本地时区解释：DDNet 日志写的是本机时钟，按本地时间还原才不会整体偏移。
  const value = new Date(year, month - 1, day, hour, minute, second, 0)
  if (Number.isNaN(value.getTime())) {
    return null
  }
  // 反查，挡掉 02/30 这类会被 Date 静默溢出的日期。
  if (
    value.getFullYear() !== year ||
    value.getMonth() !== month - 1 ||
    value.getDate() !== day
  ) {
    return null
  }
  return value.toISOString()
}
