# DDNetX

DDNetX 是一个面向 DDNet 的桌面伴侣应用，参考 VRCX 的信息架构，提供关注玩家在线状态、服务器、玩家资料、地图、排行、活动历史和系统通知。

## 功能

- 自动读取 DDNet `settings_ddnet.cfg`，识别当前玩家和 `add_friend` 列表。
- 独立关注列表与跟随 DDNet 配置两种模式，写回配置时自动备份。
- 基于 DDNet Master Server 的在线状态、换服、会话和通知。
- 服务器筛选与一键加入，支持 `ddnet://` 和 Steam。
- 玩家排名、积分、活动热力图、最近完成、地图进度和皮肤预览。
- 地图、Top 500 排行、最新记录以及可选全量玩家索引。
- 托盘、全局快捷键、开机自启、深链接和本地 SQLite 历史。

## 技术架构

- Electron 40 + TypeScript + electron-vite
- Vue 3.5 + Pinia + Vue Router + vue-i18n
- Tailwind CSS 4 + Reka UI + Lucide + ECharts
- `node:sqlite` 本地数据库
- Vitest 单元测试 + Playwright Electron 端到端测试

Renderer 不直接访问网络或文件。所有数据和系统能力都通过 `window.ddnetx` 类型化 IPC 调用主进程服务。

受控例外：玩家皮肤、地图缩略图等静态图片资源，由渲染进程按 `src/index.html` 中 CSP 白名单（`ddnet.org`、`*.ddnet.org`、`teeworlds.cn`）直接加载，不经过主进程；白名单之外的网络请求一律被 CSP 拦截。

## 开发

需要 Node.js 24.15+ 和 npm 11.5+：

```bash
npm install
npm run dev
```

常用命令：

```bash
npm run typecheck
npm run lint
npm run format
npm test
npm run test:e2e
npm run test:live
npm run build
```

## Windows 打包

```bash
npm run electron:build
```

输出（版本号取 `package.json` 的 `version`）：

- `release/DDNetX-<version>-x64-portable.exe`
- `release/DDNetX-<version>-x64-setup.exe`
- `release/win-unpacked/`（免安装目录，用于冒烟测试）

### 打包后验证（重要）

```bash
DDNETX_E2E_PACKAGED=1 npx playwright test tests/e2e/packaged.spec.ts
```

该用例会把 `release/win-unpacked` **复制到临时目录**再启动，并要求进程
在窗口出现后继续存活 20 秒。原因见下面的「故障排查」。

## 故障排查

### 双击无反应、没有窗口、也没有日志

症状：

- 双击 `DDNetX.exe` 后进程瞬间消失，没有窗口；
- Windows 事件查看器里出现 `0x80000003`（`STATUS_BREAKPOINT`）；
- 加 `--no-sandbox` 启动**也没有用**（这是关键鉴别点）。

根因是**安装目录的完整性级别（Integrity Level）被降为 Low**。

Windows 给每个对象打完整性级别标签，普通用户启动的进程是 Medium，
只能写同级或更低的对象。目录被降为 Low 之后：

- 主进程能执行 JS（`boot.log` 甚至能写出来）；
- 但 Chromium 的 zygote / GPU 子进程在建立共享内存时被拒绝；
- 整个进程以 `STATUS_BREAKPOINT` 静默退出。

这类 Low 标签**不是用户主动设置的**，常见来源是沙箱工具、安全软件、
企业策略对工作目录的加固。它和「拒绝访问」类 ACL 是两回事，
用 `icacls` 看到的是一行 `Mandatory Label\Low Mandatory Level`。

自查（看的是 `Mandatory Label` 那一行，不是 `DENY`）：

```powershell
icacls "<DDNetX.exe 的完整路径>"
```

出现 `Mandatory Label\Low Mandatory Level` 即为命中；
没有这一行、或显示 `Medium`，说明不是这个原因。

处置：

**把 DDNetX 安装到用户目录即可**——这正是官方安装包（`DDNetX-<version>-x64-setup.exe`）
的默认行为，装到 `%LOCALAPPDATA%\Programs\DDNetX`，那里是正常的 Medium 级别，
不需要任何额外设置。

只有「手动把 win-unpacked 解压到某个被降权的目录」才会遇到这个问题，
此时把它移到普通用户目录即可，**不需要改任何 ACL，也不需要管理员权限**。

> 为什么程序不自己修：实测确认，Low 完整性级别的进程**无法提升自己的标签**
> （需要 WRITE_OWNER 权限，而 Low 进程对 Medium 对象没有）。
> 因此正确做法是从安装位置解决，而不是在运行时强行绕过。
>
> 早期版本曾无条件加 `--no-sandbox` 试图规避启动崩溃，实测无效——
> 崩溃点在共享内存初始化，不在 sandbox 策略，关掉沙箱只会白白降低安全性，
> 因此已移除。启动时会检测并把这个结论写进日志。

### 应用已经在运行，双击没反应

DDNetX 是单实例应用。第二个实例会直接退出并把窗口让给已有实例。
从 1.1.0 起，这种情况会在日志里明确记录「已有实例在运行」，
不再与启动失败混淆。

### 想临时关闭渲染沙箱

```bash
set DDNETX_DISABLE_SANDBOX=1
DDNetX.exe
```

仅在确有环境冲突时使用，日志会记录这次降级。

## 数据源

- DDNet Master Server: `https://master1.ddnet.org/ddnet/15/servers.json`
- DDNet Game Info: `https://info.ddnet.org/info`
- DDNet Player API: `https://ddnet.org/players/?json2=`
- DDNet Map API: `https://ddnet.org/maps/?json=`
- TeeworldsCN mirror: `https://teeworlds.cn/api/`

应用优先使用实时数据，失败时按设置回退到镜像或本地缓存，并明确标记过期数据。

## 数据目录

默认使用 Electron 的 `userData` 目录，包含：

- `settings.json`
- `data/ddnetx.db`
- `media-cache/`
- `logs/`

## 说明

DDNetX 不是 DDNet 官方客户端，也不修改游戏。应用只使用公开接口和用户本地配置。DDNet 商标和数据归其各自权利人所有。

VRCX 与 TeeworldsCN 为架构和数据处理提供参考；相关代码复用时保留原项目许可证和版权说明。

## 许可证

MIT
