/**
 * 架构守卫测试。
 *
 * 这里检查的是「约束」而不是「行为」——它们不会因为重构而变红，
 * 只会在有人破坏分层时变红。加这层的直接动机：
 *
 *   1. 渲染进程曾经出现过绕过 preload 直连网络/文件的写法；
 *   2. IPC 通道字符串曾经被硬编码在调用点，改契约时漏改；
 *   3. 依赖归属曾经混乱，导致打包产物里塞满主进程根本用不到的渲染依赖。
 *
 * 这些错误都不会让单元测试变红，只会在用户机器上出问题，
 * 所以必须用静态扫描兜住。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = resolve(__dirname, '../..')
const rendererRoot = join(repoRoot, 'src')
const backendRoot = join(repoRoot, 'src-electron')

const SKIP_DIRS = new Set(['node_modules', 'out', 'release', 'coverage', '.cache', 'dist'])

/** 收集某目录下所有源码文件（跳过构建产物与依赖）。 */
function collectSourceFiles(root: string, extensions: readonly string[]): string[] {
  const collected: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      if (SKIP_DIRS.has(entry)) {
        continue
      }
      const full = join(dir, entry)
      const stats = statSync(full)
      if (stats.isDirectory()) {
        walk(full)
        continue
      }
      if (extensions.some((ext) => entry.endsWith(ext))) {
        collected.push(full)
      }
    }
  }
  walk(root)
  return collected
}

function readSource(file: string): string {
  return readFileSync(file, 'utf8')
}

describe('渲染进程边界', () => {
  const files = collectSourceFiles(rendererRoot, ['.ts', '.vue'])

  it('存在待检查的渲染进程源码', () => {
    expect(files.length).toBeGreaterThan(20)
  })

  it('不直接使用 fetch / XMLHttpRequest / WebSocket / EventSource', () => {
    // 受控例外：tee-canvas 只用 new Image() 加载 CSP 白名单内的皮肤图，
    // 那不是 fetch，不在本条约束范围内。
    const forbidden = [
      /\bnew\s+XMLHttpRequest\b/,
      /\bnew\s+WebSocket\b/,
      /\bnew\s+EventSource\b/,
      /(?<![.\w])fetch\s*\(/
    ]
    const violations: string[] = []
    for (const file of files) {
      const text = readSource(file)
      for (const pattern of forbidden) {
        if (pattern.test(text)) {
          violations.push(relative(repoRoot, file) + ' 命中 ' + String(pattern))
        }
      }
    }
    expect(violations).toEqual([])
  })

  it('不直接访问文件系统或子进程', () => {
    const forbidden = [/from\s+['"]node:fs/, /from\s+['"]node:child_process/, /require\(\s*['"]fs['"]\s*\)/]
    const violations: string[] = []
    for (const file of files) {
      const text = readSource(file)
      for (const pattern of forbidden) {
        if (pattern.test(text)) {
          violations.push(relative(repoRoot, file) + ' 命中 ' + String(pattern))
        }
      }
    }
    expect(violations).toEqual([])
  })

  it('不直接引用 ipcRenderer（必须走 preload 暴露的 window.ddnetx）', () => {
    const violations: string[] = []
    for (const file of files) {
      const text = readSource(file)
      if (text.includes('ipcRenderer')) {
        violations.push(relative(repoRoot, file))
      }
    }
    expect(violations).toEqual([])
  })

  it('不硬编码 IPC 通道字符串（必须引用 IPC 常量）', () => {
    // 只匹配真实的 IPC 命名空间前缀。渲染进程里其他形如 'a:b' 的字符串
    // 是 localStorage key（'ddnetx:xxx'）或文档占位符（'host:port'），
    // 不属于 IPC 通道，不能误报。
    const namespaces = [
      'app',
      'settings',
      'watchlist',
      'data',
      'presence',
      'history',
      'chat',
      'game-log',
      'notifications',
      'player-index',
      'updater',
      'diagnostics',
      'event'
    ]
    const pattern = new RegExp("['\"`](" + namespaces.join('|') + "):[a-z][a-z-]*['\"`]", 'g')
    const violations: string[] = []
    for (const file of files) {
      const matches = readSource(file).match(pattern)
      if (matches) {
        violations.push(relative(repoRoot, file) + ': ' + matches.join(', '))
      }
    }
    expect(violations).toEqual([])
  })
})

describe('主进程边界', () => {
  it('主进程不引用渲染框架（vue / pinia / vue-router / vue-i18n / reka-ui / lucide）', () => {
    const files = collectSourceFiles(backendRoot, ['.ts'])
    const pattern =
      /from\s+['"](vue|vue-router|vue-i18n|pinia|reka-ui|lucide-vue-next|@tanstack\/vue-virtual)['"]/
    const violations: string[] = []
    for (const file of files) {
      if (pattern.test(readSource(file))) {
        violations.push(relative(repoRoot, file))
      }
    }
    expect(violations).toEqual([])
  })

  it('主进程不使用无条件的 no-sandbox 开关', () => {
    const mainSource = readSource(join(backendRoot, 'main.ts'))
    const sourceLines = mainSource.split('\n')
    const offenders: string[] = []
    sourceLines.forEach((line, index) => {
      if (!line.includes("appendSwitch('no-sandbox')") && !line.includes('appendSwitch("no-sandbox")')) {
        return
      }
      const window = sourceLines.slice(Math.max(0, index - 6), index).join('\n')
      if (!window.includes('DDNETX_DISABLE_SANDBOX')) {
        offenders.push('main.ts:' + String(index + 1))
      }
    })
    expect(offenders).toEqual([])
  })
})
