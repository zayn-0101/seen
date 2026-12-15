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
    @Published var clipboardFeedback: String?
    @Published var clipboardBusy = false
    private var clipboardTaskId: String?
    private var clipboardEarlyTerminal: ServiceTask?

    var onQuit: (() -> Void)?
    var onStartService: (() -> Void)?
    var onCapturePolicyChange: ((ServiceStatus?) -> Void)?
    var onCaptureRevoked: (() -> Void)?
    private var consecutiveRefreshFailures = 0

    func refresh() async {
        do {
            let snapshot = try await API.status()
            await MainActor.run {
                // 暂时断开连接时保留最近一次外观，避免面板在重连时闪回默认色。
                self.appearance = snapshot.appearance
                self.status = snapshot
                self.errorText = nil
                self.consecutiveRefreshFailures = 0
                self.onCapturePolicyChange?(snapshot)
            }
        } catch {
            let text: String
            if let serviceError = error as? ServiceError {
                text = serviceError.errorDescription ?? "无法连接服务"
            } else {
                text = error.localizedDescription
            }
            await MainActor.run {
                self.consecutiveRefreshFailures += 1
                self.errorText = text
                // 单次超时先保留旧快照，避免面板和状态闪烁；连续两次失败才置离线。
                if self.status == nil || self.consecutiveRefreshFailures >= 2 {
                    self.status = nil
                    self.onCapturePolicyChange?(nil)
                }
            }
        }
    }

    /// 收到服务端状态/偏好事件时立刻撤销 AX 采集权限；不改 UI 状态，随后由 refresh 同步最新快照。
    func revokeCapture() {
        onCaptureRevoked?()
    }

    /// 消费服务端单对象 llm 事件（只保留客户端展示需要的字段）。
    func applyLlmEvent(_ data: [String: Any]) {
        guard var current = status else { return }
        if let configured = data["configured"] as? Bool { current.llmConfigured = configured }
        if let usable = data["modelUsable"] as? Bool {
            current.llmUsable = usable
        } else if let ok = data["ok"] as? Bool {
            current.llmUsable = ok && current.llmConfigured
        }
        if let model = data["model"] as? String { current.llmModel = model }
        if let detail = data["detail"] as? String { current.llmDetail = detail }
        if let source = data["source"] as? String { current.llmSource = source }
        status = current
    }

    /// W3.4：本方法只由「收录剪贴板链接」按钮的用户点击 action 调用。
    /// 隐私边界：NSPasteboard.general 只在这里的用户点击中同步读取一次；
    /// 不在 onAppear、启动、轮询或任何后台时机预读，也不监听剪贴板变化。
    func captureClipboardLink() {
        guard !clipboardBusy else { return }
        guard let current = status, !current.readOnly else {
            clipboardFeedback = "只读模式，不能收录链接"
            return
        }
        let raw = NSPasteboard.general.string(forType: .string) ?? ""
        let link: String
        switch ClipboardLinkCheck.check(raw) {
        case .unsupported(let message):
            clipboardFeedback = message
            return
        case .supported(let value):
            link = value
        }
        clipboardBusy = true
        clipboardTaskId = nil
        clipboardEarlyTerminal = nil
        clipboardFeedback = "正在提交剪贴板链接…"
        TaskCenter.shared.onTerminal = { [weak self] task in
            guard let self else { return }
            if let activeId = self.clipboardTaskId {
                if activeId == task.taskId { self.finishClipboardTask(task) }
            } else if self.clipboardBusy {
                self.clipboardEarlyTerminal = task
            }
        }
        Task {
            do {
                // W2.7 异步受理：只传单个 url，不传 force/userConfirmed，绝不调用同步 /api/scan。
                let reply = try await API.acceptQueue(url: link)
                await MainActor.run { self.handleClipboardAccept(reply) }
            } catch {
                await MainActor.run {
                    self.clipboardFeedback = "提交失败：" + error.localizedDescription
                    self.clipboardBusy = false
                }
            }
        }
    }

    private func handleClipboardAccept(_ reply: QueueAcceptResponse) {
        clipboardFeedback = ClipboardAcceptance.feedback(for: reply)
        guard reply.accepted, let taskId = reply.taskId, !taskId.isEmpty else {
            clipboardBusy = false
            return
        }
        clipboardTaskId = taskId
        if let early = clipboardEarlyTerminal, early.taskId == taskId { finishClipboardTask(early) }
    }

    private func finishClipboardTask(_ task: ServiceTask) {
        clipboardFeedback = ClipboardAcceptance.feedback(for: task) ?? clipboardFeedback
        clipboardBusy = false
        clipboardTaskId = nil
        clipboardEarlyTerminal = nil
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
    private var uiTimer: Timer?
    private let axQueue = DispatchQueue(label: "com.zayn0101.seen.ax-snapshot")
    private var axTimer: DispatchSourceTimer?
    private var axInFlight = false
    private var axGeneration: UInt64 = 0
    private var captureAllowed = false
    private var captureApps = Set<String>()
    private let axSnapshotPath = NSHomeDirectory() + "/.seen/state/foreground.json"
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
        model.onCapturePolicyChange = { [weak self] status in self?.applyCapturePolicy(status) }
        model.onCaptureRevoked = { [weak self] in self?.revokeCapture() }

        // 通知由应用自己的 bundle 投递；服务端只通过 SSE 发 notification 事件。
        Notifier.shared.prepare()
        EventStream.shared.onEvent = { [weak self] event in
            guard let type = event["type"] as? String else { return }
            if type == "status" || type == "preferences" {
                DispatchQueue.main.async { [weak self] in
                    // 先同步撤销 AX 权限，避免旧快照继续落盘；界面快照留给 refresh 更新，不闪烁。
                    self?.model.revokeCapture()
                    Task { await self?.model.refresh() }
                }
                return
            }
            if type == "llm" {
                guard let data = event["data"] as? [String: Any] else { return }
                DispatchQueue.main.async { [weak self] in
                    self?.model.applyLlmEvent(data)
                }
                return
            }
            guard type == "notification",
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
        uiTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            self?.updateStatusItemIndicator()
        }
        updateStatusItemIndicator()
        axQueue.async { [weak self] in self?.startAXTimer() }
    }

    func applicationWillTerminate(_ notification: Notification) {
        timer?.invalidate()
        uiTimer?.invalidate()
        axQueue.sync {
            axTimer?.setEventHandler {}
            axTimer?.cancel()
            axTimer = nil
            axGeneration &+= 1
            captureAllowed = false
        }
        EventStream.shared.stop()
        service.stopIfSpawnedByUs()
    }

    private func updateStatusItemIndicator() {
        let hint = model.status?.todayHint == true
        statusItem.button?.title = hint ? "·" : ""
        statusItem.button?.imagePosition = .imageLeading
        statusItem.length = hint ? 32 : NSStatusItem.squareLength
    }

    /// 后台 AX 队列只认独立维护的许可与代次，不直接读取主线程的 UI 状态。
    private func applyCapturePolicy(_ status: ServiceStatus?) {
        let allowed = status.map { $0.polling && $0.capture && !$0.readOnly } ?? false
        let apps = status?.captureApps ?? []
        axQueue.async { [weak self] in
            guard let self else { return }
            if self.captureAllowed != allowed || self.captureApps != apps {
                self.axGeneration &+= 1
            }
            self.captureAllowed = allowed
            self.captureApps = apps
        }
    }

    /// 暂停或偏好变更事件到达时立刻撤权，不等下一次状态请求。
    private func revokeCapture() {
        axQueue.sync {
            axGeneration &+= 1
            captureAllowed = false
        }
    }

    private func startAXTimer() {
        let timer = DispatchSource.makeTimerSource(queue: axQueue)
        timer.schedule(deadline: .now() + 1, repeating: 1, leeway: .milliseconds(100))
        timer.setEventHandler { [weak self] in self?.axTick() }
        axTimer = timer
        timer.resume()
    }

    private func axTick() {
        guard captureAllowed, !axInFlight else { return }
        let generation = axGeneration
        let allowed = captureApps
        axInFlight = true
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let snapshot = AXReader.frontResult(allowed: allowed)
            guard let self else { return }
            self.axQueue.async { [weak self] in
                guard let self else { return }
                self.axInFlight = false
                self.writeAXSnapshot(snapshot, generation: generation)
            }
        }
    }

    /// 必须在 axQueue 上调用；写盘前再次核对许可与代次，暂停期间完成的 AX 读取也不落盘。
    private func writeAXSnapshot(_ snapshot: [String: Any], generation: UInt64) {
        guard captureAllowed, axGeneration == generation else { return }
        var result = snapshot
        result["updatedAt"] = Int(Date().timeIntervalSince1970 * 1000)
        guard JSONSerialization.isValidJSONObject(result),
              let data = try? JSONSerialization.data(withJSONObject: result, options: []) else { return }
        let url = URL(fileURLWithPath: axSnapshotPath)
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: url, options: .atomic)
        } catch {
            // 权限或磁盘问题不阻塞菜单栏；服务端会回退到自己的读取路径。
        }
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
