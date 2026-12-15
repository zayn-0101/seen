import Foundation
import Combine

/// 仅接收本机服务提供的两组 sRGB 色值。旧版服务没有此字段。
struct PanelAppearance {
    let mode: String
    let light: [String: UInt32]
    let dark: [String: UInt32]

    init?(_ data: Any?) {
        guard let values = data as? [String: Any],
              let mode = values["mode"] as? String,
              let light = values["light"] as? [String: String],
              let dark = values["dark"] as? [String: String] else { return nil }
        func rgb(_ hex: String) -> UInt32? {
            guard hex.count == 7, hex.first == "#" else { return nil }
            return UInt32(hex.dropFirst(), radix: 16)
        }
        self.mode = mode
        self.light = light.compactMapValues(rgb)
        self.dark = dark.compactMapValues(rgb)
    }
}

/// 本地服务的只读快照（只解析面板需要的字段）。
struct ServiceStatus {
    var appearance: PanelAppearance?
    var polling = false
    var readOnly = false
    var ok = false
    var intervalMs = 15000
    var lastTitle: String?
    var lastRunAt: Date?
    var outputDir: String?
    var vaultPath: String?
    var noteRoot: String?
    var subjects: [(name: String, videos: Int)] = []
    var todayTitle = ""
    var todayPath = ""
    var todayHint = false
    var capture = true
    var captureApps = Set<String>()
    var cardCount: Int?
    var cardLabel: String {
        guard let count = cardCount, count > 0 else { return "轻复习" }
        return "轻复习 · \(count) 题"
    }
    var pendingCount = 0
    var llmConfigured = true
    var llmUsable = true
    var llmModel = ""
    var llmDetail = ""
    var llmSource = ""
    var tasks: [ServiceTask] = []
}

/// W2.7 后台整理任务快照（来自 task SSE 事件或 status.tasks）。
struct ServiceTask: Equatable {
    let taskId: String
    let state: String
    let title: String
    let source: String
    let outcome: String
    let notePath: String?
    let warnings: [String]
    let message: String
    let createdAt: Double
    let updatedAt: Double
    let guidance: String

    static let terminalStates: Set<String> = ["committed", "unchanged", "partial", "cancelled", "failed", "recovery-required"]

    var isActive: Bool { !ServiceTask.terminalStates.contains(state) }

    var stateLabel: String {
        switch state {
        case "queued": return "排队中"
        case "preparing": return "准备中"
        case "ready-to-commit": return "待提交"
        case "committing": return "提交中"
        case "committed": return "已完成"
        case "unchanged": return "无变化"
        case "cancelled": return "已取消"
        case "failed": return "失败"
        case "partial": return "部分完成 · 请核对"
        case "recovery-required": return "需要恢复 · 请勿重试"
        default: return state
        }
    }

    var guidanceText: String? {
        if !guidance.isEmpty { return guidance }
        if state == "recovery-required" {
            return "笔记正文已写入，但学习档案提交失败。请按恢复指引确认并修复学习档案；恢复完成前不要再次写入，也不要把本任务当普通失败自动重试。"
        }
        if state == "partial" {
            return "任务产生了部分可观察副作用：请先检查已经写入的笔记和状态，再决定是否继续。系统不会自动重试。"
        }
        return nil
    }

    init?(_ data: Any?) {
        guard let value = data as? [String: Any],
              let taskId = value["taskId"] as? String, !taskId.isEmpty,
              let state = value["state"] as? String else { return nil }
        self.taskId = taskId
        self.state = state
        self.title = value["title"] as? String ?? ""
        self.source = value["source"] as? String ?? ""
        self.outcome = value["outcome"] as? String ?? ""
        self.notePath = value["notePath"] as? String
        self.warnings = value["warnings"] as? [String] ?? []
        self.message = value["message"] as? String ?? ""
        self.createdAt = (value["createdAt"] as? NSNumber)?.doubleValue ?? 0
        self.updatedAt = (value["updatedAt"] as? NSNumber)?.doubleValue ?? 0
        let recovery = value["recovery"] as? [String: Any]
        self.guidance = recovery?["guidance"] as? String ?? ""
    }
}

/// W3.4 菜单栏剪贴板快捕的本地链接判定。只处理调用方传入的文本，不读取剪贴板。
enum ClipboardLinkCheck: Equatable {
    case supported(String)
    case unsupported(String)

    private static func validYouTubeID(_ value: String) -> Bool {
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-")
        return value.count == 11 && value.unicodeScalars.allSatisfy { allowed.contains($0) }
    }

    static func check(_ raw: String) -> ClipboardLinkCheck {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return .unsupported("剪贴板里没有链接") }
        guard !text.contains(where: { $0.isWhitespace }) else { return .unsupported("一次只能收录一个链接") }
        let hasScheme = text.range(of: "^[a-z][a-z0-9+.-]*://", options: [.regularExpression, .caseInsensitive]) != nil
        let candidate = hasScheme ? text : "https://" + text
        guard let components = URLComponents(string: candidate),
              let url = components.url,
              let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = url.host?.lowercased(), !host.isEmpty else {
            return .unsupported("不支持：不是有效的网页链接")
        }
        let path = url.path.lowercased()

        let youtubeHost = host == "youtube.com" || host.hasSuffix(".youtube.com")
            || host == "youtube-nocookie.com" || host.hasSuffix(".youtube-nocookie.com")
            || host == "youtu.be" || host.hasSuffix(".youtu.be")
        if youtubeHost {
            if path.hasPrefix("/shorts/") { return .unsupported("不支持：YouTube Shorts 短视频") }
            if host == "youtu.be" || host.hasSuffix(".youtu.be") {
                let first = path.split(separator: "/").first.map(String.init) ?? ""
                if validYouTubeID(first) { return .supported(text) }
            }
            if let v = components.queryItems?.first(where: { $0.name == "v" })?.value, validYouTubeID(v) {
                return .supported(text)
            }
            for prefix in ["/embed/", "/live/"] where path.hasPrefix(prefix) {
                let rest = path.dropFirst(prefix.count).split(separator: "/").first.map(String.init) ?? ""
                if validYouTubeID(rest) { return .supported(text) }
            }
            return .unsupported("不支持：不是 YouTube 普通视频链接")
        }

        let douyinHost = host == "douyin.com" || host.hasSuffix(".douyin.com")
            || host == "iesdouyin.com" || host.hasSuffix(".iesdouyin.com")
        if douyinHost {
            if path == "/jingxuan" || path.hasPrefix("/jingxuan/") { return .supported(text) }
            return .unsupported("不支持：只支持抖音精选链接，普通抖音 /video 视频不支持")
        }

        if host == "bilibili.com" || host.hasSuffix(".bilibili.com") || host == "b23.tv" || host.hasSuffix(".b23.tv") {
            return .supported(text)
        }
        return .unsupported("不支持：只支持 B站、YouTube 普通视频和抖音精选链接")
    }
}

/// POST /api/queue/accept 的原始回执。202 才是已入队；其余状态由调用方按码展示。
struct QueueAcceptResponse: Equatable {
    let statusCode: Int
    let taskId: String?
    let state: String
    let code: String
    let message: String

    var accepted: Bool { statusCode == 202 && taskId?.isEmpty == false }
}

/// W3.4 用统一文案把 HTTP 回执和 task 终态映射为菜单栏反馈；任务终态不会自动重试。
enum ClipboardAcceptance {
    static func feedback(for response: QueueAcceptResponse) -> String {
        let message = response.message
        if response.accepted {
            let state = response.state.isEmpty ? "queued" : response.state
            return "已入队（\(state)）：任务 \(response.taskId ?? "")"
        }
        if response.statusCode == 409 && (response.code == "duplicate" || message.contains("已存在") || message.contains("已经有笔记")) {
            return "已存在：" + (message.isEmpty ? "该视频已经有笔记" : message)
        }
        if response.code == "pending-confirmation" || message.contains("待确认") || message.contains("确认仍要整理") {
            return "待确认：" + (message.isEmpty ? "这个视频需要确认后才整理" : message)
        }
        if response.statusCode == 400 || response.code == "unsupported-source" || response.code == "youtube-shorts"
            || response.code == "douyin-not-jingxuan" || message.contains("不支持") || message.contains("无法识别视频来源") {
            return "不支持：" + (message.isEmpty ? "剪贴板里的链接不受支持" : message)
        }
        if response.statusCode == 429 || response.code == "queue-full" { return "队列已满：" + message }
        if response.code == "read-only" { return "只读模式：" + message }
        if message.isEmpty { return "无法加入整理队列（HTTP \(response.statusCode)）" }
        return message
    }

    static func feedback(for task: ServiceTask) -> String? {
        let message = task.message.isEmpty ? task.stateLabel : task.message
        switch task.state {
        case "unchanged":
            if task.message.contains("确认") { return "待确认：" + message }
            return "已存在：" + message
        case "failed":
            if task.message.contains("不支持") || task.message.contains("无法识别视频来源")
                || task.message.contains("YouTube Shorts") || task.message.contains("只处理抖音精选") || task.message.contains("只支持") {
                return "不支持：" + message
            }
            return "整理失败：" + message
        case "cancelled":
            return "已取消：" + message
        case "partial", "recovery-required":
            return "需要恢复：" + (task.guidanceText ?? message)
        case "committed":
            return "已完成：" + (task.notePath ?? message)
        default:
            return nil
        }
    }
}

/// 菜单栏侧的任务状态中心：消费 task/stats SSE，也接收 5 秒刷新带来的 status.tasks。
final class TaskCenter: ObservableObject, @unchecked Sendable {
    static let shared = TaskCenter()

    @Published private(set) var activeTasks: [ServiceTask] = []
    @Published private(set) var notice: ServiceTask?
    @Published private(set) var statLines: [String: String] = [:]
    @Published var actionMessage: String?
    /// W3.4 剪贴板受理任务结束时的回调（主队列调用）。
    var onTerminal: ((ServiceTask) -> Void)?

    private var activeById: [String: ServiceTask] = [:]
    private var attached = false

    func markAttached() -> Bool {
        if attached { return false }
        attached = true
        return true
    }

    func ingest(_ event: [String: Any]) {
        guard let type = event["type"] as? String else { return }
        if type == "task", let task = ServiceTask(event["data"]) {
            DispatchQueue.main.async { self.apply(task) }
            return
        }
        if type == "stats", let data = event["data"] as? [String: Any],
           let taskId = data["taskId"] as? String {
            var parts: [String] = []
            if let stage = data["stage"] as? String, !stage.isEmpty { parts.append("阶段：" + stage) }
            if let elapsed = (data["elapsedMs"] as? NSNumber)?.intValue, elapsed > 0 { parts.append(String(elapsed) + " ms") }
            if let outcome = data["outcome"] as? String, !outcome.isEmpty { parts.append("结果：" + outcome) }
            let line = parts.joined(separator: " · ")
            DispatchQueue.main.async { self.statLines[taskId] = line }
        }
    }

    private func apply(_ task: ServiceTask) {
        if task.isActive {
            activeById[task.taskId] = task
            if notice != nil { notice = nil }
            actionMessage = nil
        } else {
            activeById.removeValue(forKey: task.taskId)
            if task.state == "partial" || task.state == "recovery-required" { notice = task }
        }
        activeTasks = activeById.values.sorted { $0.createdAt < $1.createdAt }
        if !task.isActive { onTerminal?(task) }
    }

    func sync(from tasks: [ServiceTask]) {
        activeById = Dictionary(uniqueKeysWithValues: tasks.filter { $0.isActive }.map { ($0.taskId, $0) })
        activeTasks = activeById.values.sorted { $0.createdAt < $1.createdAt }
    }

    func statLine(for taskId: String) -> String { statLines[taskId] ?? "" }

    func dismissNotice() { notice = nil }

    func cancel(_ taskId: String) async {
        do {
            let message = try await API.cancelTask(taskId)
            DispatchQueue.main.async {
                self.actionMessage = message
                self.activeById.removeValue(forKey: taskId)
                self.activeTasks = self.activeById.values.sorted { $0.createdAt < $1.createdAt }
            }
        } catch {
            DispatchQueue.main.async { self.actionMessage = error.localizedDescription }
        }
    }
}

enum ServiceError: LocalizedError {
    case unreachable(String)
    case badResponse(String)

    var errorDescription: String? {
        switch self {
        case .unreachable(let detail): return "服务无法连接：" + detail
        case .badResponse(let detail): return "服务返回异常：" + detail
        }
    }
}

enum API {
    static let base: URL = {
        let env = ProcessInfo.processInfo.environment
        let host = (env["SEEN_HOST"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let loopback = ["::1", "[::1]"].contains(host) ? "[::1]" : host == "localhost" ? "localhost" : "127.0.0.1"
        let port = Int(env["SEEN_PORT"] ?? "") ?? 4780
        return URL(string: "http://\(loopback):\((1...65535).contains(port) ? port : 4780)")!
    }()


    private static func request(path: String, method: String, body: Data?) -> URLRequest {
        var req = URLRequest(url: base.appendingPathComponent(path))
        req.httpMethod = method
        req.timeoutInterval = 4
        if let body {
            req.httpBody = body
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return req
    }

    static func status(timeout: TimeInterval = 4) async throws -> ServiceStatus {
        var req = request(path: "/api/status", method: "GET", body: nil)
        req.url = req.url?.appending(queryItems: [URLQueryItem(name: "view", value: "menubar")])
        req.timeoutInterval = timeout
        do {
            let (data, response) = try await URLSession.shared.data(for: req)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                throw ServiceError.badResponse("HTTP \(String(describing: (response as? HTTPURLResponse)?.statusCode))")
            }
            return try parse(data)
        } catch let error as ServiceError {
            throw error
        } catch {
            throw ServiceError.unreachable(error.localizedDescription)
        }
    }

    static func cancelTask(_ taskId: String) async throws -> String {
        let body = try JSONSerialization.data(withJSONObject: ["taskId": taskId])
        let req = request(path: "/api/queue/cancel", method: "POST", body: body)
        let (data, response) = try await URLSession.shared.data(for: req)
        let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        guard let http = response as? HTTPURLResponse else { throw ServiceError.badResponse("取消任务失败") }
        if http.statusCode == 200 { return object["message"] as? String ?? "整理任务已取消" }
        throw ServiceError.badResponse(object["message"] as? String ?? object["error"] as? String ?? "无法取消任务")
    }

    /// W2.7 的异步受理入口：只提交单个 url，绝不传 force/userConfirmed，也不调用 /api/scan。
    static func acceptQueue(url: String) async throws -> QueueAcceptResponse {
        let body = try JSONSerialization.data(withJSONObject: ["url": url])
        let req = request(path: "/api/queue/accept", method: "POST", body: body)
        do {
            let (data, response) = try await URLSession.shared.data(for: req)
            guard let http = response as? HTTPURLResponse else {
                throw ServiceError.badResponse("异步受理无响应")
            }
            let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
            return QueueAcceptResponse(statusCode: http.statusCode,
                                       taskId: object["taskId"] as? String,
                                       state: object["state"] as? String ?? "",
                                       code: object["code"] as? String ?? "",
                                       message: object["message"] as? String ?? object["error"] as? String ?? "")
        } catch let error as ServiceError {
            throw error
        } catch {
            throw ServiceError.unreachable(error.localizedDescription)
        }
    }

    static func setStarted(_ started: Bool) async throws {
        var req = request(path: "/api/config", method: "POST", body: try JSONSerialization.data(withJSONObject: ["started": started]))
        req.timeoutInterval = 5
        let (data, response) = try await URLSession.shared.data(for: req)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
            let text = String(data: data, encoding: .utf8) ?? ""
            throw ServiceError.badResponse(text)
        }
    }

    static func nextTopic(_ path: String) async throws {
        let body = try JSONSerialization.data(withJSONObject: ["action": "next", "notePath": path])
        let req = request(path: "/api/today/feedback", method: "POST", body: body)
        let (_, response) = try await URLSession.shared.data(for: req)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            throw ServiceError.badResponse("今日内容已更新")
        }
    }

    static func review() async throws -> [String: Any] {
        var req = request(path: "/api/review", method: "POST", body: Data("{}".utf8))
        req.timeoutInterval = 30
        let (data, response) = try await URLSession.shared.data(for: req)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
            throw ServiceError.badResponse("生成回顾失败")
        }
        return (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    }

    static func check() async throws -> [[String: Any]] {
        var req = request(path: "/api/check", method: "POST", body: Data("{}".utf8))
        req.timeoutInterval = 30
        let (data, response) = try await URLSession.shared.data(for: req)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
            throw ServiceError.badResponse("诊断请求失败")
        }
        let object = try JSONSerialization.jsonObject(with: data)
        if let dict = object as? [String: Any], let checks = dict["checks"] as? [[String: Any]] {
            return checks
        }
        if let arr = object as? [[String: Any]] { return arr }
        return []
    }

    private static func parse(_ data: Data) throws -> ServiceStatus {
        var result = ServiceStatus()
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let status = root["status"] as? [String: Any],
              let ok = status["ok"] as? Bool else {
            throw ServiceError.badResponse("缺少有效的 status.ok 字段")
        }
        result.appearance = PanelAppearance(root["appearance"])
        if let today = status["today"] as? [String: Any] {
            result.todayTitle = today["title"] as? String ?? ""
            result.todayHint = today["hint"] as? Bool ?? false
            result.todayPath = today["notePath"] as? String ?? ""
            result.cardCount = today["cardCount"] as? Int
            result.capture = today["capture"] as? Bool ?? true
        }
        if let names = status["captureApps"] as? [String] {
            result.captureApps = Set(names.map { $0.lowercased() })
        }
        result.ok = ok
        result.polling = status["polling"] as? Bool ?? false
        result.readOnly = status["readOnly"] as? Bool ?? false
        result.intervalMs = status["pollIntervalMs"] as? Int ?? 15000
        result.outputDir = status["outputDir"] as? String
        result.vaultPath = status["vaultPath"] as? String
        result.noteRoot = status["noteRoot"] as? String
        result.pendingCount = status["pendingCount"] as? Int ?? 0
        result.lastTitle = status["lastTitle"] as? String
        if let ms = status["lastRunAt"] as? Double, ms > 0 {
            result.lastRunAt = Date(timeIntervalSince1970: ms / 1000)
        }
        if let llm = root["llm"] as? [String: Any] {
            result.llmConfigured = llm["configured"] as? Bool ?? true
            result.llmModel = llm["model"] as? String ?? ""
            result.llmDetail = llm["detail"] as? String ?? ""
            result.llmSource = llm["source"] as? String ?? ""
            if let usable = llm["modelUsable"] as? Bool {
                result.llmUsable = usable
            } else if let ok = llm["ok"] as? Bool {
                result.llmUsable = ok && result.llmConfigured
            } else {
                result.llmUsable = result.llmConfigured
            }
        }
        if let subjects = status["subjects"] as? [[String: Any]] {
            result.subjects = subjects.compactMap { item in
                guard let name = item["subject"] as? String, let count = item["videos"] as? Int else { return nil }
                return (name, count)
            }
        }
        if let tasks = status["tasks"] as? [[String: Any]] {
            result.tasks = tasks.compactMap { ServiceTask($0) }
        }
        return result
    }
}

/// 管理 Seen 本地服务进程：只在端口无响应时由菜单栏 app 拉起。
final class ServiceProcess {
    private var process: Process?
    private(set) var spawnedByUs = false
    private let logDirectory: URL

    init(logDirectory: URL? = nil) {
        self.logDirectory = logDirectory ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".seen")
    }

    /// 打包版的内置资源目录（Contents/Resources/app）；开发版返回 nil。
    var bundledResourcePath: String? {
        guard let res = Bundle.main.resourceURL else { return nil }
        let dir = res.appendingPathComponent("app").path
        guard FileManager.default.fileExists(atPath: dir + "/server/index.js") else { return nil }
        return dir
    }

    var repoPath: String {
        if let override = ProcessInfo.processInfo.environment["SEEN_REPO_PATH"], !override.isEmpty {
            return override
        }
        // 打包版优先用 app 内自带的代码，不依赖仓库位置。
        if let bundled = bundledResourcePath { return bundled }
        if let path = Bundle.main.object(forInfoDictionaryKey: "SeenRepoPath") as? String, !path.isEmpty, path != "__REPO_PATH__" {
            return path
        }
        return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Code/seen").path
    }

    /// 当前机器 CPU 架构对应的运行时后缀（arm64 / x64）。
    private var runtimeArchSuffix: String {
        var info = utsname()
        uname(&info)
        let machine = withUnsafePointer(to: &info.machine) {
            $0.withMemoryRebound(to: CChar.self, capacity: 1) { String(cString: $0) }
        }
        return machine == "arm64" ? "arm64" : "x64"
    }

    /// 优先用 app 内置的 Node 运行时（按架构挑）；开发版回退到 PATH 里的 node。
    var nodeBinary: String {
        if let res = Bundle.main.resourceURL {
            let runtimeDir = res.appendingPathComponent("runtime")
            let candidates = [
                runtimeDir.appendingPathComponent("node-\(runtimeArchSuffix)").path,
                runtimeDir.appendingPathComponent("node").path,
            ]
            for candidate in candidates where FileManager.default.isExecutableFile(atPath: candidate) {
                return candidate
            }
        }
        return "node"
    }

    var isRunning: Bool { process?.isRunning ?? false }

    func startIfNeeded() -> Bool {
        guard process?.isRunning != true else { return false }
        process = nil
        spawnedByUs = false
        let repo = repoPath
        guard FileManager.default.fileExists(atPath: repo + "/server/index.js") else { return false }

        let logDir = logDirectory
        try? FileManager.default.createDirectory(at: logDir, withIntermediateDirectories: true)
        let logURL = logDir.appendingPathComponent("server.log")

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/bin/zsh")
        proc.currentDirectoryURL = URL(fileURLWithPath: repo, isDirectory: true)
        proc.arguments = ["-lc", "exec \"$@\"", "seen-service", nodeBinary, "server/index.js", "--no-open"]
        // 菜单栏应用运行时由应用自己的通知中心投递，服务端不再走 osascript。
        var environment = ProcessInfo.processInfo.environment
        environment["SEEN_DISABLE_NOTIFY"] = "1"
        proc.environment = environment
        let out = FileHandle(forWritingAtPath: logURL.path) ?? {
            FileManager.default.createFile(atPath: logURL.path, contents: nil)
            return FileHandle(forWritingAtPath: logURL.path)
        }()
        if let out {
            _ = try? out.seekToEnd()
            proc.standardOutput = out
            proc.standardError = out
        }
        do {
            try proc.run()
            process = proc
            spawnedByUs = true
            return true
        } catch {
            return false
        }
    }

    func stopIfSpawnedByUs() {
        guard spawnedByUs, let process, process.isRunning else { return }
        process.terminate()
        spawnedByUs = false
    }
}
