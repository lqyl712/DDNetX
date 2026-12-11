import path from 'node:path'

/**
 * target 是否位于 root 目录内（含 root 本身）。
 *
 * 用途：给「渲染进程可以指定写入路径」的 IPC 加白名单边界。
 * 只看字符串前缀是不够的（`/data` 会错误匹配 `/data-evil`），必须用 path.relative
 * 判断真实层级；Windows 路径大小写不敏感，比较前统一小写。
 *
 * 注意：这是**路径字符串**层面的判断，不解析符号链接。调用点（诊断包导出）
 * 的威胁模型是「渲染进程传任意字符串」，不是「本地攻击者预置软链接」，
 * 因此不做 realpath（那会引入 TOCTOU 且要求目标已存在）。
 */
export function isInsideDirectory(
  target: string,
  root: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const normalize = (value: string): string => {
    const resolved = path.resolve(value)
    return platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  const normalizedTarget = normalize(target)
  const normalizedRoot = normalize(root)
  if (normalizedTarget === normalizedRoot) {
    return true
  }
  const relative = path.relative(normalizedRoot, normalizedTarget)
  // 空串 = 同一目录；以 .. 开头或绝对路径 = 越界。
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}
