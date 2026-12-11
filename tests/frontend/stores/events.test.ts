import type { NotificationRecord, PresenceSnapshot } from '@shared/contracts'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { useDataStore } from '@/stores/data'
import { useHistoryStore } from '@/stores/history'
import {
  CONTEXT_PANEL_MAX_WIDTH,
  CONTEXT_PANEL_MIN_WIDTH,
  useUiStore
} from '@/stores/ui'

const presence: PresenceSnapshot = {
  watched: [],
  self: null,
  selfServer: null,
  updatedAt: '2026-10-08T00:00:00.000Z',
  source: 'official',
  complete: true
}

const notification: NotificationRecord = {
  id: 7,
  type: 'presence-online',
  eventKey: 'presence:7',
  title: '上线通知',
  body: 'Tester 已上线',
  payload: {},
  createdAt: '2026-10-08T00:00:00.000Z',
  readAt: null
}

describe('renderer event state', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    window.localStorage.clear()
  })

  it('applies pushed presence snapshots', () => {
    const data = useDataStore()
    data.applyPresenceSnapshot(presence)
    expect(data.presence).toEqual(presence)
    expect(data.presenceStatus).toBe('ready')
  })

  it('prepends pushed notifications without duplicates', () => {
    const history = useHistoryStore()
    history.applyNotification(notification)
    history.applyNotification(notification)
    expect(history.notifications).toHaveLength(1)
    expect(history.notifications[0]?.title).toBe('上线通知')
  })

  it('increments route refresh tokens', () => {
    const ui = useUiStore()
    ui.requestPageRefresh('maps')
    expect(ui.pageRefreshVersion.maps).toBe(1)
  })

  it('clamps and persists the context panel width', () => {
    const ui = useUiStore()
    ui.setContextPanelWidth(999)
    expect(ui.contextPanelWidth).toBe(CONTEXT_PANEL_MAX_WIDTH)
    ui.setContextPanelWidth(100)
    expect(ui.contextPanelWidth).toBe(CONTEXT_PANEL_MIN_WIDTH)
    expect(window.localStorage.getItem('ddnetx:context-panel-width')).toBe(String(CONTEXT_PANEL_MIN_WIDTH))
  })
})
