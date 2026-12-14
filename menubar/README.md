# Seen 菜单栏应用

macOS 菜单栏应用使用 Swift、AppKit 和 SwiftUI。它管理本地服务，显示今日重温提示、轻复习题数和待确认数。选「仅手动收录」可直接打开偏好。面板刷新状态时会同步网页「设置 → 外观」中的主题和明暗模式。

服务处于只读保护时，菜单栏会停止采样并禁用写入。打开面板的「设置 → 数据与恢复」检查笔记库和学习进度。详见[数据与恢复](../README.md#数据与恢复)。

## 构建

```bash
./build.sh              # 开发版使用系统 Node，生成 dist/Seen.app
./build.sh --bundle     # 默认构建通用版，内嵌服务和两个架构的 Node
./build.sh --install    # 同目录暂存后安装到 ~/Applications/Seen.app，失败或中断回滚（SIGKILL/断电除外）
```

从仓库根运行 `./scripts/make-release.sh` 生成可分发的镜像。内嵌 Node 24.15.0 的分发版最低要求 macOS 13.5。打包会检查应用声明的最低系统能否运行主程序和每个内嵌 Node。安装和升级见[快速开始](../README.md#快速开始)，权限问题见[常见问题](../README.md#常见问题)。

## 结构

- `Sources/main.swift`：入口，CLI 子命令 `--self-check` / `--autostart status|on|off`
- `Sources/AppDelegate.swift`：菜单栏图标、弹出面板、服务进程生命周期
- `Sources/PanelView.swift`：SwiftUI 面板
- `Sources/ServiceClient.swift` 读取 `GET /api/status?view=menubar`，发送轮询、换一条、周回顾等请求
- `Sources/AXReader.swift` 只在开启轮询、允许自动收录且实例可写时定时采样，先按应用名过滤
- `Sources/EventStream.swift` 和 `Sources/Notifier.swift` 接收事件和投递通知
- `Sources/AutoLaunch.swift`：登录自启（SMAppService 优先，LaunchAgent 回退）
- `icon/squirrel/`：选定松鼠形象的 SVG 母版和参考图。
- `scripts/make-icons.sh`：调用根目录 `scripts/export-icons.mjs` 统一生成应用、菜单栏和网页图标。
- `Resources/BrandIcon*`：弹出面板标题旁的彩色松鼠标识。

运行 `dist/Seen.app/Contents/MacOS/Seen --self-check` 可以读取当前服务状态。命令输出一行 JSON，服务就绪时退出码为 0，连接失败或状态响应无效时为 1。

完整图标包与使用规范见 [`../docs/brand/`](../docs/brand/README.md)。默认构建将已有的 `dist/Seen.app` 移入 `build/previous-app.*` 备份目录，再生成新包；备份不会自动删除，用 `npm run prune:build -- --keep 3` 预览、加 `--apply` 清理。`--install` 的旧版本备份在 `~/.seen/install-backups/`，用 `npm run prune:install -- --keep 2` 预览、加 `--apply` 清理。
