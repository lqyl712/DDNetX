import { readFile, readdir } from 'node:fs/promises'
import { extname, join, relative } from 'node:path'
import process from 'node:process'

const root = process.cwd()
const ignored = new Set([
  '.cache',
  '.git',
  'coverage',
  'dist',
  'node_modules',
  'out',
  'output',
  'output-new',
  'release',
  'test-results'
])
const sourceExtensions = new Set([
  '.css',
  '.html',
  '.js',
  '.json',
  '.mjs',
  '.svelte',
  '.ts',
  '.tsx',
  '.vue',
  '.yaml',
  '.yml'
])
const escapedUnicode = /\\u[0-9a-fA-F]{4}/

const files = []

async function collect(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  for (const entry of entries) {
    if (ignored.has(entry.name)) continue
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      await collect(path)
    } else if (sourceExtensions.has(extname(entry.name))) {
      files.push(path)
    }
  }
}

await collect(root)

const unicodeFailures = []
const bomFailures = []
for (const file of files) {
  const content = await readFile(file, 'utf8')
  if (escapedUnicode.test(content)) {
    unicodeFailures.push(relative(root, file))
  }
  // Node 以 utf8 读取时不会剥离 BOM，文件若带 BOM 则首字符为 U+FEFF。
  if (content.charCodeAt(0) === 0xfeff) {
    bomFailures.push(relative(root, file))
  }
}

if (unicodeFailures.length > 0) {
  console.error('发现 Unicode 转义中文文本（P1）：')
  for (const file of unicodeFailures) console.error(`- ${file}`)
}

if (bomFailures.length > 0) {
  console.error('发现 UTF-8 BOM（P1，字节 EF BB BF）：')
  for (const file of bomFailures) console.error(`- ${file}`)
}

if (unicodeFailures.length > 0 || bomFailures.length > 0) {
  process.exitCode = 1
} else {
  console.log(`Unicode 检查通过，共检查 ${files.length} 个源码文件。`)
}
