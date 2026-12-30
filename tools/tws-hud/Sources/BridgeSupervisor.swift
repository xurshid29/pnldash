import Foundation

enum BridgeProcessState: Equatable {
    case stopped
    case starting
    case runningManaged(pid: Int32)
    case runningExternal
    case failed(String)

    var label: String {
        switch self {
        case .stopped: return "stopped"
        case .starting: return "starting…"
        case .runningManaged(let pid): return "running (managed, pid \(pid))"
        case .runningExternal: return "running (external)"
        case .failed(let msg): return "failed: \(msg)"
        }
    }

    var isManaged: Bool {
        if case .runningManaged = self { return true }
        return false
    }

    var isRunning: Bool {
        switch self {
        case .runningManaged, .runningExternal: return true
        default: return false
        }
    }
}

/// Manages `tools/tws-bridge` as a single-process child (`node --import tsx src/main.ts`) when
/// launched by `TWS HUD.app`, while cleanly adopting an already-running external terminal bridge.
@MainActor
final class BridgeSupervisor {
    private(set) var state: BridgeProcessState = .stopped {
        didSet { onStateChange?(state) }
    }
    var onStateChange: ((BridgeProcessState) -> Void)?

    private var process: Process?
    private var logHandle: FileHandle?
    private var stderrTail: String = ""
    private var intentionalStop = false
    private var crashTimestamps: [Date] = []
    private var restartTask: Task<Void, Never>?
    private var currentBridgeDir: URL?

    var logFileURL: URL? {
        guard let dir = currentBridgeDir else { return nil }
        return dir.appendingPathComponent("logs/hud-bridge.log")
    }

    /// Resolves the permanent `node` (>= 22) binary path even when launched from Finder/Login Items
    /// without an interactive zsh/fnm PATH.
    nonisolated static func resolveNodePath() -> String? {
        let fm = FileManager.default
        if let env = ProcessInfo.processInfo.environment["TWS_HUD_NODE_BIN"],
           !env.isEmpty, fm.isExecutableFile(atPath: env) {
            return env
        }
        if let plistNode = Bundle.main.object(forInfoDictionaryKey: "TwsNodePath") as? String,
           !plistNode.isEmpty, fm.isExecutableFile(atPath: plistNode) {
            return plistNode
        }
        // Scan permanent fnm installations (newest version first)
        let home = fm.homeDirectoryForCurrentUser.path
        let fnmDirs = [
            "\(home)/Library/Application Support/fnm/node-versions",
            "\(home)/.local/share/fnm/node-versions",
            "\(home)/.fnm/node-versions",
        ]
        for base in fnmDirs {
            if let versions = try? fm.contentsOfDirectory(atPath: base) {
                let sorted = versions.sorted { $0.compare($1, options: .numeric) == .orderedDescending }
                for v in sorted {
                    let cand = "\(base)/\(v)/installation/bin/node"
                    if fm.isExecutableFile(atPath: cand) { return cand }
                }
            }
        }
        for fallback in ["/opt/homebrew/bin/node", "/usr/local/bin/node"] {
            if fm.isExecutableFile(atPath: fallback) { return fallback }
        }
        return nil
    }

    nonisolated static func bridgeDirectory(fromConfigPath configPath: String) -> URL {
        URL(fileURLWithPath: configPath).deletingLastPathComponent()
    }

    /// Runs a small local helper binary synchronously and returns trimmed UTF-8 stdout (or nil on failure).
    private nonisolated static func runCapture(_ executable: String, _ args: [String]) -> String? {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: executable)
        p.arguments = args
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = FileHandle.nullDevice
        do {
            try p.run()
        } catch {
            return nil
        }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        guard p.terminationStatus == 0 else { return nil }
        return String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Locates listening PID(s) on `127.0.0.1:<port>` whose working directory strictly matches `bridgeDir`.
    /// Never matches an unrelated server that happens to use the same port.
    nonisolated static func findExternalBridgePids(port: Int, bridgeDir: URL) -> [pid_t] {
        guard port > 0 && port <= 65535 else { return [] }
        guard let rawPids = runCapture("/usr/sbin/lsof", ["-nP", "-t", "-iTCP:\(port)", "-sTCP:LISTEN"]),
              !rawPids.isEmpty else {
            return []
        }
        let targetDir = bridgeDir.resolvingSymlinksInPath().standardizedFileURL.path
        let selfPid = getpid()
        var matched: [pid_t] = []
        for line in rawPids.components(separatedBy: .newlines) {
            guard let pid = pid_t(line.trimmingCharacters(in: .whitespaces)),
                  pid > 1, pid != selfPid else { continue }
            guard let cwdOut = runCapture("/usr/sbin/lsof", ["-a", "-p", "\(pid)", "-d", "cwd", "-Fn"]) else {
                continue
            }
            for entry in cwdOut.components(separatedBy: .newlines) where entry.hasPrefix("n") {
                let cwd = String(entry.dropFirst())
                let norm = URL(fileURLWithPath: cwd).resolvingSymlinksInPath().standardizedFileURL.path
                if norm == targetDir {
                    matched.append(pid)
                    break
                }
            }
        }
        return matched
    }

    /// Gracefully terminates an external `tws-bridge` listener (`SIGTERM`, then `SIGKILL` fallback after 3s).
    nonisolated static func terminateExternalBridge(port: Int, bridgeDir: URL) -> (stopped: Int, error: String?) {
        let pids = findExternalBridgePids(port: port, bridgeDir: bridgeDir)
        guard !pids.isEmpty else {
            return (0, "Could not locate tws-bridge process on port \(port)")
        }
        for pid in pids {
            kill(pid, SIGTERM)
        }
        let deadline = Date().addingTimeInterval(3.0)
        while Date() < deadline {
            let alive = pids.filter { pid in kill(pid, 0) == 0 || errno == EPERM }
            if alive.isEmpty { return (pids.count, nil) }
            Thread.sleep(forTimeInterval: 0.05)
        }
        let stillAlive = pids.filter { pid in kill(pid, 0) == 0 || errno == EPERM }
        for pid in stillAlive {
            kill(pid, SIGKILL)
        }
        if !stillAlive.isEmpty {
            Thread.sleep(forTimeInterval: 0.3)
        }
        return (pids.count, nil)
    }

    func markExternalRunning() {
        guard process == nil, state != .starting else { return }
        if state != .runningExternal {
            state = .runningExternal
        }
    }

    func markExternalGone() {
        guard process == nil else { return }
        if case .runningExternal = state {
            state = .stopped
        }
    }

    func start(configPath: String, autoRestartOnCrash: Bool) {
        restartTask?.cancel()
        restartTask = nil
        if let proc = process, proc.isRunning {
            return
        }

        let dir = Self.bridgeDirectory(fromConfigPath: configPath)
        currentBridgeDir = dir
        let mainTs = dir.appendingPathComponent("src/main.ts").path
        let tsxPkg = dir.appendingPathComponent("node_modules/tsx").path
        let fm = FileManager.default

        guard fm.fileExists(atPath: mainTs) else {
            state = .failed("src/main.ts not found in \(dir.path)")
            return
        }
        guard fm.fileExists(atPath: tsxPkg) else {
            state = .failed("run `npm install` in tools/tws-bridge first")
            return
        }
        guard let nodeBin = Self.resolveNodePath() else {
            state = .failed("Node.js binary not found")
            return
        }

        intentionalStop = false
        stderrTail = ""
        state = .starting

        let logsDir = dir.appendingPathComponent("logs")
        try? fm.createDirectory(at: logsDir, withIntermediateDirectories: true)
        let logURL = logsDir.appendingPathComponent("hud-bridge.log")
        if !fm.fileExists(atPath: logURL.path) {
            fm.createFile(atPath: logURL.path, contents: nil)
        }
        let handle = try? FileHandle(forWritingTo: logURL)
        handle?.seekToEndOfFile()
        if let stamp = "\n--- TWS HUD starting tws-bridge at \(ISO8601DateFormatter().string(from: Date())) ---\n".data(using: .utf8) {
            handle?.write(stamp)
        }
        logHandle = handle

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: nodeBin)
        proc.arguments = ["--import", "tsx", "src/main.ts"]
        proc.currentDirectoryURL = dir

        var env = ProcessInfo.processInfo.environment
        let nodeDir = URL(fileURLWithPath: nodeBin).deletingLastPathComponent().path
        let existingPath = env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin"
        env["PATH"] = "\(nodeDir):/opt/homebrew/bin:/usr/local/bin:\(existingPath)"
        proc.environment = env

        let outPipe = Pipe()
        let errPipe = Pipe()
        proc.standardOutput = outPipe
        proc.standardError = errPipe

        outPipe.fileHandleForReading.readabilityHandler = { [weak self] fh in
            let data = fh.availableData
            guard !data.isEmpty else { return }
            Task { @MainActor [weak self] in
                self?.logHandle?.write(data)
            }
        }
        errPipe.fileHandleForReading.readabilityHandler = { [weak self] fh in
            let data = fh.availableData
            guard !data.isEmpty else { return }
            let text = String(data: data, encoding: .utf8) ?? ""
            Task { @MainActor [weak self] in
                self?.logHandle?.write(data)
                let cleaned = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !cleaned.isEmpty {
                    let lastLine = cleaned.components(separatedBy: .newlines).last ?? cleaned
                    self?.stderrTail = String(lastLine.prefix(140))
                }
            }
        }

        proc.terminationHandler = { [weak self] finished in
            outPipe.fileHandleForReading.readabilityHandler = nil
            errPipe.fileHandleForReading.readabilityHandler = nil
            let code = finished.terminationStatus
            Task { @MainActor [weak self] in
                self?.handleTermination(exitCode: code, configPath: configPath, autoRestartOnCrash: autoRestartOnCrash)
            }
        }

        do {
            try proc.run()
            process = proc
            state = .runningManaged(pid: proc.processIdentifier)
        } catch {
            closeLog()
            state = .failed("could not launch node: \(error.localizedDescription)")
        }
    }

    func stop() {
        restartTask?.cancel()
        restartTask = nil
        intentionalStop = true
        guard let proc = process else {
            if case .runningExternal = state {
                return // never stop an external terminal bridge
            }
            state = .stopped
            return
        }
        if proc.isRunning {
            proc.terminate() // SIGTERM -> tws-bridge graceful shutdown
            let deadline = Date().addingTimeInterval(2.5)
            while proc.isRunning && Date() < deadline {
                Thread.sleep(forTimeInterval: 0.05)
            }
            if proc.isRunning {
                kill(proc.processIdentifier, SIGKILL)
            }
        }
        process = nil
        closeLog()
        state = .stopped
    }

    func restart(configPath: String, autoRestartOnCrash: Bool) {
        stop()
        start(configPath: configPath, autoRestartOnCrash: autoRestartOnCrash)
    }

    /// Stops a verified external `tws-bridge` listening on `port` off the main thread.
    func stopExternal(configPath: String, port: Int) async -> (stopped: Int, error: String?) {
        restartTask?.cancel()
        restartTask = nil
        intentionalStop = true
        let dir = Self.bridgeDirectory(fromConfigPath: configPath)
        currentBridgeDir = dir
        let res = await Task.detached(priority: .userInitiated) {
            Self.terminateExternalBridge(port: port, bridgeDir: dir)
        }.value
        if res.error == nil {
            state = .stopped
        }
        return res
    }

    /// Restarts either a managed child or a verified external `tws-bridge` (taking ownership as a managed child).
    func restartOrTakeOver(configPath: String, port: Int, autoRestartOnCrash: Bool) async -> String? {
        if process != nil {
            stop()
            start(configPath: configPath, autoRestartOnCrash: autoRestartOnCrash)
            return nil
        }
        state = .starting
        let res = await stopExternal(configPath: configPath, port: port)
        if let err = res.error {
            state = .runningExternal
            return err
        }
        start(configPath: configPath, autoRestartOnCrash: autoRestartOnCrash)
        return nil
    }

    private func handleTermination(exitCode: Int32, configPath: String, autoRestartOnCrash: Bool) {
        process = nil
        closeLog()
        if intentionalStop {
            state = .stopped
            return
        }
        let reason = stderrTail.isEmpty ? "exited (code \(exitCode))" : stderrTail
        state = .failed(reason)

        guard autoRestartOnCrash else { return }
        let now = Date()
        crashTimestamps = crashTimestamps.filter { now.timeIntervalSince($0) < 120 }
        crashTimestamps.append(now)
        guard crashTimestamps.count <= 4 else {
            state = .failed("stopped retrying after repeated crashes: \(reason)")
            return
        }
        let delaySec: UInt64 = crashTimestamps.count == 1 ? 2 : (crashTimestamps.count == 2 ? 5 : 12)
        restartTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: delaySec * 1_000_000_000)
            guard !Task.isCancelled else { return }
            self?.start(configPath: configPath, autoRestartOnCrash: autoRestartOnCrash)
        }
    }

    private func closeLog() {
        try? logHandle?.close()
        logHandle = nil
    }
}
