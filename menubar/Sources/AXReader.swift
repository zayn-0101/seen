import Foundation
import AppKit
import ApplicationServices

/// 原生 AX 读取：不经过 System Events，TCC 归属 Seen 自己。
enum AXReader {
    /// 读当前前台窗口，返回可 JSON 序列化的结果。
    static func frontResult(allowed: Set<String>? = nil) -> [String: Any] {
        var result: [String: Any] = [:]
        result["trusted"] = AXIsProcessTrusted()
        let app: AXUIElement
        var pid: pid_t = 0
        if let front = NSWorkspace.shared.frontmostApplication {
            pid = front.processIdentifier
            app = AXUIElementCreateApplication(pid)
            result["pid"] = Int(pid)
            result["app"] = front.localizedName ?? ""
        } else {
            let system = AXUIElementCreateSystemWide()
            var appRef: CFTypeRef?
            let appError = AXUIElementCopyAttributeValue(system, kAXFocusedApplicationAttribute as CFString, &appRef)
            guard appError == .success, let appRef else {
                result["ok"] = false
                result["error"] = "AXFocusedApplication error \(appError.rawValue)"
                result["code"] = Int(appError.rawValue)
                return result
            }
            app = appRef as! AXUIElement
            AXUIElementGetPid(app, &pid)
            result["pid"] = Int(pid)
            result["app"] = stringAttribute(app, kAXTitleAttribute) ?? ""
        }

        if let allowed, !allowed.contains((result["app"] as? String ?? "").lowercased()) {
            return ["ok": true, "trusted": AXIsProcessTrusted(), "app": "", "title": "", "url": ""]
        }
        var windowRef: CFTypeRef?
        let windowError = AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &windowRef)
        if windowError == .success, let windowRef {
            let window = windowRef as! AXUIElement
            result["title"] = stringAttribute(window, kAXTitleAttribute) ?? ""
            result["url"] = stringAttribute(window, "AXDocument") ?? ""
            result["ok"] = true
            return result
        }

        // 没有 focused window 时退回第一个窗口。
        var windowsRef: CFTypeRef?
        let windowsError = AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &windowsRef)
        if windowsError == .success, let windows = windowsRef as? [AXUIElement], let first = windows.first {
            result["title"] = stringAttribute(first, kAXTitleAttribute) ?? ""
            result["url"] = stringAttribute(first, "AXDocument") ?? ""
            result["ok"] = true
            return result
        }

        result["ok"] = false
        result["error"] = "AXFocusedWindow error \(windowError.rawValue)"
        result["code"] = Int(windowError.rawValue)
        return result
    }

    static func runFront() -> Never {
        emit(frontResult())
    }

    static func runTrusted() -> Never {
        emit(["ok": true, "trusted": AXIsProcessTrusted()])
    }

    /// 菜单栏应用自己每秒写一次前台快照，服务端只读文件，避免内嵌 node 的 TCC 归属问题。
    static func writeSnapshot(to path: String, allowed: Set<String>) {
        var result = frontResult(allowed: allowed)
        result["updatedAt"] = Int(Date().timeIntervalSince1970 * 1000)
        do {
            let data = try JSONSerialization.data(withJSONObject: result, options: [])
            let url = URL(fileURLWithPath: path)
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: url, options: .atomic)
        } catch {
            // 权限或磁盘问题不阻塞菜单栏；服务端会回退到自己的读取路径。
        }
    }

    private static func stringAttribute(_ element: AXUIElement, _ name: String) -> String? {
        var value: CFTypeRef?
        let error = AXUIElementCopyAttributeValue(element, name as CFString, &value)
        guard error == .success, let value else { return nil }
        if let text = value as? String { return text }
        if let url = value as? URL { return url.absoluteString }
        return nil
    }

    private static func emit(_ object: [String: Any]) -> Never {
        do {
            let data = try JSONSerialization.data(withJSONObject: object, options: [])
            FileHandle.standardOutput.write(data)
            exit(object["ok"] as? Bool == true ? 0 : 1)
        } catch {
            fputs("cannot encode AX result\n", stderr)
            exit(2)
        }
    }
}
