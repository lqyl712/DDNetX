#!/usr/bin/env node
/**
 * 为 DDNet 启用日志输出（幂等、可回滚）
 *
 * 用法：
 *   node scripts/enable-ddnet-log.mjs            # 启用
 *   node scripts/enable-ddnet-log.mjs --revert   # 回滚到最近一次备份
 *   node scripts/enable-ddnet-log.mjs --check    # 只检查当前状态
 *
 * 为什么需要这个脚本：DDNet 的 logfile 默认是空串，客户端根本不写日志。
 * 没有日志，好友动态/聊天解析全部空转。
 *
 * 安全性：改动前自动备份，只追加三行，不改动任何现有配置。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const APP_DATA = process.env.APPDATA
const DDNET_DIR = APP_DATA ? path.join(APP_DATA, 'DDNet') : null
const CFG = DDNET_DIR ? path.join(DDNET_DIR, 'settings_ddnet.cfg') : null
const LOG_DIR = DDNET_DIR ? path.join(DDNET_DIR, 'ddnet-logs') : null

const MARKER = '// DDNetX:'
const BLOCK = [
  '',
  MARKER + ' 启用日志供实时好友/聊天解析（删除本块即关闭）',
  'logfile "ddnet-logs/ddnet.log"',
  'logappend 1',
  'loglevel 0'
].join('\n')

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function checkState(text) {
  const hasLogfile = /^logfile\s+".+"/m.test(text)
  const hasAppend = /^logappend\s+1/m.test(text)
  const hasLevel = /^loglevel\s+0/m.test(text)
  return { hasLogfile, hasAppend, hasLevel, ok: hasLogfile && hasAppend && hasLevel }
}

function main() {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--check')
  const revert = args.includes('--revert')

  if (!CFG || !existsSync(CFG)) {
    console.error('找不到 DDNet 配置：' + (CFG || '(APPDATA 未设置)'))
    process.exitCode = 1
    return
  }

  const text = readFileSync(CFG, 'utf8')
  const state = checkState(text)

  if (revert) {
    const backups = readdirSync(DDNET_DIR)
      .filter((f) => f.startsWith('settings_ddnet.cfg.ddnetx-backup-'))
      .sort()
    if (backups.length === 0) {
      console.error('没有可回滚的备份。')
      process.exitCode = 1
      return
    }
    const latest = path.join(DDNET_DIR, backups[backups.length - 1])
    copyFileSync(latest, CFG)
    console.log('已回滚到：' + latest)
    return
  }

  console.log('配置文件：' + CFG)
  console.log('当前状态：logfile=' + state.hasLogfile + ' logappend=' + state.hasAppend + ' loglevel0=' + state.hasLevel)

  if (dryRun) {
    console.log(state.ok ? '✅ 已启用，无需改动。' : '⚠️ 未启用。')
    return
  }

  if (state.ok) {
    console.log('✅ 已启用，无需改动。')
    ensureLogDir()
    return
  }

  const backup = CFG + '.ddnetx-backup-' + timestamp()
  copyFileSync(CFG, backup)
  console.log('已备份：' + backup)

  // DDNet 会在退出时按字母序重写 cfg，可能把 logfile 挪到别处并保留我们的块。
  // 若块外已有等价配置（值相同），只需补缺失的 logappend/loglevel，不重复写 logfile。
  const outsideLogfile = text
    .split('\n')
    .filter((l) => !l.trim().startsWith(MARKER))
    .some((l) => /^logfile\s+"ddnet-logs\/ddnet\.log"\s*$/.test(l.trim()))

  // outsideLogfile 时不能把 logfile 指令写进去（会和用户已有配置打架）。
  const block = outsideLogfile
    ? BLOCK.split('\n')
        .filter((line) => !/^logfile\s/.test(line.trim()))
        .join('\n')
    : BLOCK

  // 幂等：已存在 DDNetX 块就替换，否则追加
  let next = text
  if (text.includes(MARKER)) {
    const lines = text.split('\n')
    const filtered = []
    let skipping = false
    for (const line of lines) {
      if (line.trim().startsWith(MARKER)) {
        skipping = true
        continue
      }
      if (skipping) {
        if (/^log(file|append|level)\b/.test(line.trim())) continue
        skipping = false
      }
      filtered.push(line)
    }
    next = filtered.join('\n').replace(/\n+$/, '\n') + block + '\n'
  } else {
    next = text.replace(/\n*$/, '\n') + block + '\n'
  }

  writeFileSync(CFG, next, 'utf8')
  ensureLogDir()

  const after = checkState(readFileSync(CFG, 'utf8'))
  console.log('写入完成：logfile=' + after.hasLogfile + ' logappend=' + after.hasAppend + ' loglevel0=' + after.hasLevel)
  console.log('')
  console.log('⚠️ 需要**完全退出并重启 DDNet** 才会生效（cfg 只在启动时读取）。')
  console.log('   重启后日志会写到：' + LOG_DIR + path.sep + 'ddnet.log')
}

function ensureLogDir() {
  if (LOG_DIR && !existsSync(LOG_DIR)) {
    mkdirSync(LOG_DIR, { recursive: true })
    console.log('已创建日志目录：' + LOG_DIR)
  }
}

main()
