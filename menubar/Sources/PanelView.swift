import SwiftUI

struct PanelView: View {
    @ObservedObject var model: AppModel
    @StateObject private var taskCenter = TaskCenter.shared
    @Environment(\.colorScheme) private var colorScheme

    private var scheme: ColorScheme {
        switch model.appearance?.mode {
        case "light": return .light
        case "dark": return .dark
        default: return colorScheme
        }
    }
    private var isDark: Bool { scheme == .dark }

    // 初次连接前或旧版服务使用松林暖白。
    private func color(_ key: String, _ light: UInt32, _ dark: UInt32) -> Color {
        let palette = isDark ? model.appearance?.dark : model.appearance?.light
        let rgb = palette?[key] ?? (isDark ? dark : light)
        return Color(.sRGB, red: Double(rgb >> 16) / 255,
                     green: Double((rgb >> 8) & 255) / 255, blue: Double(rgb & 255) / 255)
    }
    private var background: Color { color("bg", 0xfbfaf6, 0x1b1d20) }
    private var surface: Color { color("surfaceSoft", 0xf0f1e9, 0x303638) }
    private var ink: Color { color("ink", 0x252c2a, 0xf1f1e9) }
    private var secondary: Color { color("muted", 0x565f5b, 0xbdc7c3) }
    private var accent: Color { color("accent", 0x215c49, 0xa1d7bb) }
    private var onAccent: Color { color("onAccent", 0xfffffb, 0x112f25) }
    private var green: Color { isDark ? Color(red: 0.70, green: 0.88, blue: 0.72) : Color(red: 0.21, green: 0.43, blue: 0.28) }
    private var amber: Color { isDark ? Color(red: 0.96, green: 0.79, blue: 0.54) : Color(red: 0.53, green: 0.32, blue: 0.04) }
    private var red: Color { isDark ? Color(red: 1, green: 0.68, blue: 0.62) : Color(red: 0.63, green: 0.17, blue: 0.14) }
    private var rule: Color { color("line", 0xdddfd5, 0x424b4a) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            divider.padding(.vertical, 12)

            if let status = model.status {
                if !status.todayTitle.isEmpty {
                    Text("今日重温").font(.caption).foregroundStyle(secondary)
                    Text(status.todayTitle)
                        .font(.headline).lineLimit(2).padding(.vertical, 6)
                        .help(status.todayTitle)
                    HStack(spacing: 6) {
                        actionButton("打开看看", icon: "book") { model.page("today") }
                        actionButton("换一条", icon: "shuffle") { model.nextTopic() }
                            .disabled(status.readOnly || model.busy)
                        actionButton(status.cardLabel, icon: "rectangle.stack") { model.page("cards") }
                    }.padding(.bottom, 10)
                } else {
                    actionButton(status.cardLabel, icon: "rectangle.stack") { model.page("cards") }
                        .padding(.bottom, 10)
                }
                statusCard(status)
                if !status.llmConfigured {
                    unconfiguredBanner.padding(.top, 10)
                }
            } else {
                offlineCard
            }

            if let error = model.errorText, !error.isEmpty, model.status != nil {
                errorBanner(error).padding(.top, 8)
            }
            if let task = primaryTask {
                taskRow(task).padding(.top, 10)
            }
            if let notice = taskCenter.notice {
                taskNotice(notice).padding(.top, 8)
            }
            if let feedback = model.clipboardFeedback, !feedback.isEmpty {
                clipboardFeedbackText(feedback).padding(.top, 8)
            }

            if let note = model.note, !note.isEmpty {
                statusNote(note)
                    .padding(.top, 10)
            }

            if model.status == nil {
                primaryButton("启动服务", icon: "power") { model.startService() }
                    .padding(.top, 15)
            } else if model.status?.readOnly == true {
                Label("只读模式，可浏览笔记和复习卡片", systemImage: "lock")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 15)
            } else if model.status?.capture == false {
                primaryButton("仅手动收录 · 修改偏好", icon: "slider.horizontal.3", fill: surface, ink: secondary) {
                    model.page("preferences")
                }
                .padding(.top, 15)
            } else {
                primaryButton(pollingLabel, icon: model.status?.polling == true ? "pause.fill" : "play.fill", fill: pollingFill, ink: pollingInk) {
                    model.togglePolling()
                }
                .padding(.top, 15)
            }

            divider.padding(.vertical, 11)
            quickActions
            divider.padding(.vertical, 11)
            autoStartRow
            divider.padding(.vertical, 10)
            footer
        }
        .padding(18)
        .frame(width: 336)
        .fixedSize(horizontal: false, vertical: true)
        .background(background)
        .foregroundStyle(ink)
        .environment(\.colorScheme, scheme)
        .onAppear {
            taskCenter.attach()
            taskCenter.sync(from: model.status?.tasks ?? [])
        }
        .onReceive(model.$status) { status in
            taskCenter.sync(from: status?.tasks ?? [])
        }
    }

    private var primaryTask: ServiceTask? {
        if let first = taskCenter.activeTasks.first { return first }
        return model.status?.tasks.first { $0.isActive }
    }

    private var activeTaskCount: Int {
        let centerCount = taskCenter.activeTasks.count
        return centerCount > 0 ? centerCount : (model.status?.tasks.filter { $0.isActive }.count ?? 0)
    }

    private var header: some View {
        HStack(spacing: 10) {
            if let icon = NSImage(named: "BrandIcon") {
                Image(nsImage: icon)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 38, height: 38)
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text("拾影").font(.system(size: 17, weight: .bold))
                Text("Seen").font(.system(size: 10, weight: .medium)).foregroundStyle(secondary).tracking(0.8)
            }
            Spacer(minLength: 8)
            badge
        }
    }

    private var badge: some View {
        HStack(spacing: 6) {
            Circle().fill(badgeColor).frame(width: 6, height: 6)
            Text(badgeText).font(.system(size: 10.5, weight: .medium))
        }
        .foregroundStyle(badgeColor)
        .padding(.horizontal, 9)
        .padding(.vertical, 6)
        .background(badgeColor.opacity(isDark ? 0.16 : 0.1), in: Capsule())
        .accessibilityElement(children: .combine)
    }

    private var badgeText: String {
        guard let status = model.status else { return "服务未运行" }
        if status.readOnly { return "只读" }
        if status.pendingCount > 0 { return "待确认 \(status.pendingCount)" }
        if !status.capture { return "仅手动" }
        return status.polling ? "轮询中" : "已暂停"
    }

    private var badgeColor: Color {
        guard let status = model.status else { return red }
        if status.readOnly { return secondary }
        if status.pendingCount > 0 { return amber }
        if !status.capture { return secondary }
        return status.polling ? green : amber
    }

    private var pollingLabel: String {
        if model.busy { return "处理中…" }
        return pollingActive ? "暂停自动收录" : "开启自动收录"
    }

    private var pollingActive: Bool {
        model.status?.polling == true && model.status?.readOnly != true
    }

    private var pollingFill: Color {
        pollingActive ? accent : surface
    }

    private var pollingInk: Color {
        pollingActive ? onAccent : secondary
    }

    private func statusCard(_ status: ServiceStatus) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 7) {
                RoundedRectangle(cornerRadius: 1.5).fill(accent).frame(width: 3, height: 13)
                Text("最近处理").font(.system(size: 11, weight: .semibold))
                Spacer()
                if let last = status.lastRunAt {
                    Text(relative(last)).font(.system(size: 10)).foregroundStyle(secondary)
                }
            }
            if let title = status.lastTitle, !title.isEmpty {
                Text(title)
                    .font(.system(size: 13, weight: .semibold))
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .help(title)
            } else {
                Text("还没有处理过视频")
                    .font(.system(size: 12))
                    .foregroundStyle(secondary)
            }
            HStack(spacing: 12) {
                Label("\(status.subjects.count) 个学科", systemImage: "books.vertical")
                Label("\(status.intervalMs / 1000) 秒", systemImage: "clock")
            }
            .font(.system(size: 10.5))
            .foregroundStyle(secondary)
            if status.pendingCount > 0 {
                Button(action: { model.page("pending") }) {
                    Label("\(status.pendingCount) 个待确认", systemImage: "tray.full")
                        .font(.system(size: 10.5, weight: .medium))
                }
                .buttonStyle(.plain)
                .foregroundStyle(amber)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(surface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
    }

    private var unconfiguredBanner: some View {
        Button(action: { model.openSettings() }) {
            HStack(spacing: 6) {
                Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 11))
                Text("尚未配置模型，点此设置").font(.system(size: 11.5, weight: .medium))
                Spacer(minLength: 0)
                Image(systemName: "arrow.up.right").font(.system(size: 9, weight: .semibold))
            }
            .foregroundStyle(amber)
            .padding(.vertical, 8)
            .padding(.horizontal, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(amber.opacity(0.12), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    private var offlineCard: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text("本地服务没有在运行")
                .font(.system(size: 12.5, weight: .semibold))
            if let error = model.errorText, !error.isEmpty {
                Text(error)
                    .font(.system(size: 11))
                    .foregroundStyle(red)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text("启动服务后，拾影会在后台继续整理视频。")
                    .font(.system(size: 11))
                    .foregroundStyle(secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(red.opacity(0.09), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
    }

    private func errorBanner(_ error: String) -> some View {
        HStack(alignment: .top, spacing: 6) {
            Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 10.5))
            Text(error)
                .font(.system(size: 11))
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            Spacer(minLength: 0)
        }
        .foregroundStyle(red)
        .padding(.vertical, 8)
        .padding(.horizontal, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(red.opacity(0.09), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
    }

    private func taskRow(_ task: ServiceTask) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Image(systemName: "arrow.triangle.2.circlepath").font(.system(size: 10.5))
                Text(task.stateLabel).font(.system(size: 11, weight: .semibold))
                if activeTaskCount > 1 {
                    Text("等 \(activeTaskCount) 个任务").font(.system(size: 10)).foregroundStyle(secondary)
                }
                Spacer(minLength: 4)
                if task.state == "committing" {
                    Text("提交中，不可取消").font(.system(size: 10.5)).foregroundStyle(amber)
                } else {
                    Button("取消任务") { Task { await taskCenter.cancel(task.taskId) } }
                        .buttonStyle(.plain)
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(amber)
                }
            }
            if !task.title.isEmpty {
                Text(task.title).font(.system(size: 12, weight: .medium)).lineLimit(2)
            }
            let stat = taskCenter.statLine(for: task.taskId)
            if !stat.isEmpty { Text(stat).font(.system(size: 10)).foregroundStyle(secondary) }
            if let message = taskCenter.actionMessage, !message.isEmpty {
                Text(message).font(.system(size: 10.5)).foregroundStyle(amber)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(amber.opacity(0.12), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private func taskNotice(_ task: ServiceTask) -> some View {
        let recovery = task.state == "recovery-required"
        let tint = recovery ? red : amber
        return VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 10.5))
                Text(task.stateLabel).font(.system(size: 11.5, weight: .semibold))
                Spacer(minLength: 0)
                Button("知道了") { taskCenter.dismissNotice() }
                    .buttonStyle(.plain)
                    .font(.system(size: 10.5, weight: .medium))
            }
            if !task.title.isEmpty {
                Text(task.title).font(.system(size: 12, weight: .medium)).lineLimit(2)
            }
            if !task.message.isEmpty {
                Text(task.message).font(.system(size: 11)).fixedSize(horizontal: false, vertical: true)
            }
            if let guidance = task.guidanceText {
                Text(guidance).font(.system(size: 11)).fixedSize(horizontal: false, vertical: true)
            }
            if !task.warnings.isEmpty {
                Text(task.warnings.joined(separator: "；"))
                    .font(.system(size: 10.5)).fixedSize(horizontal: false, vertical: true)
            }
            Text("此任务不会自动重试。").font(.system(size: 10.5, weight: .semibold))
        }
        .foregroundStyle(tint)
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tint.opacity(0.09), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    @ViewBuilder
    private func statusNote(_ note: String) -> some View {
        let text = Text(note).font(.system(size: 11)).foregroundStyle(secondary)
        if note.count > 100 || note.split(separator: "\n", omittingEmptySubsequences: false).count > 4 {
            ScrollView {
                text.frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(height: 64)
        } else {
            text.fixedSize(horizontal: false, vertical: true)
        }
    }

    private func clipboardFeedbackText(_ text: String) -> some View {
        let tint = text.contains("不支持") || text.contains("失败") ? red : secondary
        return Text(text)
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(tint)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var quickActions: some View {
        VStack(spacing: 8) {
            HStack(spacing: 6) {
                actionButton("知识库", icon: "books.vertical") { model.page("knowledge") }
                    .disabled(model.status == nil)
                actionButton("笔记目录", icon: "folder") { model.openNotes() }
                    .disabled(model.status == nil)
                actionButton("本周回顾", icon: "calendar") { model.weeklyReview() }
                    .help("生成本周回顾并写入 Obsidian")
                    .disabled(model.busy || model.status?.readOnly == true || model.status == nil)
            }
            HStack(spacing: 6) {
                actionButton("添加视频", icon: "plus") { model.page("workspace") }
                    .disabled(model.status?.readOnly == true || model.status == nil)
                actionButton("运行诊断", icon: "stethoscope") { model.diagnose() }
                    .disabled(model.busy || model.status == nil)
                actionButton("设置", icon: "gearshape") { model.openSettings() }
                    .disabled(model.status == nil)
            }
            HStack(spacing: 6) {
                actionButton(model.clipboardBusy ? "正在收录剪贴板链接…" : "收录剪贴板链接", icon: "doc.on.clipboard") {
                    // 仅在用户点击的这个 action 内读取 NSPasteboard.general；面板出现、启动和轮询都不读。
                    model.captureClipboardLink()
                }
                .help("只读取点击这一刻的剪贴板文本，不会自动读取或监听剪贴板")
                .disabled(model.status == nil || model.status?.readOnly == true || model.clipboardBusy || model.busy)
            }
        }
    }

    private var autoStartRow: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 3) {
                Text("登录时自动启动").font(.system(size: 11.5, weight: .medium))
                Text(model.autoStart.detail)
                    .font(.system(size: 10))
                    .foregroundStyle(secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 6)
            Toggle("登录时自动启动", isOn: Binding(
                get: { model.autoStart.enabled },
                set: { model.setAutoStart($0) }
            ))
            .toggleStyle(.switch)
            .tint(accent)
            .labelsHidden()
        }
    }

    private var footer: some View {
        HStack {
            HStack(spacing: 6) {
                Circle().fill(model.status == nil ? red : green).frame(width: 5, height: 5)
                Text(model.status == nil ? "服务未运行" : "本地服务")
            }
            .font(.system(size: 10))
            .foregroundStyle(secondary)
            Spacer()
            Button("退出") { model.onQuit?() }
                .buttonStyle(.plain)
                .font(.system(size: 10.5, weight: .medium))
                .foregroundStyle(secondary)
        }
    }

    private var divider: some View { Rectangle().fill(rule).frame(height: 1) }

    private func primaryButton(_ title: String, icon: String, fill: Color? = nil, ink: Color? = nil, action: @escaping () -> Void) -> some View {
        let disabled = model.busy || model.status?.readOnly == true
        return Button(action: action) {
            HStack(spacing: 7) {
                Image(systemName: icon).font(.system(size: 11, weight: .semibold)).foregroundColor(ink ?? onAccent)
                Text(title).font(.system(size: 12.5, weight: .semibold)).foregroundColor(ink ?? onAccent)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 10)
            .background(fill ?? accent, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            .opacity(disabled ? 0.55 : 1)
        }
        .buttonStyle(.plain)
        .disabled(disabled)
    }

    private func actionButton(_ title: String, icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Image(systemName: icon).font(.system(size: 10.5, weight: .medium))
                Text(title).font(.system(size: 11, weight: .medium)).lineLimit(1)
            }
            .frame(maxWidth: .infinity, minHeight: 35)
            .background(surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    private func relative(_ date: Date) -> String {
        let formatter = RelativeDateTimeFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.unitsStyle = .short
        return formatter.localizedString(for: date, relativeTo: Date())
    }
}

private extension TaskCenter {
    /// 挂在 AppDelegate 既有的 EventStream 事件回调上，不覆盖原有 status/llm/notification 处理。
    func attach() {
        guard markAttached() else { return }
        let previous = EventStream.shared.onEvent
        EventStream.shared.onEvent = { [weak self] event in
            previous?(event)
            self?.ingest(event)
        }
    }
}
