import { defineStore } from 'pinia'
import { ref } from 'vue'

export type RefreshPageKey =
  | 'dashboard'
  | 'watchlist'
  | 'online'
  | 'servers'
  | 'maps'
  | 'rankings'
  | 'history'
  /** 玩家/地图详情页：由页面自己响应，避免顶栏刷新误刷首页概览。 */
  | 'detail'

export const CONTEXT_PANEL_MIN_WIDTH = 240
export const CONTEXT_PANEL_MAX_WIDTH = 520
const CONTEXT_PANEL_WIDTH_KEY = 'ddnetx:context-panel-width'

function clampContextPanelWidth(width: number): number {
  return Math.min(CONTEXT_PANEL_MAX_WIDTH, Math.max(CONTEXT_PANEL_MIN_WIDTH, Math.round(width)))
}

function readContextPanelWidth(): number {
  try {
    const stored = Number(window.localStorage.getItem(CONTEXT_PANEL_WIDTH_KEY))
    return Number.isFinite(stored) && stored > 0 ? clampContextPanelWidth(stored) : 300
  } catch {
    return 300
  }
}

export const useUiStore = defineStore('ui', () => {
  const sidebarCollapsed = ref(true)
  const contextPanelOpen = ref(true)
  /**
   * 路由切换计数。仅作为观测/测试用信号保留：`RouterView` 的 key 已改为
   * 只取 `route.path`，否则 `router.replace({ query })`（设置页切 Tab）也会
   * 改变 fullPath，导致整页重新挂载、未保存的表单编辑被丢弃。
   */
  const routeTransitionKey = ref(0)
  const contextPanelWidth = ref(readContextPanelWidth())
  const pageRefreshVersion = ref<Record<RefreshPageKey, number>>({
    dashboard: 0,
    watchlist: 0,
    online: 0,
    servers: 0,
    maps: 0,
    rankings: 0,
    history: 0,
    detail: 0
  })

  function toggleSidebar(): void {
    sidebarCollapsed.value = !sidebarCollapsed.value
  }

  function toggleContextPanel(): void {
    contextPanelOpen.value = !contextPanelOpen.value
  }

  function markRouteChanged(): void {
    routeTransitionKey.value += 1
  }

  function requestPageRefresh(page: RefreshPageKey): void {
    pageRefreshVersion.value = {
      ...pageRefreshVersion.value,
      [page]: pageRefreshVersion.value[page] + 1
    }
  }

  function setContextPanelWidth(width: number): void {
    contextPanelWidth.value = clampContextPanelWidth(width)
    try {
      window.localStorage.setItem(CONTEXT_PANEL_WIDTH_KEY, String(contextPanelWidth.value))
    } catch {
      // Local persistence is optional for the resize interaction.
    }
  }

  return {
    sidebarCollapsed,
    contextPanelOpen,
    routeTransitionKey,
    contextPanelWidth,
    pageRefreshVersion,
    toggleSidebar,
    toggleContextPanel,
    markRouteChanged,
    requestPageRefresh,
    setContextPanelWidth
  }
})
