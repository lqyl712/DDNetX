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

/**
 * 判断产物类型。
 *
 * 三类产物面向不同用户，命名必须能一眼区分，否则用户会下错：
 *   - setup.exe    安装版：写注册表、建快捷方式、可卸载
 *   - portable.exe 便携版：单文件自解压，双击即用但每次启动要解压
 *   - win64.zip    免安装绿色版：解压即用、启动最快，适合放 U 盘
 */
function classifyAsset(name) {
  if (/-win64\.zip$/i.test(name)) {
    return 'zip'
  }
  if (/-portable\.exe$/i.test(name)) {
    return 'portable'
  }
  if (/-setup\.exe$/i.test(name)) {
    return 'nsis'
  }
  if (/\.blockmap$/i.test(name)) {
    return 'blockmap'
  }
  return 'other'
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

  // 只收**当前版本**的产物。
  //
  // 为什么不收全部：release/ 目录在本地会累积历史产物（1.1.0 的包没删，1.2.1 的包又进来），
  // 而 GitHub Release 步骤用的是 fail_on_unmatched_files: true —— 清单里混进旧版本
  // 文件名，就与 upload-artifact 实际产出的文件对不上，工作流会直接红。
  // 按版本过滤后，清单与本次构建产物严格一一对应。
  const versionTag = `-${version}-`
  const assets = []
  for (const name of entries) {
    if (!/\.(exe|zip|7z|blockmap)$/i.test(name)) {
      continue
    }
    if (!name.includes(versionTag)) {
      console.log(`[release] 跳过非当前版本产物：${name}`)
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
      kind: classifyAsset(name),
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
  console.log('[release] Release 需要上传三类产物：')
  console.log('  -setup.exe   安装版（开始菜单/桌面快捷方式，可卸载）')
  console.log('  -portable.exe 便携版单文件（双击即用，启动稍慢）')
  console.log('  -win64.zip    免安装绿色版压缩包（解压即用，启动最快）')
}

main().catch((error) => {
  console.error('[release] 生成失败：', error)
  process.exit(1)
})