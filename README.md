<div align="center">

# 🚀 DDNetX

**一款专为 DDNet 打造的现代化桌面伴侣应用**

[![License](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Electron](https://img.shields.io/badge/Electron-40-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![Vue](https://img.shields.io/badge/Vue-3.5-4FC08D?logo=vue.js&logoColor=white)](https://vuejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Platform](https://img.shields.io/badge/Platform-Windows-0078D4?logo=windows&logoColor=white)]()

</div>

> 关注玩家在线状态、服务器、地图、排行、活动历史，并提供系统通知。

[下载最新版本](../../releases) · [反馈问题](../../issues) · [查看文档](#)

<div align="center">
  <img src="images/readmeimg1.png" width="48%" />
  <img src="images/readmeimg2.png" width="48%" />
</div>

## ✨ 核心特性

- 👥 **玩家关注**：自动读取 DDNet `settings_ddnet.cfg`，识别当前玩家与 `add_friend` 列表。支持独立关注列表与跟随配置模式，写回配置自动备份。
- 🌐 **实时状态**：基于 DDNet Master Server，提供在线状态、换服追踪、会话分析及系统通知。
- 🚀 **一键加入**：支持服务器筛选与一键加入（兼容 `ddnet://` 协议和 Steam）。
- 📊 **数据洞察**：提供玩家排名、积分、活动热力图、最近完成、地图进度及皮肤预览。
- 🗺️ **海量索引**：内置地图库、Top 500 排行、最新记录及可选全量玩家索引。
- 💻 **原生体验**：支持系统托盘、全局快捷键、开机自启、深链接，以及本地 SQLite 数据历史。

## 🛠️ 技术架构

DDNetX 采用现代 Electron 架构，严格保障主进程与渲染进程的安全隔离：

- **核心框架**：Electron 40 + TypeScript + electron-vite
- **前端界面**：Vue 3.5 + Pinia + Vue Router + vue-i18n
- **UI & 图表**：Tailwind CSS 4 + Reka UI + Lucide + ECharts
- **数据存储**：`node:sqlite` 本地数据库
- **测试保障**：Vitest (单元测试) + Playwright (Electron 端到端测试)

> [!NOTE]
> **安全策略**：Renderer 不直接访问网络或文件，所有数据和系统能力均通过 `window.ddnetx` 的类型化 IPC 调用主进程服务。
> *受控例外*：玩家皮肤、地图缩略图等静态资源由渲染进程按 CSP 白名单（`ddnet.org` 等）直接加载。白名单外的网络请求一律被 CSP 拦截。

---

## 📦 下载与安装 (Windows)

请前往 [Releases](../../releases) 页面下载最新版本：

- **`DDNetX-<version>-x64-setup.exe`**：**推荐**。标准安装包，包含桌面快捷方式，支持自动更新。
- **`DDNetX-<version>-x64-portable.exe`**：便携版，无需安装，即点即用。

## 💬 社区交流

遇到问题、想反馈 Bug 或者寻找一起玩的朋友，欢迎加入 QQ 交流群：

<div align="center">
  <img src="./images/readmeimg3.png" width=250 alt="QQ群二维码" />
</div>


## 💻 开发指南

### 环境要求
- Node.js 24.15+
- npm 11.5+

### 快速开始

```bash
# 克隆项目
git clone https://github.com/lqyl712/DDNetX.git
cd DDNetX

# 安装依赖
npm install

# 启动开发服务器
npm run dev
```

### 常用命令

```bash
npm run typecheck   # 类型检查
npm run lint        # 代码检查
npm run test        # 运行单元测试
npm run test:e2e    # 运行端到端测试
npm run build       # 构建生产环境代码
```

### Windows 打包

```bash
npm run electron:build
```
打包产物将输出至 `release/` 目录（版本号读取自 `package.json`）。

> [!IMPORTANT]
> **打包后验证**：请务必运行 `DDNETX_E2E_PACKAGED=1 npx playwright test tests/e2e/packaged.spec.ts`。该用例会将产物复制到临时目录，并验证进程在窗口出现后存活 20 秒，以确保无启动崩溃。

---

## 📡 数据源

应用优先使用实时数据，失败时按设置回退到镜像或本地缓存，并明确标记过期数据。

- DDNet Master Server: `https://master1.ddnet.org/ddnet/15/servers.json`
- DDNet Game Info: `https://info.ddnet.org/info`
- DDNet Player API: `https://ddnet.org/players/?json2=`
- DDNet Map API: `https://ddnet.org/maps/?json=`
- TeeworldsCN 镜像: `https://teeworlds.cn/api/`

## 📁 数据目录

默认使用 Electron 的 `userData` 目录，包含：
- `settings.json` (配置)
- `data/ddnetx.db` (本地 SQLite)
- `media-cache/` (图片缓存)
- `logs/` (运行日志)

## ⚖️ 免责声明与致谢

- **DDNetX 不是 DDNet 官方客户端**，也不修改游戏。应用仅使用公开接口和用户本地配置。DDNet 商标和数据归其各自权利人所有。
- 感谢 **TeeworldsCN** 为架构和数据处理提供的参考；相关代码复用时已保留原项目许可证和版权说明。

## 📄 许可证

本项目基于 [MIT License](LICENSE) 开源。
