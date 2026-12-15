import Foundation

/// 订阅本地服务的 SSE，把服务端事件转给菜单栏应用。
/// 这样服务端可以继续用 Node 处理业务，通知由应用自己的 bundle 身份投递。
final class EventStream: NSObject, URLSessionDataDelegate {
    static let shared = EventStream()

    private static let maxBufferSize = 1024 * 1024
    private let stateQueue = DispatchQueue(label: "com.zayn0101.seen.event-stream")
    private let delegateQueue: OperationQueue
    private var session: URLSession!
    private var task: URLSessionDataTask?
    private var buffer = Data()
    private var stopped = true
    private var connectionGeneration = 0
    private var taskGeneration = 0
    private var reconnectWork: DispatchWorkItem?
    private var eventHandler: (([String: Any]) -> Void)?

    var onEvent: (([String: Any]) -> Void)? {
        get { stateQueue.sync { eventHandler } }
        set { stateQueue.sync { eventHandler = newValue } }
    }

    override init() {
        let queue = OperationQueue()
        queue.name = "com.zayn0101.seen.event-stream.delegate"
        queue.maxConcurrentOperationCount = 1
        queue.underlyingQueue = stateQueue
        delegateQueue = queue
        super.init()
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 60 * 60 * 24
        config.timeoutIntervalForResource = 60 * 60 * 24
        session = URLSession(configuration: config, delegate: self, delegateQueue: delegateQueue)
    }

    func start() {
        stateQueue.sync {
            stopped = false
            SeenLog.write("SSE：启动事件订阅")
            connect()
        }
    }

    func stop() {
        stateQueue.sync {
            stopped = true
            connectionGeneration &+= 1
            reconnectWork?.cancel()
            reconnectWork = nil
            task?.cancel()
            task = nil
            taskGeneration = connectionGeneration
            buffer.removeAll(keepingCapacity: true)
            SeenLog.write("SSE：停止事件订阅")
        }
    }

    /// 只在 stateQueue 上调用。每次建立连接都会推进代次，旧回调凭代次和 task 身份被丢弃。
    private func connect() {
        guard !stopped else { return }
        reconnectWork?.cancel()
        reconnectWork = nil
        task?.cancel()
        task = nil
        connectionGeneration &+= 1
        let generation = connectionGeneration
        let base = API.base.appendingPathComponent("api/events")
        var components = URLComponents(url: base, resolvingAgainstBaseURL: false)
        components?.queryItems = [URLQueryItem(name: "view", value: "menubar")]
        guard let url = components?.url else {
            scheduleReconnect(for: generation)
            return
        }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.timeoutInterval = 60 * 60 * 24
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        buffer.removeAll(keepingCapacity: true)
        let next = session.dataTask(with: request)
        task = next
        taskGeneration = generation
        next.resume()
        SeenLog.write("SSE：连接 " + url.absoluteString)
    }

    private func scheduleReconnect(for generation: Int) {
        guard !stopped, generation == connectionGeneration else { return }
        reconnectWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            guard !self.stopped,
                  self.connectionGeneration == generation,
                  self.task == nil else { return }
            self.connect()
        }
        reconnectWork = work
        stateQueue.asyncAfter(deadline: .now() + 3, execute: work)
    }

    private func isCurrent(_ dataTask: URLSessionDataTask) -> Bool {
        !stopped && task === dataTask && taskGeneration == connectionGeneration
    }

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        guard isCurrent(dataTask) else {
            completionHandler(.cancel)
            return
        }
        guard let http = response as? HTTPURLResponse else {
            SeenLog.write("SSE：收到非 HTTP 响应，断开重连")
            completionHandler(.cancel)
            return
        }
        SeenLog.write("SSE：HTTP " + String(http.statusCode))
        guard (200...299).contains(http.statusCode) else {
            SeenLog.write("SSE：HTTP 状态异常，断开重连")
            completionHandler(.cancel)
            return
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard isCurrent(dataTask) else { return }
        buffer.append(data)
        drainEvents(generation: taskGeneration)
        if buffer.count > Self.maxBufferSize {
            SeenLog.write("SSE：缓冲超过 1MB 上限，断开重连")
            resetConnection()
        }
    }

    private func drainEvents(generation: Int) {
        while let separator = nextSeparator(in: buffer) {
            let chunk = buffer.subdata(in: buffer.startIndex..<separator.lowerBound)
            buffer.removeSubrange(buffer.startIndex..<separator.upperBound)
            guard let text = String(data: chunk, encoding: .utf8) else { continue }
            var dataLines: [String] = []
            for rawLine in text.split(separator: "\n", omittingEmptySubsequences: false) {
                let line = rawLine.hasSuffix("\r") ? rawLine.dropLast() : rawLine
                guard line.hasPrefix("data:") else { continue }
                let value = line.dropFirst(5)
                dataLines.append(value.hasPrefix(" ") ? String(value.dropFirst()) : String(value))
            }
            guard !dataLines.isEmpty else { continue }
            let json = dataLines.joined(separator: "\n")
            guard let data = json.data(using: .utf8),
                  let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
            if let type = object["type"] as? String, type == "notification" {
                SeenLog.write("SSE：收到 notification 事件")
            }
            deliver(object, generation: generation)
        }
    }

    private func nextSeparator(in data: Data) -> Range<Data.Index>? {
        let lf = data.range(of: Data("\n\n".utf8))
        let crlf = data.range(of: Data("\r\n\r\n".utf8))
        switch (lf, crlf) {
        case let (left?, right?):
            return left.lowerBound <= right.lowerBound ? left : right
        case let (left?, nil):
            return left
        case let (nil, right?):
            return right
        default:
            return nil
        }
    }

    private func deliver(_ object: [String: Any], generation: Int) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            let handler = self.stateQueue.sync { () -> (([String: Any]) -> Void)? in
                guard !self.stopped, self.connectionGeneration == generation else { return nil }
                return self.eventHandler
            }
            handler?(object)
        }
    }

    private func resetConnection() {
        let generation = connectionGeneration
        task?.cancel()
        task = nil
        buffer.removeAll(keepingCapacity: true)
        scheduleReconnect(for: generation)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let dataTask = task as? URLSessionDataTask,
              let active = self.task,
              active === dataTask,
              taskGeneration == connectionGeneration else { return }
        self.task = nil
        buffer.removeAll(keepingCapacity: true)
        guard !stopped else { return }
        if let error {
            SeenLog.write("SSE：连接断开 " + error.localizedDescription + "，3 秒后重连")
        } else {
            SeenLog.write("SSE：连接结束，3 秒后重连")
        }
        scheduleReconnect(for: connectionGeneration)
    }
}
