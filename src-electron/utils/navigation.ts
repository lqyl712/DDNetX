import path from 'node:path'
import { fileURLToPath } from 'node:url'

export function isAllowedRendererNavigation(targetUrl: string, rendererUrl: string): boolean {
  let target: URL
  let renderer: URL
  try {
    target = new URL(targetUrl)
    renderer = new URL(rendererUrl)
  } catch {
    return false
  }

  if (renderer.protocol === 'http:' || renderer.protocol === 'https:') {
    return target.origin === renderer.origin
  }

  if (renderer.protocol !== 'file:' || target.protocol !== 'file:') {
    return false
  }

  const rendererDirectory = path.dirname(fileURLToPath(renderer))
  const targetPath = fileURLToPath(target)
  const relative = path.relative(rendererDirectory, targetPath)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}
