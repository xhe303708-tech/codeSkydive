// The service's state folder, found by the same rule as src/platform/statedir.js and the native helper:
// ~/.local/state/codeskydive, or Application Support when that cannot be created or written (a root-owned
// ~/.local, or a file where the folder should be). CODESKYDIVE_LOG_DIR overrides it, as in the service.
import Foundation

enum StateDir {
    static let url: URL = {
        if let dir = AppEnv.get("CODESKYDIVE_LOG_DIR") { return URL(fileURLWithPath: dir) }
        let home = FileManager.default.homeDirectoryForCurrentUser
        let next = home.appendingPathComponent(".local/state/codeskydive")
        let legacy = home.appendingPathComponent(".local/state/openskydive")
        let fm = FileManager.default
        var isNextDir: ObjCBool = false
        var isLegacyDir: ObjCBool = false
        let nextExists = fm.fileExists(atPath: next.path, isDirectory: &isNextDir) && isNextDir.boolValue
        let legacyExists = fm.fileExists(atPath: legacy.path, isDirectory: &isLegacyDir) && isLegacyDir.boolValue
        if !nextExists && legacyExists {
            try? fm.moveItem(at: legacy, to: next)
            var stillMissing: ObjCBool = false
            if !fm.fileExists(atPath: next.path, isDirectory: &stillMissing) { return legacy }
        }
        let candidates = [next,
                          home.appendingPathComponent("Library/Application Support/codeSkydive/state")]
        for dir in candidates {
            try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
            var isDir: ObjCBool = false
            if fm.fileExists(atPath: dir.path, isDirectory: &isDir), isDir.boolValue, fm.isWritableFile(atPath: dir.path) { return dir }
        }
        return candidates[0]
    }()
}
