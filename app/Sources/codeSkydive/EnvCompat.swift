import Foundation

/// Environment variable compatibility: CODESKYDIVE_* wins, legacy OPENSKYDIVE_* is the fallback.
enum AppEnv {
    static func get(_ key: String) -> String? {
        let env = ProcessInfo.processInfo.environment
        if let v = env[key] { return v }
        if key.hasPrefix("CODESKYDIVE_") { return env["OPENSKYDIVE_" + String(key.dropFirst(12))] }
        return nil
    }
}
