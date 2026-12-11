export type ThemeSetting = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'

const COLOR_SCHEME_QUERY = '(prefers-color-scheme: light)'

export function resolveTheme(setting: ThemeSetting): ResolvedTheme {
  if (setting === 'light') {
    return 'light'
  }
  if (setting === 'dark') {
    return 'dark'
  }
  return window.matchMedia(COLOR_SCHEME_QUERY).matches ? 'light' : 'dark'
}

let disposeMediaListener: (() => void) | null = null

export function applyTheme(setting: ThemeSetting): () => void {
  disposeMediaListener?.()
  disposeMediaListener = null

  const apply = (): void => {
    const resolved = resolveTheme(setting)
    document.documentElement.dataset.theme = resolved
    document.documentElement.style.colorScheme = resolved
  }
  apply()

  if (setting === 'system') {
    const media = window.matchMedia(COLOR_SCHEME_QUERY)
    const onChange = (): void => apply()
    media.addEventListener('change', onChange)
    disposeMediaListener = () => media.removeEventListener('change', onChange)
  }

  return () => {
    disposeMediaListener?.()
    disposeMediaListener = null
  }
}

