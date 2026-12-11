import type { DdnetxApi, Result } from '@shared/contracts'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/stores/app'

function createApi(openUserData: () => Promise<Result<string>>): DdnetxApi {
  return { app: { openUserData } } as unknown as DdnetxApi
}

describe('app store openUserData', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    window.localStorage.clear()
  })

  it('记录桥接返回的错误信息且不抛出', async () => {
    const app = useAppStore()
    window.ddnetx = createApi(async () => ({ ok: true, data: '无法打开数据目录' }))

    await expect(app.openUserData()).resolves.toBeUndefined()

    expect(app.error).toBe('无法打开数据目录')
    expect(app.activityLog[0]).toMatchObject({ level: 'error', message: '无法打开数据目录' })
  })

  it('捕获桥接拒绝的异常并写入错误状态', async () => {
    const app = useAppStore()
    window.ddnetx = createApi(async () => ({
      ok: false,
      error: { code: 'IO_ERROR', message: '拒绝访问', retryable: false }
    }))

    await expect(app.openUserData()).resolves.toBeUndefined()

    expect(app.error).toBe('拒绝访问')
    expect(app.activityLog[0]).toMatchObject({ level: 'error', message: '拒绝访问' })
  })

  it('桥接不可用时不抛出也不记录日志', async () => {
    const app = useAppStore()
    window.ddnetx = undefined

    await expect(app.openUserData()).resolves.toBeUndefined()

    expect(app.error).toBe('')
    expect(app.activityLog).toHaveLength(0)
  })
})
