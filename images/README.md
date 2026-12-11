# DDNetX 图标资源

图标由 `scripts/generate-assets.ps1` 可复现生成，不依赖在线设计工具。

## 设计说明

标志由三个元素构成，全部为扁平几何图形：

- **白色圆角方形底板**：`#FFFFFF` 到 `#EDF4FB` 的极淡竖向渐变，外加 `#DBE6F1` 细描边——描边是必要的，否则纯白底板在浅色任务栏上会「消失」。
- **品牌渐变圆盘**：品牌蓝 `#45B0F5` 到青绿 `#21BFB0` 的竖向渐变圆，作为 Tee 的承载色块。
- **白色 Tee**：圆身 + 两只椭圆脚（各向外旋转 18°），配两个深藏青 `#12324C` 眼睛，对应 DDNet 的 Tee 角色。

托盘版本（`tray-icon.*`）不带白色底板，只保留渐变圆盘 + 白 Tee，因此浅色和深色任务栏下都清晰可见。

当前资源：

- `icon.ico`：Windows 安装包、任务栏和窗口图标。由 `icon.png` 逐尺寸纯缩放生成（16/24/32/48/64/128/256），不做任何重绘，保证文件图标就是这张原图本身。
- `icon.png`：512x512 通用应用图标，同时是 `icon.ico` 的唯一来源
- `tray-icon.ico` / `tray-icon-32.png`：Windows 托盘图标
- `tray-icon.png`：64x64 高 DPI 托盘图标

重新生成：

```powershell
.\scripts\generate-assets.ps1
```

注意：脚本内**只能使用 ASCII 字符**。Windows PowerShell 5.1 会把无 BOM 的 UTF-8 脚本按 GBK 解析，脚本里出现中文会导致语法错误。

图标使用 DDNetX 自有品牌图形，不包含 VRCX 或其他第三方项目标识。
