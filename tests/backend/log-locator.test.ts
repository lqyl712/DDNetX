import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  EXCLUDED_LOG_BASENAME,
  locateLogFile,
  parseCfgLogfile
} from '../../src-electron/collector/game-log/locator'

const temps: string[] = []

/** 造一个临时根目录（%APPDATA%/DDNet 的替身）。 */
function makeAppData(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddnetx-locate-'))
  temps.push(dir)
  return dir
}

function write(file: string, content: string, mtimeSeconds?: number): string {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, 'utf8')
  if (typeof mtimeSeconds === 'number') {
    fs.utimesSync(file, mtimeSeconds, mtimeSeconds)
  }
  return file
}

afterEach(() => {
  while (temps.length > 0) {
    const dir = temps.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('parseCfgLogfile', () => {
  it('取带引号的绝对路径', () => {
    expect(parseCfgLogfile('logfile "C:\\\\logs\\\\ddnet.log"')).toBe('C:\\\\logs\\\\ddnet.log')
  })

  it('取不带引号的值', () => {
    expect(parseCfgLogfile('logfile ddnet.log')).toBe('ddnet.log')
  })

  it('忽略注释、空行与其它变量', () => {
    const text = [
      '# logfile "注释掉的.log"',
      'player_name "MoShui"',
      'logfile ""',
      'loglevel 0'
    ].join('\n')
    expect(parseCfgLogfile(text)).toBeNull()
  })

  it('值为空串时视为未开启', () => {
    expect(parseCfgLogfile('logfile ""')).toBeNull()
    expect(parseCfgLogfile('')).toBeNull()
    expect(parseCfgLogfile(undefined as unknown as string)).toBeNull()
  })

  it('兼容 CRLF 与前后空白', () => {
    expect(parseCfgLogfile('  logfile "a.log"  \r\nplayer_name "x"')).toBe('a.log')
  })

  it('多行时取第一条有效的 logfile', () => {
    expect(parseCfgLogfile('logfile "first.log"\nlogfile "second.log"')).toBe('first.log')
  })
})

describe('locateLogFile 优先级', () => {
  it('第 1 级：cfg 的 logfile 绝对路径优先于其它所有布局', () => {
    const appData = makeAppData()
    const explicit = write(path.join(appData, 'explicit', 'game.log'), 'x', 1_000)
    write(path.join(appData, 'ddnet-logs', 'newest.log'), 'y', 9_000)
    write(path.join(appData, 'root.log'), 'z', 9_500)
    write(
      path.join(appData, 'settings_ddnet.cfg'),
      'logfile "' + explicit.replace(/\\\\/g, '\\\\') + '"'
    )

    const result = locateLogFile({ appDataDir: appData })
    expect(result).toEqual({ found: true, path: explicit, source: 'cfg' })
  })

  it('第 1 级：相对路径按 appDataDir 解析', () => {
    const appData = makeAppData()
    const relative = write(path.join(appData, 'ddnet-logs', 'client.log'), 'x', 5_000)
    write(path.join(appData, 'settings_ddnet.cfg'), 'logfile "ddnet-logs/client.log"')

    expect(locateLogFile({ appDataDir: appData })).toEqual({
      found: true,
      path: relative,
      source: 'cfg'
    })
  })

  it('cfg 指向的文件不存在时继续往下兜底，不直接失败', () => {
    const appData = makeAppData()
    const fallback = write(path.join(appData, 'ddnet-logs', 'real.log'), 'x', 5_000)
    write(path.join(appData, 'settings_ddnet.cfg'), 'logfile "missing.log"')

    expect(locateLogFile({ appDataDir: appData })).toEqual({
      found: true,
      path: fallback,
      source: 'logs-dir'
    })
  })

  it('第 2 级：ddnet-logs/ 最新 .log 优先于 appData 根目录', () => {
    const appData = makeAppData()
    const newer = write(path.join(appData, 'ddnet-logs', 'b.log'), 'b', 8_000)
    write(path.join(appData, 'ddnet-logs', 'a.log'), 'a', 7_000)
    write(path.join(appData, 'root.log'), 'r', 9_000)

    expect(locateLogFile({ appDataDir: appData })).toEqual({
      found: true,
      path: newer,
      source: 'logs-dir'
    })
  })

  it('第 3 级：appData 根目录取最新 .log', () => {
    const appData = makeAppData()
    write(path.join(appData, 'old.log'), 'o', 1_000)
    const newest = write(path.join(appData, 'new.log'), 'n', 2_000)

    expect(locateLogFile({ appDataDir: appData })).toEqual({
      found: true,
      path: newest,
      source: 'appdata-glob'
    })
  })

  it('第 3 级排除 autoexec_server.log，即使它最新', () => {
    const appData = makeAppData()
    const client = write(path.join(appData, 'client.log'), 'c', 1_000)
    write(path.join(appData, EXCLUDED_LOG_BASENAME), 'server', 9_000)

    expect(locateLogFile({ appDataDir: appData })).toEqual({
      found: true,
      path: client,
      source: 'appdata-glob'
    })
  })

  it('只有 autoexec_server.log 时视为没找到', () => {
    const appData = makeAppData()
    write(path.join(appData, EXCLUDED_LOG_BASENAME), 'server', 9_000)

    const result = locateLogFile({ appDataDir: appData })
    expect(result.found).toBe(false)
  })

  it('ddnet-logs/ 里只有 autoexec_server.log 时继续往下兜底', () => {
    const appData = makeAppData()
    write(path.join(appData, 'ddnet-logs', EXCLUDED_LOG_BASENAME), 'server', 9_000)
    const client = write(path.join(appData, 'client.log'), 'c', 1_000)

    expect(locateLogFile({ appDataDir: appData })).toEqual({
      found: true,
      path: client,
      source: 'appdata-glob'
    })
  })

  it('第 4 级：安装目录（含其 ddnet-logs 子目录）', () => {
    const install = makeAppData()
    const installed = write(path.join(install, 'ddnet-logs', 'steam.log'), 's', 3_000)
    const appData = makeAppData()

    expect(locateLogFile({ appDataDir: appData, installDirs: [install] })).toEqual({
      found: true,
      path: installed,
      source: 'install-dir'
    })
  })

  it('安装目录之间取最新的一份', () => {
    const first = makeAppData()
    const second = makeAppData()
    write(path.join(first, 'ddnet-logs', 'a.log'), 'a', 2_000)
    const newest = write(path.join(second, 'b.log'), 'b', 6_000)

    expect(locateLogFile({ appDataDir: makeAppData(), installDirs: [first, second] })).toEqual({
      found: true,
      path: newest,
      source: 'install-dir'
    })
  })

  it('只认 .log 后缀', () => {
    const appData = makeAppData()
    write(path.join(appData, 'debug.txt'), 'x', 9_000)
    write(path.join(appData, 'notes.json'), 'x', 9_500)

    expect(locateLogFile({ appDataDir: appData }).found).toBe(false)
  })

  it('忽略子目录（不递归）', () => {
    const appData = makeAppData()
    write(path.join(appData, 'nested', 'deep.log'), 'd', 9_000)

    expect(locateLogFile({ appDataDir: appData }).found).toBe(false)
  })
})

describe('locateLogFile 失败原因', () => {
  it('cfg 存在但没有 logfile 值 → no-cfg-logfile', () => {
    const appData = makeAppData()
    write(path.join(appData, 'settings_ddnet.cfg'), 'player_name "MoShui"\nlogfile ""')

    expect(locateLogFile({ appDataDir: appData })).toEqual({
      found: false,
      reason: 'no-cfg-logfile'
    })
  })

  it('cfg 不存在且没有任何日志 → no-cfg-logfile', () => {
    const appData = makeAppData()
    expect(locateLogFile({ appDataDir: appData })).toEqual({
      found: false,
      reason: 'no-cfg-logfile'
    })
  })

  it('cfg 指定了 logfile 但文件缺失且兜底失败 → not-found', () => {
    const appData = makeAppData()
    write(path.join(appData, 'settings_ddnet.cfg'), 'logfile "gone.log"')

    expect(locateLogFile({ appDataDir: appData })).toEqual({
      found: false,
      reason: 'not-found'
    })
  })

  it('自定义 cfgPath 生效', () => {
    const appData = makeAppData()
    const customDir = makeAppData()
    const log = write(path.join(appData, 'from-custom-cfg.log'), 'x', 1_000)
    const cfg = write(path.join(customDir, 'settings_ddnet.cfg'), 'logfile "from-custom-cfg.log"')

    expect(locateLogFile({ appDataDir: appData, cfgPath: cfg })).toEqual({
      found: true,
      path: log,
      source: 'cfg'
    })
  })

  it('cfg 显式指定 autoexec_server.log 时尊重用户配置', () => {
    const appData = makeAppData()
    const server = write(path.join(appData, EXCLUDED_LOG_BASENAME), 's', 1_000)
    write(path.join(appData, 'settings_ddnet.cfg'), 'logfile "autoexec_server.log"')

    expect(locateLogFile({ appDataDir: appData })).toEqual({
      found: true,
      path: server,
      source: 'cfg'
    })
  })

  it('只读：不创建任何文件或目录', () => {
    const appData = makeAppData()
    const before = fs.readdirSync(appData)
    locateLogFile({ appDataDir: appData, installDirs: [path.join(appData, 'nope')] })
    expect(fs.readdirSync(appData)).toEqual(before)
  })
})
