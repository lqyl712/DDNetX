import os from 'node:os'
import path from 'node:path'
import { dialog, ipcMain, shell } from 'electron'
import { z } from 'zod'
import { IPC, type Result } from '@shared/contracts'
import type { AppContext } from './services/AppContext'
import { DiagnosticsService, redactSettingsForDiagnostics } from './services/Diagnostics'
import {
  parseChatQuery,
  parseHistoryQuery,
  parseJoinServerRequest,
  parseMapQuery,
  parseOpenExternalRequest,
  parseRankQuery,
  parseServerPingAddresses,
  parseServerQuery,
  parseSettingsPatch,
  parseWatchPlayerInput,
  watchPlayerPatchSchema
} from './utils/validation'
import { isInsideDirectory } from './utils/pathGuard'
import { AppException, asResult } from './utils/result'
import { assertIpcContract } from './utils/ipcContract'
import { newTraceId, runWithTrace } from './kernel/trace'

const idSchema = z.number().int().positive()
const playerNameSchema = z.string().trim().min(1).max(128)
const mapNameSchema = z.string().trim().min(1).max(128)
const forceSchema = z.boolean().optional()
const playerNamesSchema = z.array(z.string().trim().min(1).max(128)).max(50)
const pathSchema = z.string().trim().min(1).max(1_024)
/** 服务器地址（host:port）。长度上限与其它 schema 一致，避免超长输入进缓存查询。 */
const serverAddressSchema = z.string().trim().min(1).max(256)
const notificationSchema = z.object({
  title: z.string().trim().min(1).max(100),
  body: z.string().trim().min(1).max(500)
})

export function registerIpcHandlers(context: AppContext): void {
  const registered: string[] = []
  const handle = <T>(channel: string, handler: (...args: unknown[]) => T | Promise<T>): void => {
    registered.push(channel)
    ipcMain.removeHandler(channel)
    // 每个 IPC 调用包一层 trace 上下文：期间产生的所有日志自动带同一个 traceId，
    // 排查「用户点了按钮之后发生了什么」时可以直接 grep 一次调用链。
    ipcMain.handle(channel, (_event, ...args: unknown[]) =>
      runWithTrace(
        () => asResult(() => handler(...args)) as Promise<Result<T>>,
        newTraceId()
      )
    )
  }

  handle(IPC.appBootstrap, async () => {
    const settings = context.settings.get()
    return {
      version: context.paths.version,
      platform: process.platform,
      settings,
      identityNeedsConfirmation: !settings.identity.playerName.trim(),
      configPath: (await context.config.read()).path,
      userDataPath: context.paths.userDataPath,
      databaseReady: true
    }
  })

  handle(IPC.appGetVersion, () => context.paths.version)
  handle(IPC.appShowNotification, (title: unknown, body: unknown) => {
    const input = notificationSchema.parse({ title, body })
    context.windowManager.showNotification(input.title, input.body)
  })
  handle(IPC.appMinimize, () => context.windowManager.minimize())
  handle(IPC.appMaximize, () => context.windowManager.maximize())
  handle(IPC.appClose, () => context.windowManager.close())
  handle(IPC.appOpenExternal, async (request: unknown) => {
    const parsed = parseOpenExternalRequest(request)
    await context.windowManager.openExternal(parsed.url)
  })
  handle(IPC.appJoinServer, async (request: unknown) => {
    const parsed = parseJoinServerRequest(request)
    await context.windowManager.joinServer(parsed.addresses, parsed.preferred)
  })
  handle(IPC.appSetStartAtLogin, async (enabled: unknown) => {
    const value = z.boolean().parse(enabled)
    await context.settings.update({ startAtLogin: value })
    await context.windowManager.setStartAtLogin(value)
    context.windowManager.updateSettings(context.settings.get())
  })
  handle(IPC.appOpenUserData, async () => {
    // shell.openPath 不抛异常：成功返回空串，失败返回**错误描述字符串**。
    // 不检查返回值的话，「目录打不开」会被 asResult 当成 ok('错误描述') 返回给渲染进程，
    // 用户看到的是「打开成功」，实际什么也没发生。
    const failure = await shell.openPath(context.paths.userDataPath)
    if (failure) {
      throw new AppException('OPEN_USER_DATA_FAILED', `打开数据目录失败：${failure}`, true)
    }
    // 契约是 Result<string>，且渲染进程把「非空返回值」当成错误文案展示，
    // 所以成功时返回空串（历史行为），失败走上面的异常分支。
    return ''
  })

  handle(IPC.settingsGet, () => context.settings.get())
  handle(IPC.settingsUpdate, async (patch: unknown) => {
    const before = context.settings.get()
    const updated = await context.settings.update(parseSettingsPatch(patch))
    context.windowManager.updateSettings(updated)
    if (before.startAtLogin !== updated.startAtLogin) {
      await context.windowManager.setStartAtLogin(updated.startAtLogin)
    }
    if (
      before.serverRefreshSeconds !== updated.serverRefreshSeconds ||
      before.presenceRefreshSeconds !== updated.presenceRefreshSeconds
    ) {
      context.restartBackgroundServices()
    }
    return updated
  })
  handle(IPC.settingsSelectConfigPath, async () => {
    const result = await dialog.showOpenDialog({
      title: '选择 settings_ddnet.cfg',
      properties: ['openFile'],
      filters: [
        { name: 'DDNet 配置', extensions: ['cfg'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    })
    if (result.canceled || !result.filePaths[0]) {
      return null
    }
    context.config.setPath(result.filePaths[0])
    await context.settings.setConfigPath(result.filePaths[0])
    return result.filePaths[0]
  })
  handle(IPC.settingsGetConfigSummary, () => context.config.getSummary())

  handle(IPC.watchlistList, () => context.watchlist.list())
  handle(IPC.watchlistAdd, (input: unknown) => context.watchlist.add(parseWatchPlayerInput(input)))
  handle(IPC.watchlistUpdate, (id: unknown, patch: unknown) =>
    context.watchlist.update(idSchema.parse(id), watchPlayerPatchSchema.parse(patch))
  )
  handle(IPC.watchlistRemove, async (id: unknown) => {
    const playerId = idSchema.parse(id)
    await context.watchlist.remove(playerId)
    // 删除成功后再忘状态：顺序不能反 —— 先忘再删，一旦删除失败
    // 就会留下「行还在、状态没了」的半成品，玩家会永远停在 unknown。
    //
    // 为什么必须忘：watch_players 行删除后 player_sessions 级联删除，
    // 但 PresenceTracker.states 里仍有该 playerId → 下一轮仍产出 offline 转移
    // → history.record 用已删除的 player_id 插 presence_events
    // → 外键约束失败 → 整轮刷新抛异常（P1 崩溃路径）。
    context.presence.forgetPlayer(playerId)
  })
  handle(IPC.watchlistImportConfig, () => context.watchlist.importFromConfig())
  handle(IPC.watchlistSnapshotConfig, () => context.watchlist.snapshotConfig())

  handle(IPC.dataGetServers, (query: unknown) => context.api.getServers(parseServerQuery(query)))
  // 按地址查单台服务器：只读缓存，不发起网络请求（见 DdnetApi.getServer 的注释）。
  // 找不到返回 null 而不是抛错 —— 详情页据此显示「暂无该服务器信息」。
  handle(IPC.dataGetServer, (address: unknown) => context.api.getServer(serverAddressSchema.parse(address)))
  handle(IPC.dataSearchPlayers, (query: unknown) => context.api.searchPlayers(playerNameSchema.parse(query)))
  handle(IPC.dataGetPlayer, (name: unknown, force: unknown) =>
    context.api.getPlayer(playerNameSchema.parse(name), forceSchema.parse(force))
  )
  handle(IPC.dataGetMaps, (query: unknown) => context.api.getMaps(parseMapQuery(query)))
  handle(IPC.dataGetMap, (name: unknown, force: unknown) =>
    context.api.getMap(mapNameSchema.parse(name), forceSchema.parse(force))
  )
  handle(IPC.dataGetRanks, (query: unknown) => context.api.getRanks(parseRankQuery(query)))
  handle(IPC.dataGetLatest, (force: unknown) => context.api.getLatest(forceSchema.parse(force)))
  handle(IPC.dataGetSkins, () => context.api.getSkins())
  handle(IPC.dataGetPlayerPoints, (names: unknown) =>
    context.playerPoints.getPoints(playerNamesSchema.parse(names))
  )
  handle(IPC.dataPingServers, (addresses: unknown) =>
    context.serverPing.ping(parseServerPingAddresses(addresses))
  )

  handle(IPC.presenceSnapshot, () => context.presence.snapshot())
  // 用户手动点刷新：强制绕过缓存（force: true），确保拿的是最新数据。
  // 后台定时器走 refresh() 默认值 force=false，命中 TTL 缓存，避免流量爆炸。
  handle(IPC.presenceRefresh, () => context.presence.refresh({ force: true }))

  handle(IPC.historyQuery, (query: unknown) => context.history.query(parseHistoryQuery(query)))
  handle(IPC.historyClear, () => context.history.clear())
  handle(IPC.historyExport, (format: unknown) => {
    const value = z.enum(['json', 'csv']).parse(format)
    return context.history.export(value)
  })
  handle(IPC.chatQuery, (query: unknown) => context.chatLog.query(parseChatQuery(query)))
  handle(IPC.chatClear, () => context.chatLog.clear())
  handle(IPC.chatStats, () => context.chatLog.stats())
  handle(IPC.gameLogStatus, () => context.gameLog.status())
  handle(IPC.notificationsList, (limit: unknown) => {
    const value = limit === undefined ? 100 : z.number().int().min(1).max(500).parse(limit)
    return context.notifications.list(value)
  })
  handle(IPC.notificationsMarkAllRead, () => context.notifications.markAllRead())

  handle(IPC.playerIndexStatus, () => context.playerIndex.status())
  handle(IPC.playerIndexSync, () => context.playerIndex.sync())
  handle(IPC.playerIndexClear, () => context.playerIndex.clear())

  handle(IPC.updaterGetState, () => context.updater.getState())
  handle(IPC.updaterCheck, () => context.updater.check())
  handle(IPC.updaterDownload, () => context.updater.download())
  handle(IPC.updaterInstall, async () => {
    await context.updater.install()
  })
  handle(IPC.updaterSkip, async (version: unknown) => {
    await context.updater.skip(z.string().trim().min(1).max(64).parse(version))
  })
  handle(IPC.updaterClearSkip, () => context.updater.clearSkip())

  handle(IPC.diagnosticsExport, async (outputPath: unknown) => {
    const requested = outputPath === undefined || outputPath === null ? undefined : pathSchema.parse(outputPath)
    // 渲染进程传来的路径必须落在白名单目录内（userData / 系统临时目录）。
    // 保存对话框返回的路径由用户亲手选择，不受此限制。
    if (requested !== undefined) {
      assertDiagnosticsTargetAllowed(requested, context)
    }
    const target = requested ?? (await pickDiagnosticsTarget(context))
    const service = new DiagnosticsService({
      paths: {
        userDataPath: context.paths.userDataPath,
        logsDir: context.paths.getLogsDir(),
        databasePath: context.paths.getDatabasePath()
      },
      version: context.paths.version,
      // 设置在此处脱敏后再交给导出模块，导出模块本身不做二次处理。
      settings: redactSettingsForDiagnostics(context.settings.get() as unknown as Record<string, unknown>)
    })
    return service.export(target ?? undefined)
  })

  assertIpcContract(registered)
}

/**
 * 诊断包导出路径白名单：只允许 userData 目录或系统临时目录。
 *
 * 为什么必须限制：diagnosticsExport 接受渲染进程传入的任意字符串，
 * 而导出逻辑会 mkdir -p + 写文件。没有边界校验时，一个被 XSS 或恶意扩展
 * 控制的渲染进程可以把诊断包写到任意位置（覆盖用户文件、写入启动目录）。
 * 三条合法来源：
 *   1. 省略参数 → 弹保存对话框（用户亲手选，天然可信）；
 *   2. 落在 userData 目录内（默认导出位置）；
 *   3. 落在系统临时目录内（无对话框时的兜底位置）。
 */
function assertDiagnosticsTargetAllowed(requested: string, context: AppContext): void {
  const allowedRoots = [context.paths.userDataPath, os.tmpdir()]
  const target = path.resolve(requested)
  for (const root of allowedRoots) {
    if (isInsideDirectory(target, path.resolve(root))) {
      return
    }
  }
  throw new AppException(
    'DIAGNOSTICS_PATH_FORBIDDEN',
    '诊断包只能导出到应用数据目录或系统临时目录，请使用保存对话框选择位置'
  )
}

/** 弹出保存对话框选择诊断包路径；取消时返回 null，由服务写入默认临时目录。 */
async function pickDiagnosticsTarget(context: AppContext): Promise<string | null> {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
  const result = await dialog.showSaveDialog({
    title: '导出诊断包',
    defaultPath: path.join(context.paths.userDataPath, `ddnetx-diagnostics-${stamp}.zip`),
    filters: [
      { name: 'ZIP 压缩包', extensions: ['zip'] },
      { name: '所有文件', extensions: ['*'] }
    ]
  })
  if (result.canceled || !result.filePath) {
    return null
  }
  return result.filePath
}