import { cp, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

/**
 * 打包产物冒烟测试。
 *
 * 两个反直觉的约束，都是实际踩过的坑：
 *
 * 1) **必须把 win-unpacked 复制到临时目录再启动**。
 *    构建目录常常位于被安全软件 / 沙箱宿主写入过 DENY ACE 的路径下
 *    （例如 `DENY Everyone DeleteSubdirectoriesAndFiles`）。
 *    Chromium 的 zygote 在 sandbox 初始化阶段就会因此收到
 *    STATUS_BREAKPOINT (0x80000003) 并静默退出——**JS 一行都不会执行**，
 *    连 boot.log 都不生成。原地启动会把「环境污染」误判成「打包坏了」。
 *    复制到 %TEMP% 后启动，测的才是产物本身。
 *
 * 2) **必须断言存活时长，而不只是 firstWindow()**。
 *    firstWindow() 只证明窗口对象出现过，进程随后可能立刻退出
 *    （例如单实例锁分支、初始化异常被吞）。这里额外要求进程
 *    持续存活 SPAWN_SURVIVAL_MS，才算「能跑起来」。
 */

const SPAWN_SURVIVAL_MS = 20_000

test('packaged Windows application starts and stays alive', async () => {
  test.skip(process.env.DDNETX_E2E_PACKAGED !== '1', '仅在打包验证时运行')
  test.setTimeout(180_000)

  const unpackedDir = resolve('release/win-unpacked')
  const sourceExe = join(unpackedDir, 'DDNetX.exe')
  test.skip(!existsSync(sourceExe), 'Windows 打包产物不存在')

  // 1) 复制到干净的临时目录，绕开构建目录可能继承的 DENY ACE。
  const stageRoot = await mkdtemp(join(tmpdir(), 'ddnetx-packaged-'))
  const stageDir = join(stageRoot, 'app')
  const userData = join(stageRoot, 'user-data')

  try {
    await cp(unpackedDir, stageDir, { recursive: true })
    const stagedExe = join(stageDir, 'DDNetX.exe')
    expect((await stat(stagedExe)).size).toBeGreaterThan(0)

    const electronApp = await electron.launch({
      executablePath: stagedExe,
      args: [],
      cwd: stageDir,
      env: {
        ...process.env,
        DDNETX_USER_DATA: userData,
        DDNETX_E2E: '1'
      }
    })

    try {
      const page = await electronApp.firstWindow({ timeout: 60_000 })
      await expect(page.getByTestId('app-shell')).toBeVisible({ timeout: 60_000 })
      await expect.poll(() => page.evaluate(() => Boolean(window.ddnetx))).toBe(true)

      // 2) 关键断言：窗口出现后必须继续存活，不能「闪现即退」。
      const startedAt = Date.now()
      await new Promise((resolveDelay) => setTimeout(resolveDelay, SPAWN_SURVIVAL_MS))
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(SPAWN_SURVIVAL_MS)

      // 进程仍然活着：再取一次窗口，失败即说明已退出。
      const alivePage = await electronApp.firstWindow({ timeout: 5_000 })
      await expect(alivePage.getByTestId('app-shell')).toBeVisible()

      // 启动标记必须恰好写一次（重复行意味着诊断目标去重失效）。
      const bootLog = join(stageDir, 'boot.log')
      if (existsSync(bootLog)) {
        const text = await stat(bootLog).then(() => import('node:fs/promises').then((m) => m.readFile(bootLog, 'utf8')))
        const lines = text.split('\n').filter((line) => line.trim().length > 0)
        expect(lines.length).toBe(1)
      }
    } finally {
      await electronApp.close()
    }
  } finally {
    await rm(stageRoot, { recursive: true, force: true })
  }
})
