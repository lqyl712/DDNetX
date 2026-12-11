/**
 * 数据库组合根：把「基础设施」与「领域初始化」在**唯一一处**接起来。
 *
 * 为什么需要这个文件（W2 的收尾）：
 *   上一轮把 v1→v2 身份回填从 Database.migrate() 上移到了 AppContext，
 *   消除了「基础设施 → 领域」的反向依赖，但也顺带弄丢了一个隐含契约：
 *   **打开旧库 = 完成迁移 + 回填**。任何绕过 AppContext 直接 new AppDatabase
 *   的调用点（脚本、诊断、测试）都会看到「表建好了但旧数据没搬」的半成品状态。
 *
 *   这里用构造参数注入（AppDatabaseOptions.onReady）把契约重新钉死：
 *     - Database 仍然不认识 identity 领域（没有反向依赖）；
 *     - 生产环境的唯一入口 openAppDatabase() 保证回填一定执行；
 *     - 单元测试仍可 new AppDatabase(path) 只验证迁移链。
 *
 * 回填幂等：backfillIdentities 以 app_meta 里的
 * identity.backfill.watch_players 为标记，重复调用是空操作。
 */
import { AppDatabase } from './Database'
import { backfillIdentities } from './identity/backfill'

/** 打开应用数据库：迁移 + v1→v2 身份回填（一步到位，语义与重构前一致）。 */
export function openAppDatabase(filePath: string): AppDatabase {
  return new AppDatabase(filePath, { onReady: runIdentityBackfill })
}

/**
 * 领域就绪钩子：执行身份回填并记录结果。
 *
 * 失败由 AppDatabase.runReadyHook 捕获并记 warn 日志——回填是「搬数据」，
 * 失败不该让应用打不开：旧数据仍在 watch_players，resolver 会按需新建，
 * 且标记没写入，下次启动会自动重试。
 */
export function runIdentityBackfill(database: AppDatabase): void {
  const result = backfillIdentities(database)
  if (result.ran) {
    console.log(
      `[identity] 回填完成：${result.identities} 个身份 / ${result.aliases} 条别名`
    )
  }
}
