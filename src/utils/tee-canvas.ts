import { getDdnetxApi, unwrapResult } from '@/api/client'
// Bundled vanilla skin: renders instantly and works with no network at all.
import defaultSkinAssetUrl from '@/assets/skins/default.png'

export const DEFAULT_SKIN_NAME = 'default'

export interface TeeSkin {
  name?: string
  url?: string
  colorBody?: number
  colorFeet?: number
}

export interface SkinListEntry {
  name: string
  type: string
  ext: string
}

export interface TeeDrawOptions {
  x: number
  y: number
  size: number
  emote?: number
  alpha?: number
  flip?: boolean
  rotation?: number
}

const TILE = {
  body: { col: 0, row: 0, cols: 3, rows: 3 },
  bodyOutline: { col: 3, row: 0, cols: 3, rows: 3 },
  foot: { col: 6, row: 1, cols: 2, rows: 1 },
  footOutline: { col: 6, row: 2, cols: 2, rows: 1 },
  eye: { col: 2, row: 3, cols: 1, rows: 1 }
} as const

/**
 * 皮肤图片加载超时。
 *
 * `new Image()` 本身没有超时：网络抖动时 `onload`/`onerror` 都可能永远不触发，
 * 于是画布永久空白，也不会回退到 `drawFallbackTee`。10 秒后强制失败。
 */
const SKIN_IMAGE_TIMEOUT_MS = 10_000

/**
 * 图片缓存。
 *
 * 只缓存**成功**的图片：早期实现把 `resolve(null)` 的 Promise 也存进去，
 * 一次网络抖动就会让这个 URL 在整个会话里永远失败（连重试的机会都没有）。
 * 失败结果不缓存，下一次渲染会重新发起加载。
 */
const imageCache = new Map<string, Promise<HTMLImageElement | null>>()

export function teeSkinUrl(name: string): string {
  return `https://ddnet.org/skins/skin/${encodeURIComponent(name)}.png`
}

export function skinAssetUrl(name: string, type?: string, ext?: string): string {
  const directory =
    type && type.toLowerCase() !== 'normal' ? `${encodeURIComponent(type)}/` : ''
  return `https://ddnet.org/skins/skin/${directory}${encodeURIComponent(name)}.${ext || 'png'}`
}

export function buildSkinManifest(entries: SkinListEntry[]): Map<string, string> {
  const manifest = new Map<string, string>()
  for (const entry of entries) {
    if (!entry?.name) {
      continue
    }
    manifest.set(entry.name.toLowerCase(), skinAssetUrl(entry.name, entry.type, entry.ext))
  }
  return manifest
}

/**
 * 加载图片，失败/超时返回 null（不写入缓存，允许下次重试）。
 *
 * 成功结果才进 `imageCache`：失败缓存会让一次抖动永久毁掉整个会话的皮肤渲染。
 */
function loadImage(url: string): Promise<HTMLImageElement | null> {
  const cached = imageCache.get(url)
  if (cached) {
    return cached
  }

  const task = new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image()
    let settled = false

    const settle = (value: HTMLImageElement | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      image.onload = null
      image.onerror = null
      if (!value) {
        // 失败/超时都不入缓存：一次网络抖动不应让该 URL 在整个会话里永久失败，
        // 下一次渲染必须能重新发起加载。
        imageCache.delete(url)
      }
      resolve(value)
    }

    const timer = setTimeout(() => settle(null), SKIN_IMAGE_TIMEOUT_MS)
    image.onload = () => settle(image)
    image.onerror = () => settle(null)
    image.src = url
  })

  imageCache.set(url, task)
  return task
}

let skinManifestTask: Promise<Map<string, string>> | null = null

function loadSkinManifest(): Promise<Map<string, string>> {
  if (skinManifestTask) {
    return skinManifestTask
  }
  const task = (async (): Promise<Map<string, string> | null> => {
    const api = getDdnetxApi()
    if (!api || typeof api.data?.getSkins !== 'function') {
      return new Map<string, string>()
    }
    try {
      return buildSkinManifest(await unwrapResult(api.data.getSkins()))
    } catch {
      // 清单拉取失败不缓存，下一次解析皮肤时重试。
      return null
    }
  })()
  skinManifestTask = task.then((manifest) => manifest ?? new Map<string, string>())
  void task.then((manifest) => {
    if (manifest === null && skinManifestTask) {
      skinManifestTask = null
    }
  })
  return skinManifestTask
}

async function resolveSkinUrl(name: string): Promise<string | null> {
  const direct = teeSkinUrl(name)
  if (await loadImage(direct)) {
    return direct
  }
  const manifest = await loadSkinManifest()
  const resolved = manifest.get(name.toLowerCase())
  if (!resolved || resolved === direct) {
    return null
  }
  return (await loadImage(resolved)) ? resolved : null
}

export async function loadTeeSkin(skin: TeeSkin | string): Promise<HTMLImageElement | null> {
  const normalized: TeeSkin = typeof skin === 'string' ? { name: skin } : skin
  if (normalized.url) {
    return loadImage(normalized.url)
  }
  const resolved = normalized.name ? await resolveSkinUrl(normalized.name) : null
  return resolved ? loadImage(resolved) : null
}

let defaultSkinTask: Promise<HTMLImageElement | null> | null = null

/**
 * Loads the vanilla skin: the bundled copy first, the remote one as a spare.
 *
 * 失败（离线 / 超时）同样不缓存：默认皮肤一旦永久为 null，整会话的每个
 * 头像都会退回矢量占位图，连恢复网络后都不会再尝试加载。
 */
export function loadDefaultSkin(): Promise<HTMLImageElement | null> {
  if (defaultSkinTask) {
    return defaultSkinTask
  }
  const task = (async () => {
    const bundled = await loadImage(defaultSkinAssetUrl)
    if (bundled) {
      return bundled
    }
    const remote = await resolveSkinUrl(DEFAULT_SKIN_NAME)
    return remote ? loadImage(remote) : null
  })()
  defaultSkinTask = task
  void task.then((image) => {
    if (!image && defaultSkinTask === task) {
      defaultSkinTask = null
    }
  })
  return task
}

/** True when there is nothing to fetch: no custom url, no custom skin name. */
export function isVanillaSkin(skin: TeeSkin): boolean {
  if (skin.url) {
    return false
  }
  const name = skin.name?.trim().toLowerCase()
  return !name || name === DEFAULT_SKIN_NAME
}

/**
 * A player skin that cannot be resolved (unknown name, missing remote file,
 * offline) falls back to the vanilla skin instead of a synthetic placeholder.
 */
async function resolveTeeImage(skin: TeeSkin): Promise<HTMLImageElement | null> {
  if (isVanillaSkin(skin)) {
    return loadDefaultSkin()
  }
  const image = await loadTeeSkin(skin)
  return image ?? loadDefaultSkin()
}

function sourceRect(
  image: HTMLImageElement,
  tile: { col: number; row: number; cols: number; rows: number }
): readonly [number, number, number, number] {
  const width = image.naturalWidth || image.width
  const height = image.naturalHeight || image.height
  const tileWidth = width / 8
  const tileHeight = height / 4
  return [
    tile.col * tileWidth,
    tile.row * tileHeight,
    tile.cols * tileWidth,
    tile.rows * tileHeight
  ]
}

export function drawTee(
  context: CanvasRenderingContext2D,
  image: HTMLImageElement,
  options: TeeDrawOptions
): void {
  const { x, y, size, emote = 0, alpha = 1, flip = false, rotation = 0 } = options
  if (size <= 0) {
    return
  }

  context.save()
  context.globalAlpha *= alpha
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'

  if (rotation !== 0) {
    const centerX = x + size / 2
    const centerY = y + size / 2
    context.translate(centerX, centerY)
    context.rotate(rotation)
    context.translate(-centerX, -centerY)
  }
  if (flip) {
    const centerX = x + size / 2
    context.translate(2 * centerX, 0)
    context.scale(-1, 1)
  }

  const body = sourceRect(image, TILE.body)
  const bodyOutline = sourceRect(image, TILE.bodyOutline)
  const foot = sourceRect(image, TILE.foot)
  const footOutline = sourceRect(image, TILE.footOutline)
  const footWidth = size
  const footHeight = size / 2
  const footY = y + size * 0.47

  const drawFoot = (
    rect: readonly [number, number, number, number],
    left: number
  ): void => {
    context.drawImage(image, ...rect, x + left * size, footY, footWidth, footHeight)
  }

  drawFoot(footOutline, -0.12)
  context.drawImage(image, ...bodyOutline, x, y, size, size)
  drawFoot(footOutline, 0.11)
  drawFoot(foot, -0.12)
  context.drawImage(image, ...body, x, y, size, size)
  drawFoot(foot, 0.11)

  if (emote >= 0 && emote < 8) {
    const eye = sourceRect(image, { ...TILE.eye, col: TILE.eye.col + emote })
    const eyeWidth = size * 0.4
    const eyeY = y + size * 0.25
    const eyeLeft = x + size * 0.36
    const eyeRight = x + size * 0.49
    context.drawImage(image, ...eye, eyeLeft, eyeY, eyeWidth, eyeWidth)
    context.save()
    context.translate(eyeRight + eyeWidth, eyeY)
    context.scale(-1, 1)
    context.drawImage(image, ...eye, 0, 0, eyeWidth, eyeWidth)
    context.restore()
  }

  context.restore()
}

function colorFromName(name: string, salt: number): string {
  let hash = salt
  for (let index = 0; index < name.length; index += 1) {
    hash = (hash * 31 + name.charCodeAt(index)) >>> 0
  }
  const hue = hash % 360
  return `hsl(${hue} 65% 55%)`
}

function drawFallbackTee(
  context: CanvasRenderingContext2D,
  options: TeeDrawOptions,
  skin: TeeSkin
): void {
  const { x, y, size, alpha = 1 } = options
  const bodyColor = skin.colorBody !== undefined
    ? `hsl(${skin.colorBody / 1000} 65% 55%)`
    : colorFromName(skin.name ?? 'tee', 17)
  const feetColor = skin.colorFeet !== undefined
    ? `hsl(${skin.colorFeet / 1000} 70% 48%)`
    : colorFromName(skin.name ?? 'tee', 97)

  context.save()
  context.globalAlpha *= alpha
  context.fillStyle = '#0d1319'
  context.beginPath()
  context.roundRect(x - size * 0.08, y - size * 0.08, size * 1.16, size * 1.16, size * 0.2)
  context.fill()
  context.fillStyle = feetColor
  context.beginPath()
  context.roundRect(x - size * 0.08, y + size * 0.6, size * 0.45, size * 0.24, size * 0.08)
  context.roundRect(x + size * 0.63, y + size * 0.6, size * 0.45, size * 0.24, size * 0.08)
  context.fill()
  context.fillStyle = bodyColor
  context.beginPath()
  context.roundRect(x, y, size, size, size * 0.24)
  context.fill()
  context.fillStyle = '#f6fbff'
  context.beginPath()
  context.arc(x + size * 0.36, y + size * 0.39, size * 0.08, 0, Math.PI * 2)
  context.arc(x + size * 0.64, y + size * 0.39, size * 0.08, 0, Math.PI * 2)
  context.fill()
  context.restore()
}

export async function renderTeeAvatar(
  skin: TeeSkin | string | null | undefined,
  size: number,
  options: Omit<TeeDrawOptions, 'x' | 'y' | 'size'> & { padding?: number } = {}
): Promise<HTMLCanvasElement> {
  const normalized: TeeSkin = typeof skin === 'string' ? { name: skin } : (skin ?? {})
  const { padding = Math.round(size * 0.14), ...drawOptions } = options
  const canvas = document.createElement('canvas')
  canvas.width = size + padding * 2
  canvas.height = size + padding * 2
  const context = canvas.getContext('2d')
  if (!context) {
    return canvas
  }

  const image = await resolveTeeImage(normalized)
  if (image) {
    drawTee(context, image, { ...drawOptions, x: padding, y: padding, size })
  } else {
    drawFallbackTee(context, { ...drawOptions, x: padding, y: padding, size }, normalized)
  }
  return canvas
}
