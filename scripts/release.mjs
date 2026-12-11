#!/usr/bin/env node
/**
 * 生成 GitHub Release 发布摘要 latest.json。
 *
 * 用法：
 *   node scripts/release.mjs            # 读取 release/ 目录并写出 release/latest.json
 *   node scripts/release.mjs --dir=xxx  # 指定产物目录
 *
 * 该文件会随 GitHub Release 一起上传，客户端也直接读取 Release 的 assets，
 * 因此 latest.json 主要用于人工核对版本号、体积与 SHA256。
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

const args = process.argv.slice(2)
const dirArg = args.find((arg) => arg.startsWith('--dir='))
const targetDir = path.resolve(dirArg ? dirArg.slice('--dir='.length) : 'release')
const repoRoot = path.resolve(import.meta.dirname, '..')

async function readVersion() {
  try {
    return (await readFile(path.join(repoRoot, 'Version'), 'utf8')).trim()
  } catch {
    const pkg = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'))
    return pkg.version
  }
}

async function sha256(filePath) {
  const hash = createHash('sha256')
  await new Promise((resolve, reject) => {
    createReadStream(filePath)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', resolve)
      .on('error', reject)
  })
  return hash.digest('hex')
}

async function main() {
  const version = await readVersion()
  let entries
  try {
    entries = await readdir(targetDir)
  } catch {
    console.error(`[release] 产物目录不存在：${targetDir}`)
    console.error('[release] 请先运行 npm run electron:build')
    process.exit(1)
  }

  const assets = []
  for (const name of entries) {
    if (!/\.(exe|zip|7z|blockmap)$/i.test(name)) {
      continue
    }
    const fullPath = path.join(targetDir, name)
    const info = await stat(fullPath)
    if (!info.isFile()) {
      continue
    }
    assets.push({
      name,
      size: info.size,
      kind: /portable/i.test(name) ? 'portable' : /setup/i.test(name) ? 'nsis' : 'other',
      sha256: await sha256(fullPath)
    })
  }

  if (assets.length === 0) {
    console.error(`[release] 未在 ${targetDir} 找到安装包产物`)
    process.exit(1)
  }

  const payload = {
    version,
    tag: `v${version}`,
    generatedAt: new Date().toISOString(),
    assets
  }

  const outPath = path.join(targetDir, 'latest.json')
  await writeFile(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  console.log(`[release] 已生成 ${outPath}`)
  for (const asset of assets) {
    console.log(`  - ${asset.name} (${asset.kind}, ${(asset.size / 1024 / 1024).toFixed(1)} MB)`)
  }
  console.log(`[release] 下一步：git tag v${version} && git push origin v${version}`)
  console.log(`[release] 在 GitHub Release 中同时上传 -setup.exe 与 -portable.exe`)
}

main().catch((error) => {
  console.error('[release] 生成失败：', error)
  process.exit(1)
})
