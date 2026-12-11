import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

test('desktop shell boots and exposes primary navigation', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'ddnetx-e2e-'))
  const electronApp = await electron.launch({
    args: ['out/main/main.cjs'],
    env: {
      ...process.env,
      DDNETX_USER_DATA: userData,
      DDNETX_E2E: '1'
    }
  })

  try {
    const page = await electronApp.firstWindow()
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.waitForLoadState('domcontentloaded')

    await expect(page.getByTestId('app-shell')).toBeVisible()
    await expect(page.getByTestId('sidebar')).toBeVisible()
    await expect(page.getByTestId('page-content')).toBeVisible()
    await expect.poll(() => page.evaluate(() => Boolean(window.ddnetx))).toBe(true)

    await page.getByTestId('nav-servers').click()
    await expect(page.getByTestId('page-servers')).toBeVisible()
    await expect(page.getByText('正在加载数据')).toBeHidden({ timeout: 30_000 })

    await page.screenshot({
      path: 'test-results/screenshots/app-shell-1280x800.png',
      fullPage: true
    })

    await page.getByTestId('nav-dashboard').click()
    await expect(page.getByTestId('page-dashboard')).toBeVisible()
    await page.screenshot({
      path: 'test-results/screenshots/dashboard-server-locations.png',
      fullPage: true
    })

    const firstPlayerId = await page.evaluate(async () => {
      const api = window.ddnetx
      if (!api) return null
      const result = await api.watchlist.list()
      if (!result.ok || result.data.length === 0) return null
      const updated = await api.watchlist.update(result.data[0].id, {
        starred: true,
        starGroup: '测试星组'
      })
      return updated.ok ? updated.data.id : null
    })
    expect(firstPlayerId).not.toBeNull()

    await page.getByTestId('nav-watchlist').click()
    await expect(page.getByTestId('page-watchlist')).toBeVisible()
    await page.getByRole('button', { name: '刷新' }).first().click()
    await expect(page.getByText(/^离线——\d+$/).first()).toBeVisible()
    await page.screenshot({
      path: 'test-results/screenshots/watchlist-offline-group.png',
      fullPage: true
    })

    const panel = page.getByTestId('context-panel')
    const handle = page.getByTestId('context-resize-handle')
    const before = await panel.boundingBox()
    const handleBox = await handle.boundingBox()
    expect(before).not.toBeNull()
    expect(handleBox).not.toBeNull()
    if (before && handleBox) {
      await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + 100)
      await page.mouse.down()
      await page.mouse.move(handleBox.x - 50, handleBox.y + 100)
      await page.mouse.up()
      await expect
        .poll(async () => (await panel.boundingBox())?.width ?? 0)
        .toBeGreaterThan(before.width + 20)
    }

    await page.getByTestId('nav-servers').click()
    await page.setViewportSize({ width: 900, height: 600 })
    await expect(page.getByTestId('page-servers')).toBeVisible()
    await page.screenshot({
      path: 'test-results/screenshots/app-shell-900x600.png',
      fullPage: true
    })
  } finally {
    await electronApp.close()
    await rm(userData, { recursive: true, force: true })
  }
})
