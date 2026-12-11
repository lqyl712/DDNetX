// 版本一致性门禁
//
// 规则：package.json 的 version 是应用版本的**唯一真源**。
// 源码里不允许再出现硬编码的应用版本号（例如过期的兜底值 '1.0.5'），
// 因为发版时极易漏改 —— 一旦漏改，用户会在界面上看到旧版本号，
// 自动更新也可能拿错误的「当前版本」去比对。
//
// 允许的例外：
//   1. 注释里的示例文本（块注释行、行注释内容会被剥离）
//   2. 行尾标注 `// check-version:ignore` 的代码行（用于第三方协议版本号等）
//
// 用法：node ./scripts/check-version.mjs
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
const currentVersion = String(pkg.version ?? '')

const SCAN_ROOTS = ['src', 'src-electron', 'shared', 'scripts']
const SCAN_EXT = /\.(ts|vue|mjs|cjs|js)$/
const SKIP_DIRS = new Set(['node_modules', 'out', 'release', 'release-build', '.cache', 'dist'])
// 注意两点：
// 1. 不能要求引号紧贴版本号。早期版本用 /(['"])(\d+\.\d+\.\d+)\1/ ，
//    会漏掉 'DDNetX-Updater/1.0.5' 这类「版本号嵌在更长字符串里」的写法。
// 2. 前后必须排除数字与点，否则 'ping 127.0.0.1' 这类 IP 会被误判成版本。
const VERSION_LITERAL = /(?<![\d.])\d+\.\d+\.\d+(?![\d.])/g
const IGNORE_MARK = 'check-version:ignore'
// 允许作为「未知」哨兵存在的版本号。这类值不伪装成真实版本，
// 因此不会随发版过期，无需同步修改。
const ALLOWED_SENTINELS = new Set(['0.0.0'])

if (!/^\d+\.\d+\.\d+$/.test(currentVersion)) {
  console.error(`[check-version] package.json 的 version 非法：${currentVersion}`)
  process.exit(1)
}

/**
 * 剥离注释后的代码行，返回 null 表示该行应整体跳过。
 * 块注释行（以 * 或 /* 开头）与纯注释行不参与检查，
 * 避免 contracts.ts 里「如 "1.0.6"」这类文档示例被误报。
 */
function stripComments(line) {
  const trimmed = line.trim()
  if (trimmed.startsWith('*') || trimmed.startsWith('/*') || trimmed.startsWith('//')) {
    return null
  }
  const commentIndex = line.indexOf('//')
  return commentIndex === -1 ? line : line.slice(0, commentIndex)
}

function walk(dir, collected) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const info = statSync(full)
    if (info.isDirectory()) {
      if (!SKIP_DIRS.has(entry)) walk(full, collected)
    } else if (SCAN_EXT.test(entry)) {
      collected.push(full)
    }
  }
}

const files = []
for (const root of SCAN_ROOTS) {
  const abs = join(repoRoot, root)
  try {
    walk(abs, files)
  } catch {
    // 目录不存在时跳过
  }
}

const violations = []
for (const file of files) {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/)
  lines.forEach((rawLine, index) => {
    if (rawLine.includes(IGNORE_MARK)) return
    const code = stripComments(rawLine)
    if (code === null) return
    VERSION_LITERAL.lastIndex = 0
    let match
    while ((match = VERSION_LITERAL.exec(code)) !== null) {
      const found = match[0]
      if (found === currentVersion || ALLOWED_SENTINELS.has(found)) continue
      violations.push({
        file: relative(repoRoot, file).replace(/\\/g, '/'),
        line: index + 1,
        found,
        text: rawLine.trim().slice(0, 80)
      })
    }
  })
}

if (violations.length > 0) {
  console.error(
    `[check-version] 发现 ${violations.length} 处与 package.json (${currentVersion}) 不一致的硬编码版本号：`
  )
  for (const item of violations) {
    console.error(`  ${item.file}:${item.line}  找到 ${item.found}`)
    console.error(`    ${item.text}`)
  }
  console.error('')
  console.error('版本号应只维护在 package.json；运行时请用 app.getVersion()，')
  console.error('UI 兜底请用占位符（如 \'—\'）而非具体版本号。')
  process.exit(1)
}

console.log(
  `[check-version] 通过，共检查 ${files.length} 个文件，版本 ${currentVersion} 无散落硬编码。`
)
