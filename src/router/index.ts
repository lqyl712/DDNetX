import { getActivePinia } from 'pinia'
import { createRouter, createWebHashHistory } from 'vue-router'
import i18n from '@/i18n'
import { useUiStore } from '@/stores/ui'

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: '/',
      redirect: '/history'
    },
    {
      path: '/dashboard',
      name: 'dashboard',
      component: () => import('@/pages/DashboardPage.vue'),
      // 侧栏第二项是「概览」，标题栏必须跟着走，否则出现「侧栏概览 / 标题栏首页」。
      meta: { titleKey: 'nav.overviewPage' }
    },
    {
      path: '/watchlist',
      name: 'watchlist',
      component: () => import('@/pages/WatchlistPage.vue'),
      meta: { titleKey: 'nav.watchlist' }
    },
    {
      path: '/online',
      name: 'online',
      component: () => import('@/pages/OnlinePage.vue'),
      meta: { titleKey: 'nav.online' }
    },
    {
      path: '/servers',
      name: 'servers',
      component: () => import('@/pages/ServersPage.vue'),
      meta: { titleKey: 'nav.servers' }
    },
    {
      path: '/maps',
      name: 'maps',
      component: () => import('@/pages/MapsPage.vue'),
      meta: { titleKey: 'nav.maps' }
    },
    {
      path: '/rankings',
      name: 'rankings',
      component: () => import('@/pages/RankingsPage.vue'),
      meta: { titleKey: 'nav.rankings' }
    },
    {
      path: '/history',
      name: 'history',
      component: () => import('@/pages/HistoryPage.vue'),
      meta: { titleKey: 'nav.history' }
    },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('@/pages/SettingsPage.vue'),
      meta: { titleKey: 'nav.settings' }
    },
    {
      path: '/players/:name',
      name: 'player-detail',
      component: () => import('@/pages/PlayerDetailPage.vue'),
      meta: { titleKey: 'player.title', detail: true }
    },
    {
      path: '/maps/:name',
      name: 'map-detail',
      component: () => import('@/pages/MapDetailPage.vue'),
      meta: { titleKey: 'maps.title', detail: true }
    },
    {
      // address 形如 tw-0.6+udp://1.2.3.4:8303，必须 encodeURIComponent 后入链。
      path: '/servers/:address',
      name: 'server-detail',
      component: () => import('@/pages/ServerDetailPage.vue'),
      meta: { titleKey: 'serverDetail.title', detail: true }
    },
    {
      path: '/:pathMatch(.*)*',
      redirect: '/history'
    }
  ]
})

router.afterEach((to) => {
  const titleKey = typeof to.meta.titleKey === 'string' ? to.meta.titleKey : 'app.name'
  document.title = `${i18n.global.t(titleKey)} · DDNetX`
  // 路由守卫运行在组件之外，仅在 Pinia 已激活时才按需访问 store。
  if (getActivePinia()) {
    useUiStore().markRouteChanged()
  }
})

export default router
