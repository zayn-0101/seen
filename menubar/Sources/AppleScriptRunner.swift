import AppKit
import Foundation

/// 在 Seen 自己的进程里执行 AppleScript。
///
/// macOS 27 的辅助功能判定会检查真正发起 Apple Event 的二进制；
/// 从 Node 调 /usr/bin/osascript 时被检查的是 osascript，而不是 Seen，
/// 即使 Seen 已获授权也会报 -25211。菜单栏应用已经是签名的 Seen，
/// 用 --applescript 子进程执行同一段脚本，TCC 就会按 Seen 的授权判断。
enum AppleScriptRunner {
    static func run(_ source: String) -> Never {
        guard !source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            fputs("empty AppleScript\n", stderr)
            exit(2)
        }
        guard let script = NSAppleScript(source: source) else {
            fputs("cannot compile AppleScript\n", stderr)
            exit(2)
        }

        var error: NSDictionary?
        let result = script.executeAndReturnError(&error)
        if let error {
            let message = error["NSAppleScriptErrorMessage"] as? String
                ?? error["NSAppleScriptErrorBriefMessage"] as? String
                ?? "AppleScript error"
            let number = error["NSAppleScriptErrorNumber"] as? Int ?? 0
            printJSON(["ok": false, "error": message, "number": number])
            exit(1)
        }

        printJSON(["ok": true, "result": result.stringValue ?? ""])
        exit(0)
    }

    private static func printJSON(_ object: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: object),
              let text = String(data: data, encoding: .utf8) else {
            fputs("cannot encode AppleScript result\n", stderr)
            exit(2)
        }
        print(text)
    }
}
