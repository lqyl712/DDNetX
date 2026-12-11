import path from 'node:path'

/**
 * 路径去重（保留首次出现的原始写法）。
 *
 * 用途：崩溃日志要同时写到多个候选目录（userData / temp / exe 同级 / cwd），
 * 但这些目录在开发态与部分安装形态下经常**是同一个**，于是同一个文件被写两遍，
 * boot.log 里出现两行一模一样的内容——排查时看起来像「启动了两次」，制造误导。
 *
 * 归一化：path.resolve 消掉相对段与大小写差异；Windows 文件系统大小写不敏感，
 * 因此额外 toLowerCase。保留原始写法是为了写文件时路径依然可读。
 */
export function dedupePaths(paths: readonly string[], platform: NodeJS.Platform = process.platform): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of paths) {
    let key: string
    try {
      key = path.resolve(value)
      if (platform === 'win32') {
        key = key.toLowerCase()
      }
    } catch {
      key = value
    }
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    result.push(value)
  }
  return result
}
