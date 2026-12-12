import { contextBridge, ipcRenderer } from 'electron'
import {
  IPC,
  type DdnetxApi,
  type SyncProgress,
  type PresenceSnapshot,
  type NotificationRecord,
  type UpdateState
} from '@shared/contracts'

function subscribe<T>(channel: string, callback: (value: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, value: T): void => callback(value)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: DdnetxApi = {
  app: {
    bootstrap: () => ipcRenderer.invoke(IPC.appBootstrap),
    getVersion: () => ipcRenderer.invoke(IPC.appGetVersion),
    showNotification: (title, body) => ipcRenderer.invoke(IPC.appShowNotification, title, body),
    minimize: () => ipcRenderer.invoke(IPC.appMinimize),
    maximize: () => ipcRenderer.invoke(IPC.appMaximize),
    close: () => ipcRenderer.invoke(IPC.appClose),
    openExternal: (request) => ipcRenderer.invoke(IPC.appOpenExternal, request),
    joinServer: (request) => ipcRenderer.invoke(IPC.appJoinServer, request),
    setStartAtLogin: (enabled) => ipcRenderer.invoke(IPC.appSetStartAtLogin, enabled),
    openUserData: () => ipcRenderer.invoke(IPC.appOpenUserData)
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    update: (patch) => ipcRenderer.invoke(IPC.settingsUpdate, patch),
    selectConfigPath: () => ipcRenderer.invoke(IPC.settingsSelectConfigPath),
    getConfigSummary: () => ipcRenderer.invoke(IPC.settingsGetConfigSummary)
  },
  watchlist: {
    list: () => ipcRenderer.invoke(IPC.watchlistList),
    add: (input) => ipcRenderer.invoke(IPC.watchlistAdd, input),
    update: (id, patch) => ipcRenderer.invoke(IPC.watchlistUpdate, id, patch),
    remove: (id) => ipcRenderer.invoke(IPC.watchlistRemove, id),
    importFromConfig: () => ipcRenderer.invoke(IPC.watchlistImportConfig),
    snapshotConfig: () => ipcRenderer.invoke(IPC.watchlistSnapshotConfig)
  },
  data: {
    getServers: (query) => ipcRenderer.invoke(IPC.dataGetServers, query),
    getServer: (address) => ipcRenderer.invoke(IPC.dataGetServer, address),
    searchPlayers: (query) => ipcRenderer.invoke(IPC.dataSearchPlayers, query),
    getPlayer: (name, force) => ipcRenderer.invoke(IPC.dataGetPlayer, name, force),
    getMaps: (query) => ipcRenderer.invoke(IPC.dataGetMaps, query),
    getMap: (name, force) => ipcRenderer.invoke(IPC.dataGetMap, name, force),
    getRanks: (query) => ipcRenderer.invoke(IPC.dataGetRanks, query),
    getLatest: (force) => ipcRenderer.invoke(IPC.dataGetLatest, force),
    getSkins: () => ipcRenderer.invoke(IPC.dataGetSkins),
    getPlayerPoints: (names) => ipcRenderer.invoke(IPC.dataGetPlayerPoints, names),
    pingServers: (addresses) => ipcRenderer.invoke(IPC.dataPingServers, addresses)
  },
  presence: {
    snapshot: () => ipcRenderer.invoke(IPC.presenceSnapshot),
    refresh: () => ipcRenderer.invoke(IPC.presenceRefresh)
  },
  history: {
    query: (query) => ipcRenderer.invoke(IPC.historyQuery, query),
    clear: () => ipcRenderer.invoke(IPC.historyClear),
    export: (format) => ipcRenderer.invoke(IPC.historyExport, format)
  },
  chat: {
    query: (query) => ipcRenderer.invoke(IPC.chatQuery, query),
    clear: () => ipcRenderer.invoke(IPC.chatClear),
    stats: () => ipcRenderer.invoke(IPC.chatStats)
  },
  gameLog: {
    status: () => ipcRenderer.invoke(IPC.gameLogStatus)
  },
  notifications: {
    list: (limit) => ipcRenderer.invoke(IPC.notificationsList, limit),
    markAllRead: () => ipcRenderer.invoke(IPC.notificationsMarkAllRead)
  },
  playerIndex: {
    status: () => ipcRenderer.invoke(IPC.playerIndexStatus),
    sync: () => ipcRenderer.invoke(IPC.playerIndexSync),
    clear: () => ipcRenderer.invoke(IPC.playerIndexClear)
  },
  updater: {
    getState: () => ipcRenderer.invoke(IPC.updaterGetState),
    check: () => ipcRenderer.invoke(IPC.updaterCheck),
    download: () => ipcRenderer.invoke(IPC.updaterDownload),
    install: () => ipcRenderer.invoke(IPC.updaterInstall),
    skip: (version) => ipcRenderer.invoke(IPC.updaterSkip, version),
    clearSkip: () => ipcRenderer.invoke(IPC.updaterClearSkip)
  },
  diagnostics: {
    export: (outputPath) => ipcRenderer.invoke(IPC.diagnosticsExport, outputPath)
  },
  events: {
    onSyncProgress: (callback: (progress: SyncProgress) => void) =>
      subscribe(IPC.eventSyncProgress, callback),
    onPresenceChanged: (callback: (snapshot: PresenceSnapshot) => void) =>
      subscribe(IPC.eventPresenceChanged, callback),
    onNotification: (callback: (notification: NotificationRecord) => void) =>
      subscribe(IPC.eventNotification, callback),
    onDeepLink: (callback: (url: string) => void) => subscribe(IPC.eventDeepLink, callback),
    onRefreshRequest: (callback: () => void) =>
      subscribe<undefined>(IPC.eventRefreshRequest, () => callback()),
    onUpdateState: (callback: (state: UpdateState) => void) =>
      subscribe(IPC.eventUpdateState, callback)
  }
}

contextBridge.exposeInMainWorld('ddnetx', api)
