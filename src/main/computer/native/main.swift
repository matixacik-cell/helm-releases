// Helm Computer: the native helper behind Helm's `computer` tool (macOS).
//
// Speaks JSON lines over stdio. One request per line:
//   {"id": 1, "cmd": "tree", ...}  ->  {"id": 1, "ok": true, "result": {...}, "ms": 12.3}
//                                  or {"id": 1, "ok": false, "error": "plain words"}
// Commands: perms, request, census, apps, app, windows, window, tree, resolve, act, shot, abort, ping, control, watch.
// `abort` is handled at once (the reader thread): it stops the running batch and
// every command read before it. Everything else runs one at a time, in order.
// Events (no id): {"event": "esc"} right before the helper presses Escape itself,
// so Helm does not take its own key press for the user's Stop (Esc).
//
// Permissions: macOS gives Accessibility / Screen Recording to the "responsible"
// app. Started by Helm, that would be Helm (whose ad-hoc signature changes with
// every update, so the permission would be lost). So the helper re-launches itself
// with responsibility disclaimed (the same private call Chromium and Qt use): the
// copy that does the work is its own responsible process, and macOS asks about
// and remembers "Helm Computer" (this bundle) instead. HELM_COMPUTER_NO_DISCLAIM=1
// skips that (tests run it under a terminal that already has the permission).
//
// Built by scripts/computer/build.mjs (swiftc, universal, ad-hoc signed bundle).
import AppKit
import ApplicationServices
import Foundation

// MARK: - Output

let outLock = NSLock()

func writeLine(_ obj: [String: Any], timed: Bool = true) {
  outLock.lock()
  defer { outLock.unlock() }
  var line = obj
  if timed { line["time_ms"] = msValue(uptimeMs()) }
  guard let data = try? JSONSerialization.data(withJSONObject: line, options: [.withoutEscapingSlashes]) else { return }
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data([0x0A]))
}

struct HelperError: Error {
  let message: String
  let focusRefused: Bool
  /// What is written where the keys would have gone.
  let there: String?
  init(_ m: String, focusRefused: Bool = false, there: String? = nil) { message = m; self.focusRefused = focusRefused; self.there = there }
}

// MARK: - Abort generations

/// Bumped by `abort`. A command remembers the generation it was read in; a newer one = aborted.
let genLock = NSLock()
var abortGen = 0

func currentGen() -> Int {
  genLock.lock()
  defer { genLock.unlock() }
  return abortGen
}

/// Thrown out of a running batch when an abort arrived after it was read.
struct Aborted: Error {}

final class Job {
  var activated: String?
  var drags: [[String: Any]] = []
  var launchDeadline: Double?
  var launchReady = false
  var camera: WindowCamera?  // how the last picture of a window was taken
  var place: Standing?  // what stood at this step's x,y when the batch began
  var firstSpot = false
  var written: Written?
  var reads: String?
  let gen: Int
  init(gen: Int) { self.gen = gen }
  var aborted: Bool { currentGen() != gen }
  func check() throws { if aborted { throw Aborted() } }
  /// Sleep in small steps so an abort ends it at once.
  func sleep(ms: Double) throws {
    let end = Date().addingTimeInterval(ms / 1000)
    while Date() < end {
      try check()
      Thread.sleep(forTimeInterval: min(0.01, max(0, end.timeIntervalSinceNow)))
    }
    try check()
  }
}

// MARK: - Disclaim trampoline

typealias DisclaimFn = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
typealias ResponsibleFn = @convention(c) (pid_t) -> pid_t

let RTLD_DEFAULT_HANDLE = UnsafeMutableRawPointer(bitPattern: -2)

/// The process macOS holds responsible for `pid` (private libsystem call), or nil when unknown.
func responsiblePid(_ pid: pid_t) -> pid_t? {
  guard let sym = dlsym(RTLD_DEFAULT_HANDLE, "responsibility_get_pid_responsible_for_pid") else { return nil }
  let fn = unsafeBitCast(sym, to: ResponsibleFn.self)
  let r = fn(pid)
  return r > 0 ? r : nil
}

var trampolineChild: pid_t = 0

/// Start the working copy of this binary as its own responsible process, pass signals on,
/// and exit with its status. stdio is inherited, so Helm talks to the copy directly.
func runDisclaimed() -> Never {
  guard let sym = dlsym(RTLD_DEFAULT_HANDLE, "responsibility_spawnattrs_setdisclaim") else {
    // Not available (very old macOS): work in this process.
    setenv("HELM_COMPUTER_CHILD", "1", 1)
    setenv("HELM_COMPUTER_DISCLAIM", "unavailable", 1)
    serve()
  }
  let disclaim = unsafeBitCast(sym, to: DisclaimFn.self)
  var attr: posix_spawnattr_t?
  posix_spawnattr_init(&attr)
  _ = disclaim(&attr, 1)
  setenv("HELM_COMPUTER_CHILD", "1", 1)
  let exe = Bundle.main.executablePath ?? CommandLine.arguments[0]
  var argv: [UnsafeMutablePointer<CChar>?] = CommandLine.arguments.map { strdup($0) }
  argv.append(nil)
  var pid: pid_t = 0
  let rc = posix_spawn(&pid, exe, nil, &attr, argv, environ)
  posix_spawnattr_destroy(&attr)
  if rc != 0 {
    writeLine(["event": "fatal", "error": "Helm Computer could not start (posix_spawn \(rc))."])
    exit(1)
  }
  trampolineChild = pid
  for sig in [SIGTERM, SIGINT, SIGHUP] {
    signal(sig) { s in
      if trampolineChild > 0 { kill(trampolineChild, s) }
    }
  }
  var status: Int32 = 0
  while waitpid(pid, &status, 0) == -1 && errno == EINTR {}
  let code = (status & 0x7f) == 0 ? (status >> 8) & 0xff : 128 + (status & 0x7f)
  exit(code)
}

/// Milliseconds with one decimal, written exactly ("12.3", not 12.300000000000001).
func msValue(_ ms: Double) -> NSDecimalNumber { NSDecimalNumber(string: String(format: "%.1f", ms)) }

// MARK: - Commands

let work = DispatchQueue(label: "helm.computer.work")

func handle(_ req: [String: Any], job: Job) throws -> Any {
  let cmd = req["cmd"] as? String ?? ""
  switch cmd {
  case "ping":
    return ["pong": true, "version": helperVersion, "capabilities": capabilities]
  case "perms":
    return permissions()
  case "request":
    return try requestPermission(req["what"] as? String ?? "")
  case "census":
    return try census(job: job)
  case "apps":
    return try listApps()
  case "app":
    // Which app a name means (cheap): Helm's allowlist and approval cards use it.
    let ref = try findApp(req["app"] as? String)
    var info = appInfo(ref)
    info["chromium"] = ref.chromium
    info["textMode"] = textModeOn(ref)
    info["refused"] = accessibilityRefused(ref, probe: true)
    if chromeReadingStuck(ref), let start = ref.start { info["chromeStuck"] = String(start) }
    info["pictureOnly"] = pictureOnlyEditor(ref.bundleId)
    info["active"] = frontPid() == ref.pid
    return info
  case "restartChrome":
    return try restartChrome(req, job: job)
  case "tree":
    return try readTree(req, job: job)
  case "outline": return try outline(req, job: job)
  case "reveal": return try reveal(req, job: job)
  case "go": return try go(req, job: job)
  case "appSettings": return try appSettings(req, job: job)
  case "appSearch": return try appSearch(req, job: job)
  case "panels": return ["panels": panels()]
  case "openPanel": return try openPanel(req, job: job)
  case "resolve":
    return try resolveTargets(req)
  case "control":
    return try controlInput(req["on"] as? Bool == true ? findApp(req["app"] as? String) : nil)
  case "watch":
    return try watch(req)
  case "act":
    return try runBatch(req, job: job)
  case "shot":
    return try takeShot(req, job: job)
  case "paper": return try paper(req, job: job)
  case "grab": return try grab(req, job: job)
  case "around": return try around(req)
  case "held": return try held(req, job: job)
  case "liveDrag": return try liveDrag(req, job: job)
  case "screens": return ["screens": usableScreens()]
  case "liveWindows": return try liveWindows(req, job: job)
  case "windows":
    return windowFrames(req["app"] as? String ?? "")
  case "spots":
    try requireAX()
    return ["batch": remember(spots: req["points"] as? [[String: Any]] ?? [])]
  case "window":
    // Where a photographed window is now (a click aimed at a screenshot follows the window if it moved).
    guard let id = num(req["window"]), let r = windowFrame(CGWindowID(id)) else { return ["gone": true] }
    return ["frame": [r.origin.x, r.origin.y, r.width, r.height]]
  default:
    throw HelperError("Unknown command \"\(cmd)\".")
  }
}

let helperVersion = "12"
let capabilities: [String: Any] = ["settle": "events", "user_input": true, "watch": true, "frames": true, "time": true, "snapshot": true, "census": true, "textMode": true, "drag": true, "paper": true, "find": true, "sections": true, "whole": true, "pixels": true, "typing": true, "grab": true]

/// On-screen windows of an app (bounds only): needs no permission (the setup guide sits next to System Settings).
func windowFrames(_ query: String) -> [String: Any] {
  guard let ref = try? findApp(query) else { return ["running": false, "windows": []] }
  let list = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
  var out: [[String: Any]] = []
  for w in list {
    guard (w[kCGWindowOwnerPID as String] as? Int).map(pid_t.init) == ref.pid, (w[kCGWindowLayer as String] as? Int) == 0,
      let b = w[kCGWindowBounds as String] as? [String: Any], let x = b["X"] as? Double, let y = b["Y"] as? Double,
      let width = b["Width"] as? Double, let height = b["Height"] as? Double, width > 80, height > 80
    else { continue }
    out.append(["x": x, "y": y, "w": width, "h": height])
  }
  return ["running": true, "windows": out, "active": frontPid() == ref.pid, "front": isInFront(ref.pid)]
}

func permissions() -> [String: Any] {
  let me = getpid()
  var out: [String: Any] = [
    "accessibility": AXIsProcessTrusted(),
    "screenRecording": CGPreflightScreenCaptureAccess(),
    "pid": Int(me),
    "bundleId": Bundle.main.bundleIdentifier ?? "",
    "version": helperVersion, "capabilities": capabilities,
  ]
  if let r = responsiblePid(me) {
    out["responsible"] = r == me ? "self" : "other"
    out["responsiblePid"] = Int(r)
  } else {
    out["responsible"] = "unknown"
  }
  if let d = ProcessInfo.processInfo.environment["HELM_COMPUTER_DISCLAIM"] { out["disclaim"] = d }
  return out
}

/// Ask macOS for a permission. This is what puts "Helm Computer" into the list in
/// System Settings; Helm only calls it when he presses a button on the Settings page.
func requestPermission(_ what: String) throws -> [String: Any] {
  switch what {
  case "accessibility":
    let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
    return ["accessibility": AXIsProcessTrustedWithOptions(opts)]
  case "screen", "screenRecording":
    return ["screenRecording": CGRequestScreenCaptureAccess()]
  default:
    throw HelperError("request needs what: accessibility or screen")
  }
}

/// NSWorkspace applies what it has heard (an app started, quit, came to the front) on the next turn of the main
/// thread's run loop, and here nothing else wakes that loop. So whoever is about to ask it turns the loop first
/// (twice: the news is applied after the first turn). Parked in dispatchMain(), as it was, the helper kept its first
/// answer for good: an app opened later was "not open", and waiting for an app to come to the front always ran the
/// full 1.5 s.
func refreshApps() {
  guard !Thread.isMainThread else { return }
  DispatchQueue.main.sync {}
  DispatchQueue.main.sync {}
}

func serve() -> Never {
  // The first look from the main thread, whose run loop (below) keeps it current.
  _ = NSWorkspace.shared.runningApplications.count
  _ = NSWorkspace.shared.frontmostApplication
  // Read requests on their own thread; work happens on `work` (one at a time).
  let reader = Thread {
    while let line = readLine(strippingNewline: true) {
      let gen = currentGen()
      guard !line.isEmpty, let data = line.data(using: .utf8),
        let obj = try? JSONSerialization.jsonObject(with: data), let req = obj as? [String: Any]
      else {
        writeLine(["id": NSNull(), "ok": false, "error": "Bad request line (JSON object expected)."])
        continue
      }
      let id = req["id"] ?? NSNull()
      if (req["cmd"] as? String) == "abort" {
        genLock.lock()
        abortGen += 1
        genLock.unlock()
        writeLine(["id": id, "ok": true, "result": ["aborted": true]])
        continue
      }
      work.async {
        let job = Job(gen: gen)
        let start = DispatchTime.now()
        func ms() -> Double { Double(DispatchTime.now().uptimeNanoseconds - start.uptimeNanoseconds) / 1_000_000 }
        // A Stop arriving just after unwatch must never strand a stream.
        let unwatch = req["cmd"] as? String == "watch" && req["on"] as? Bool == false
        if job.aborted && !unwatch {
          writeLine(["id": id, "ok": false, "error": "Stopped (Esc).", "aborted": true])
          return
        }
        do {
          refreshApps()
          let result = try handle(req, job: job)
          writeLine(["id": id, "ok": true, "result": result, "ms": msValue(ms())])
        } catch let e as HelperError {
          writeLine(["id": id, "ok": false, "error": e.message, "ms": msValue(ms())])
        } catch is Aborted {
          writeLine(["id": id, "ok": false, "error": "Stopped (Esc).", "aborted": true])
        } catch {
          writeLine(["id": id, "ok": false, "error": "\(error)"])
        }
      }
    }
    // Helm closed our stdin (it quit or stopped us): finish the current command, then go.
    work.async { exit(0) }
  }
  reader.start()
  writeLine(["event": "ready", "pid": Int(getpid()), "version": helperVersion, "capabilities": capabilities])
  // Something for the loop to hold on to, so it never returns for lack of work.
  Timer.scheduledTimer(withTimeInterval: 3600, repeats: true) { _ in }
  while true { RunLoop.main.run(mode: .default, before: .distantFuture) }
}

// MARK: - Entry

setvbuf(stdout, nil, _IONBF, 0)
signal(SIGPIPE, SIG_IGN)
let env = ProcessInfo.processInfo.environment
// Operator diagnostics. Both exit before the trampoline and command server.
// Lookup touches neither accessibility nor screen capture, even on failure.
if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--lookup-live" {
  let start = uptimeMs()
  let ref = try? findApp(CommandLine.arguments[2])
  let first = uptimeMs()
  _ = try? findApp(CommandLine.arguments[2])
  let repeatMs = uptimeMs() - first
  writeLine(["pid": ref?.pid as Any? ?? NSNull(), "name": ref?.name ?? "", "bundleId": ref?.bundleId ?? "",
             "source": ref?.source ?? "none", "ms": msValue(first - start), "repeatMs": msValue(repeatMs)], timed: false)
  exit(0)
}
if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--census-live" {
  guard let counts = try? census(job: Job(gen: currentGen())) else { exit(1) }
  writeLine(counts, timed: false)
  exit(0)
}
if CommandLine.arguments.contains("--frame-fixture") { frameFixture() }
if CommandLine.arguments.contains("--hit-test-fixture") { hitTestFixture() }
if CommandLine.arguments.contains("--login-fixture") { loginFixture() }
if CommandLine.arguments.contains("--drag-fixture") { dragFixture() }
if CommandLine.arguments.contains("--paper-fixture") { paperFixture() }
if CommandLine.arguments.contains("--pixels-fixture") { pixelsFixture() }
if CommandLine.arguments.contains("--place-fixture") { placeFixture() }
if CommandLine.arguments.contains("--grab-fixture") { grabFixture() }
if CommandLine.arguments.contains("--probe-fixture") { probeFixture() }
if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--lookup-fixture" { lookupFixture(CommandLine.arguments[2]) }
if let mode = CommandLine.arguments.first(where: { $0 == "--compact-fixture" || $0 == "--diff-fixture" }) {
  runFixture(mode)
}
if CommandLine.arguments.contains("--input-fixture") {
  let data = FileHandle.standardInput.readDataToEndOfFile()
  guard let fields = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] else { exit(1) }
  let result: [Any] = fields.map { field in
    guard let type = CGEventType(rawValue: field["type"] as? UInt32 ?? 0) else { return NSNull() }
    let kind = inputKind(type, source: field["self"] as? Bool == true ? Int64(getpid()) : 0,
      mark: field["mark"] as? Int64 ?? 0, escape: field["escape"] as? Bool == true)
    return kind as Any? ?? NSNull()
  }
  writeLine(["kinds": result])
  exit(0)
}
if CommandLine.arguments.contains("--version") {
  print("Helm Computer \(helperVersion)")
  exit(0)
}
if env["HELM_COMPUTER_CHILD"] == nil && env["HELM_COMPUTER_NO_DISCLAIM"] != "1" {
  runDisclaimed()
}
serve()
