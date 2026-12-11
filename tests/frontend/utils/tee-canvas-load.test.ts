import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** 可控的 Image 替身：测试手动触发 load / error / 超时。 */
class FakeImage {
  static instances: FakeImage[] = []
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  naturalWidth = 8
  naturalHeight = 4
  width = 8
  height = 4
  src = ''

  constructor() {
    FakeImage.instances.push(this)
  }

  succeed(): void {
    this.onload?.()
  }

  fail(): void {
    this.onerror?.()
  }
}

describe('tee-canvas image loading', () => {
  beforeEach(() => {
    vi.resetModules()
    FakeImage.instances = []
    vi.stubGlobal('Image', FakeImage)
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('does not cache a failed load, so a later attempt can retry', async () => {
    const { loadTeeSkin } = await import('@/utils/tee-canvas')

    const first = loadTeeSkin({ url: 'https://example.com/skin.png' })
    await vi.waitFor(() => expect(FakeImage.instances).toHaveLength(1))
    FakeImage.instances[0].fail()
    await expect(first).resolves.toBeNull()

    // 一次网络抖动不应该让该 URL 在整个会话里永久失败。
    const second = loadTeeSkin({ url: 'https://example.com/skin.png' })
    await vi.waitFor(() => expect(FakeImage.instances).toHaveLength(2))
    FakeImage.instances[1].succeed()
    const image = await second
    expect(image).not.toBeNull()
    expect((image as unknown as FakeImage).src).toBe('https://example.com/skin.png')
  })

  it('times out instead of hanging forever when neither load nor error fires', async () => {
    const { loadTeeSkin } = await import('@/utils/tee-canvas')

    const pending = loadTeeSkin({ url: 'https://example.com/hang.png' })
    await vi.waitFor(() => expect(FakeImage.instances).toHaveLength(1))

    // 既不 load 也不 error：10 秒后必须自行失败，否则画布永久空白。
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(pending).resolves.toBeNull()
  })

  it('caches a successful load', async () => {
    const { loadTeeSkin } = await import('@/utils/tee-canvas')

    const first = loadTeeSkin({ url: 'https://example.com/ok.png' })
    await vi.waitFor(() => expect(FakeImage.instances).toHaveLength(1))
    FakeImage.instances[0].succeed()
    await first

    const second = loadTeeSkin({ url: 'https://example.com/ok.png' })
    await expect(second).resolves.toBeTruthy()
    expect(FakeImage.instances).toHaveLength(1)
  })

  /** 反复让「当前所有未决的 Image」失败，直到目标 Promise 落定。 */
  async function failUntilSettled<T>(promise: Promise<T>): Promise<T> {
    let settled = false
    const tracked = promise.then((value) => {
      settled = true
      return value
    })
    for (let round = 0; round < 20 && !settled; round += 1) {
      for (const image of FakeImage.instances) {
        image.fail()
      }
      await Promise.resolve()
      await Promise.resolve()
    }
    return tracked
  }

  it('retries the default skin after a failure instead of caching null forever', async () => {
    const { loadDefaultSkin } = await import('@/utils/tee-canvas')

    // 内置皮肤失败 → 远端 default 皮肤失败 → 整体为 null。
    const first = await failUntilSettled(loadDefaultSkin())
    expect(first).toBeNull()
    const attemptsAfterFailure = FakeImage.instances.length
    expect(attemptsAfterFailure).toBeGreaterThan(1)

    // 默认皮肤是整会话共用的：失败若被缓存，恢复网络后每个头像都会永久退化成占位图。
    const second = loadDefaultSkin()
    await vi.waitFor(() =>
      expect(FakeImage.instances.length).toBeGreaterThan(attemptsAfterFailure)
    )
    FakeImage.instances[FakeImage.instances.length - 1].succeed()
    await expect(second).resolves.toBeTruthy()
  })

  it('falls back to the vector tee when every skin image fails', async () => {
    const { renderTeeAvatar } = await import('@/utils/tee-canvas')
    const calls: string[] = []
    const context = {
      save: () => calls.push('save'),
      restore: () => calls.push('restore'),
      beginPath: () => calls.push('beginPath'),
      fill: () => calls.push('fill'),
      arc: () => calls.push('arc'),
      roundRect: () => calls.push('roundRect'),
      drawImage: () => calls.push('drawImage'),
      translate: () => undefined,
      scale: () => undefined,
      rotate: () => undefined,
      globalAlpha: 1,
      fillStyle: '',
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high'
    }
    const canvas = { width: 0, height: 0, getContext: () => context }
    vi.stubGlobal('document', { createElement: () => canvas })

    // 直连 URL 失败 → 清单不可用 → 默认皮肤也失败，最终必须走矢量回退。
    const rendered = await failUntilSettled(renderTeeAvatar({ name: 'cry' }, 64))
    expect(rendered).toBe(canvas)
    // drawFallbackTee 画的是圆角矩形（roundRect + fill），不是 drawImage。
    expect(calls).toContain('roundRect')
    expect(calls).not.toContain('drawImage')
  })
})
