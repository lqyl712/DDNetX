import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildTasklistCommand,
  createProcessProbe,
  parseTasklistCsv,
  DEFAULT_PROBE_NAMES
} from '../../src-electron/platform/win32/process-probe'

/** tasklist 命中一行的真实形态（CSV，无表头）。 */
const hit = (name: string) => '"' + name + '","4242","Console","1","120,000 K"'
/** 无匹配时 tasklist 打印的提示行，退出码仍是 0。 */
const miss = 'INFO: No tasks are running which match the specified criteria.'

afterEach(() => {
  vi.useRealTimers()
})

describe('buildTasklistCommand', () => {
  it('逐名过滤 + CSV + 无表头，不含 wmic', () => {
    const cmd = buildTasklistCommand('DDNet.exe')
    expect(cmd).toContain('/FI "IMAGENAME eq DDNet.exe"')
    expect(cmd).toContain('/FO CSV')
    expect(cmd).toContain('/NH')
    expect(cmd.toLowerCase()).not.toContain('wmic')
  })

  it('剔除会破坏过滤语法的引号', () => {
    expect(buildTasklistCommand('a"b')).toBe('tasklist /FI "IMAGENAME eq ab" /FO CSV /NH')
  })
})

describe('parseTasklistCsv', () => {
  it('识别命中的镜像名', () => {
    expect(parseTasklistCsv(hit('DDNet.exe'), 'DDNet.exe')).toBe(true)
    expect(parseTasklistCsv(hit('ddnet.exe'), 'ddnet.exe')).toBe(true)
  })

  it('镜像名比较不区分大小写', () => {
    expect(parseTasklistCsv(hit('DDNET.EXE'), 'DDNet.exe')).toBe(true)
  })

  it('无匹配提示行不算命中', () => {
    expect(parseTasklistCsv(miss, 'DDNet.exe')).toBe(false)
    expect(parseTasklistCsv('', 'DDNet.exe')).toBe(false)
    expect(parseTasklistCsv('\r\n', 'DDNet.exe')).toBe(false)
  })

  it('多行里任意一行命中即可', () => {
    const output = [miss, hit('explorer.exe'), hit('DDNet.exe')].join('\r\n')
    expect(parseTasklistCsv(output, 'DDNet.exe')).toBe(true)
  })

  it('不把别的镜像名当命中', () => {
    expect(parseTasklistCsv(hit('ddnet-server.exe'), 'DDNet.exe')).toBe(false)
    expect(parseTasklistCsv(hit('NotDDNet.exe'), 'DDNet.exe')).toBe(false)
  })
})

describe('createProcessProbe 平台与探测', () => {
  it('默认探测两个镜像名（Steam 版大小写不同）', () => {
    expect(DEFAULT_PROBE_NAMES).toEqual(['DDNet.exe', 'ddnet.exe'])
  })

  it('非 Windows 恒返回 false 且不调用 exec', async () => {
    const exec = vi.fn(async () => hit('DDNet.exe'))
    const probe = createProcessProbe({ platform: 'linux', exec })

    expect(await probe.isRunning()).toBe(false)
    expect(await probe.isRunning()).toBe(false)
    expect(exec).not.toHaveBeenCalled()
  })

  it('非 Windows 上 start() 不装定时器、不发事件', async () => {
    vi.useFakeTimers()
    const exec = vi.fn(async () => hit('DDNet.exe'))
    const probe = createProcessProbe({ platform: 'darwin', exec })
    const onStart = vi.fn()
    probe.onStart(onStart)

    probe.start(100)
    await vi.advanceTimersByTimeAsync(1000)

    expect(exec).not.toHaveBeenCalled()
    expect(onStart).not.toHaveBeenCalled()
    probe.stop()
  })

  it('第一个镜像名命中即返回，不再探测第二个', async () => {
    const exec = vi.fn(async () => hit('DDNet.exe'))
    const probe = createProcessProbe({ platform: 'win32', exec })

    expect(await probe.isRunning()).toBe(true)
    expect(exec).toHaveBeenCalledTimes(1)
  })

  it('大小写不同时回退到第二个镜像名', async () => {
    const exec = vi.fn(async (cmd: string) =>
      cmd.includes('eq ddnet.exe') ? hit('ddnet.exe') : miss
    )
    const probe = createProcessProbe({ platform: 'win32', exec })

    expect(await probe.isRunning()).toBe(true)
    expect(exec).toHaveBeenCalledTimes(2)
    const commands = exec.mock.calls.map((call) => String(call[0]))
    expect(commands[0]).toContain('eq DDNet.exe')
    expect(commands[1]).toContain('eq ddnet.exe')
  })

  it('两个名字都没命中时返回 false', async () => {
    const exec = vi.fn(async () => miss)
    const probe = createProcessProbe({ platform: 'win32', exec })

    expect(await probe.isRunning()).toBe(false)
    expect(exec).toHaveBeenCalledTimes(2)
  })

  it('exec 抛错不冒泡，按未运行处理', async () => {
    const exec = vi.fn(async () => {
      throw Object.assign(new Error('spawn EPERM'), { code: 'EPERM' })
    })
    const probe = createProcessProbe({ platform: 'win32', exec })

    await expect(probe.isRunning()).resolves.toBe(false)
  })
})

describe('createProcessProbe 缓存与并发', () => {
  it('2s 内重复调用不重复 spawn', async () => {
    let clock = 1_000
    const exec = vi.fn(async () => hit('DDNet.exe'))
    const probe = createProcessProbe({ platform: 'win32', exec, now: () => clock })

    expect(await probe.isRunning()).toBe(true)
    clock += 1_500
    expect(await probe.isRunning()).toBe(true)
    clock += 500
    expect(await probe.isRunning()).toBe(true)

    // 第一次探测 1 次；1.5s 后仍在 TTL 内；满 2s 后重新探测一次。
    expect(exec).toHaveBeenCalledTimes(2)
  })

  it('缓存期内结果为 false 也复用', async () => {
    let clock = 0
    const exec = vi.fn(async () => miss)
    const probe = createProcessProbe({ platform: 'win32', exec, now: () => clock })

    expect(await probe.isRunning()).toBe(false)
    clock += 100
    expect(await probe.isRunning()).toBe(false)
    expect(exec).toHaveBeenCalledTimes(2)
  })

  it('同一时刻的多个调用共用同一个 promise', async () => {
    const exec = vi.fn(async () => hit('DDNet.exe'))
    const probe = createProcessProbe({ platform: 'win32', exec })

    const results = await Promise.all([
      probe.isRunning(),
      probe.isRunning(),
      probe.isRunning(),
      probe.isRunning()
    ])

    expect(results).toEqual([true, true, true, true])
    // 命中的是第一个名字，四次并发只应 spawn 一次。
    expect(exec).toHaveBeenCalledTimes(1)
  })
})

describe('createProcessProbe 事件', () => {
  it('start 后按状态变化触发 onStart / onStop，且不重复触发', async () => {
    vi.useFakeTimers()
    let running = false
    const exec = vi.fn(async () => (running ? hit('DDNet.exe') : miss))
    const probe = createProcessProbe({ platform: 'win32', exec, cacheTtlMs: 0 })

    const onStart = vi.fn()
    const onStop = vi.fn()
    probe.onStart(onStart)
    probe.onStop(onStop)

    probe.start(1000)
    await vi.advanceTimersByTimeAsync(0)
    expect(onStart).not.toHaveBeenCalled()

    running = true
    await vi.advanceTimersByTimeAsync(1000)
    expect(onStart).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1000)
    expect(onStart).toHaveBeenCalledTimes(1)

    running = false
    await vi.advanceTimersByTimeAsync(1000)
    expect(onStop).toHaveBeenCalledTimes(1)

    probe.stop()
  })

  it('start 时游戏已在运行，首帧就发 onStart', async () => {
    vi.useFakeTimers()
    const exec = vi.fn(async () => hit('DDNet.exe'))
    const probe = createProcessProbe({ platform: 'win32', exec, cacheTtlMs: 0 })
    const onStart = vi.fn()
    probe.onStart(onStart)

    probe.start(1000)
    await vi.advanceTimersByTimeAsync(0)

    expect(onStart).toHaveBeenCalledTimes(1)
    probe.stop()
  })

  it('退订后不再收到事件', async () => {
    vi.useFakeTimers()
    let running = false
    const exec = vi.fn(async () => (running ? hit('DDNet.exe') : miss))
    const probe = createProcessProbe({ platform: 'win32', exec, cacheTtlMs: 0 })
    const onStart = vi.fn()
    const off = probe.onStart(onStart)

    probe.start(1000)
    await vi.advanceTimersByTimeAsync(0)
    off()

    running = true
    await vi.advanceTimersByTimeAsync(1000)

    expect(onStart).not.toHaveBeenCalled()
    probe.stop()
  })

  it('订阅回调抛错不影响探测循环', async () => {
    vi.useFakeTimers()
    let running = true
    const exec = vi.fn(async () => (running ? hit('DDNet.exe') : miss))
    const probe = createProcessProbe({ platform: 'win32', exec, cacheTtlMs: 0 })
    const after = vi.fn()

    probe.onStart(() => {
      throw new Error('订阅方炸了')
    })
    probe.onStart(after)

    probe.start(1000)
    await vi.advanceTimersByTimeAsync(0)

    expect(after).toHaveBeenCalledTimes(1)

    running = false
    await vi.advanceTimersByTimeAsync(1000)
    // 循环仍在跑：停止后的下一次 tick 继续执行，不因异常卡死。
    expect(exec.mock.calls.length).toBeGreaterThanOrEqual(3)
    probe.stop()
  })

  it('stop() 之后不再轮询', async () => {
    vi.useFakeTimers()
    const exec = vi.fn(async () => hit('DDNet.exe'))
    const probe = createProcessProbe({ platform: 'win32', exec, cacheTtlMs: 0 })

    probe.start(1000)
    await vi.advanceTimersByTimeAsync(0)
    const afterStart = exec.mock.calls.length

    probe.stop()
    await vi.advanceTimersByTimeAsync(5000)

    expect(exec.mock.calls.length).toBe(afterStart)
  })

  it('重复 start() 不叠加定时器', async () => {
    vi.useFakeTimers()
    const exec = vi.fn(async () => hit('DDNet.exe'))
    const probe = createProcessProbe({ platform: 'win32', exec, cacheTtlMs: 0 })

    probe.start(1000)
    probe.start(1000)
    await vi.advanceTimersByTimeAsync(0)
    const base = exec.mock.calls.length

    await vi.advanceTimersByTimeAsync(1000)
    expect(exec.mock.calls.length - base).toBe(1)

    probe.stop()
  })
})
