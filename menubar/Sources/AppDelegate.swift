import AppKit
import SwiftUI

/// 面板状态与动作。
final class AppModel: ObservableObject {
    @Published var status: ServiceStatus?
    private(set) var appearance: PanelAppearance?
    @Published var errorText: String?
    @Published var busy = false
    @Published var note: String?
    @Published var autoStart = AutoLaunch.state()

    var onQuit: (() -> Void)?
    var onStartService: (() -> Void)?

    func refresh() async {
        do {
            let snapshot = try await API.status()
            await MainActor.run {
                // 暂时断开连接时保留最近一次外观，避免面板在重连时闪回默认色。
                self.appearance = snapshot.appearance
                self.status = snapshot
                self.errorText = nil
            }
        } catch {
            let text: String
            if let serviceError = error as? ServiceError {
                text = serviceError.errorDescription ?? "无法连接服务"
            } else {
                text = error.localizedDescription
            }
            await MainActor.run {
                self.status = nil
                self.errorText = text
            }
        }
    }

    func togglePolling() {
        guard let current = status, !current.readOnly else { return }
        let next = !current.polling
        Task {
            await MainActor.run { self.busy = true }
            do {
                try await API.setStarted(next)
                await refresh()
                await MainActor.run { self.note = next ? "已开始轮询" : "已暂停轮询" }
            } catch {
                await MainActor.run { self.note = "操作失败：" + error.localizedDescription }
            }
            await MainActor.run { self.busy = false }
        }
    }

    func openPanel() {
        NSWorkspace.shared.open(API.base)
    }

    func page(_ name: String) {
        if let url = URL(string: "/#" + name, relativeTo: API.base)?.absoluteURL {
            NSWorkspace.shared.open(url)
        }
    }

    func nextTopic() {
        guard let path = status?.todayPath, !path.isEmpty else { return }
        Task {
            do { try await API.nextTopic(path) }
            catch { await MainActor.run { self.note = error.localizedDescription } }
            await refresh()
        }
    }

    func openSettings() {
        if let url = URL(string: "/#settings", relativeTo: API.base)?.absoluteURL {
            NSWorkspace.shared.open(url)
        }
    }

    func openNotes() {
        guard let dir = status?.outputDir, !dir.isEmpty else {
            note = "还没有笔记目录信息，先让服务运行一次"
            return
        }
        NSWorkspace.shared.open(URL(fileURLWithPath: dir))
    }

    func weeklyReview() {
        Task {
            await MainActor.run { self.busy = true }
            do {
                let result = try await API.review()
                let count = result["count"] as? Int ?? 0
                let skipped = result["skipped"] as? Bool ?? false
                let relPath = result["relPath"] as? String ?? ""
                if count == 0 {
                    await MainActor.run { self.note = "本周还没有新视频" }
                } else if skipped {
                    await MainActor.run { self.note = "本周回顾已存在：" + relPath }
                } else if let path = result["absPath"] as? String {
                    NSWorkspace.shared.open(URL(fileURLWithPath: path))
                    await MainActor.run { self.note = "已生成本周回顾" }
                } else {
                    await MainActor.run { self.note = "已生成：" + relPath }
                }
            } catch {
                await MainActor.run { self.note = "生成回顾失败：" + error.localizedDescription }
            }
            await MainActor.run { self.busy = false }
        }
    }

    func diagnose() {
        Task {
            await MainActor.run { self.busy = true }
            do {
                let checks = try await API.check()
                let failed = checks.filter { !($0["ok"] as? Bool ?? false) }
                if failed.isEmpty {
                    await MainActor.run { self.showAlert(title: "Seen 检查", message: "一切正常") }
                } else {
                    let lines = failed.map { item -> String in
                        let label = item["label"] as? String ?? (item["id"] as? String ?? "检查项")
                        let detail = item["detail"] as? String ?? ""
                        return "· " + label + "：" + detail
                    }
                    await MainActor.run {
                        self.showAlert(title: "有 " + String(failed.count) + " 项需要处理", message: lines.joined(separator: "\n"))
                    }
                }
            } catch {
                await MainActor.run { self.showAlert(title: "诊断失败", message: error.localizedDescription) }
            }
            await MainActor.run { self.busy = false }
        }
    }

    func startService() {
        onStartService?()
    }

    func setAutoStart(_ on: Bool) {
        do {
            let detail = try AutoLaunch.setEnabled(on)
            autoStart = AutoLaunchState(enabled: on, detail: detail)
            note = detail
        } catch {
            autoStart = AutoLaunch.state()
            note = "设置失败：" + error.localizedDescription
        }
    }

    func refreshAutoStart() {
        autoStart = AutoLaunch.state()
    }

    private func showAlert(title: String, message: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        alert.alertStyle = .informational
        alert.addButton(withTitle: "好")
        alert.runModal()
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    let model = AppModel()
    let service = ServiceProcess()
    private var statusItem: NSStatusItem!
    private var popover: NSPopover!
    private var timer: Timer?
    private var axTimer: Timer?
    private var signalSources: [DispatchSourceSignal] = []

    private func log(_ text: String) {
        SeenLog.write(text)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if let bundleID = Bundle.main.bundleIdentifier,
           NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).count > 1 {
            log("已有实例在运行，退出本实例")
            NSApp.terminate(nil)
            return
        }

        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let button = statusItem.button {
            let named = NSImage(named: "StatusIcon")
            let image = named ?? NSImage(size: NSSize(width: 18, height: 18))
            image.isTemplate = true
            image.size = NSSize(width: 18, height: 18)
            button.image = image
            button.imagePosition = .imageOnly
            button.toolTip = "Seen · 拾影"
            button.target = self
            button.action = #selector(togglePopover)
            log("菜单栏图标已创建（StatusIcon \(named == nil ? "缺失，用空白占位" : "已加载")），repo=" + service.repoPath)
        }

        popover = NSPopover()
        popover.behavior = .transient
        popover.animates = true
        let host = NSHostingController(rootView: PanelView(model: model))
        host.sizingOptions = [.preferredContentSize, .intrinsicContentSize]
        popover.contentViewController = host

        model.onQuit = { NSApp.terminate(nil) }
        model.onStartService = { [weak self] in self?.ensureService() }

        // 通知由应用自己的 bundle 投递；服务端只通过 SSE 发 notification 事件。
        Notifier.shared.prepare()
        EventStream.shared.onEvent = { [weak self] event in
            if let type = event["type"] as? String, type == "status" || type == "preferences" {
                DispatchQueue.main.async { [weak self] in
                    self?.model.status?.capture = false
                    Task { await self?.model.refresh() }
                }
                return
            }
            guard let type = event["type"] as? String, type == "notification",
                  let data = event["data"] as? [String: Any],
                  let body = data["body"] as? String else { return }
            Notifier.shared.notify(
                title: data["title"] as? String ?? "拾影 Seen",
                subtitle: data["subtitle"] as? String ?? "",
                body: body
            )
        }
        EventStream.shared.start()

        // 收到 SIGTERM/SIGINT（例如注销、系统关机）时也停掉自己拉起的服务进程
        for sig in [SIGTERM, SIGINT] {
            signal(sig, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            source.setEventHandler { [weak self] in
                self?.service.stopIfSpawnedByUs()
                NSApp.terminate(nil)
            }
            source.resume()
            signalSources.append(source)
        }

        Task {
            await model.refresh()
            if model.status == nil {
                ensureService()
            } else {
                log("服务已在运行：" + (model.status?.lastTitle ?? "无最近视频"))
            }
        }

        timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in
            guard let self else { return }
            Task { await self.model.refresh() }
            self.model.refreshAutoStart()
        }

        // 前台窗口快照由菜单栏应用自己写（TCC 归属 Seen），服务端只读文件，
        // 避免内嵌 node 子进程被 macOS 当成另一个未授权程序。
        let axSnapshotPath = NSHomeDirectory() + "/.seen/state/foreground.json"
        axTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            guard let self else { return }
            self.statusItem.button?.title = self.model.status?.todayHint == true ? "·" : ""
            self.statusItem.button?.imagePosition = .imageLeading
            self.statusItem.length = self.model.status?.todayHint == true ? 32 : NSStatusItem.squareLength
            guard let status = self.model.status, status.polling, status.capture, !status.readOnly else { return }
            AXReader.writeSnapshot(to: axSnapshotPath, allowed: status.captureApps)
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        timer?.invalidate()
        axTimer?.invalidate()
        EventStream.shared.stop()
        service.stopIfSpawnedByUs()
    }

    @objc private func togglePopover() {
        guard let button = statusItem.button else { return }
        if popover.isShown {
            popover.performClose(nil)
            return
        }
        Task { await model.refresh() }
        model.refreshAutoStart()
        popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func ensureService() {
        guard model.status == nil else { return }
        _ = service.startIfNeeded()
        Task {
            for _ in 0..<20 {
                try? await Task.sleep(nanoseconds: 500_000_000)
                await model.refresh()
                if model.status != nil { return }
            }
        }
    }
}
