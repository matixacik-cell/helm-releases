import AppKit
import ApplicationServices

// These editors can enable screen-reader audio when asked for text.
private let excludedBundles: Set<String> = [
  "com.microsoft.VSCode", "com.microsoft.VSCodeInsiders", "com.vscodium",
  "com.todesktop.230313mzl4w4u92", "com.exafunction.windsurf"
]
func pictureOnlyEditor(_ bundle: String) -> Bool {
  excludedBundles.contains { $0.caseInsensitiveCompare(bundle) == .orderedSame }
}

func chromiumBundle(_ bundle: String) -> Bool {
  let id = bundle.lowercased()
  return ["com.google.chrome", "org.chromium.chromium", "com.brave.browser", "company.thebrowser.browser",
          "com.microsoft.edgemac", "com.github.electron"].contains { id == $0 || id.hasPrefix($0 + ".") }
}

extension AppRef {
  var chromium: Bool {
    if pictureOnlyEditor(bundleId) { return false }
    if chromiumBundle(bundleId) { return true }
    guard let path = record.path else { return false }
    return FileManager.default.fileExists(atPath: path + "/Contents/Frameworks/Electron Framework.framework")
  }
}

// Census reads run concurrently, and the watch queue can read during a command.
// Scope both the request and a refusal to the actual process lifetime.
private let textLock = NSLock()
private var asked: [pid_t: (launch: UInt64?, bundle: String, on: Bool, at: Double)] = [:]
private var checked: [pid_t: (launch: UInt64?, bundle: String, refused: Bool)] = [:]

func textModeOn(_ ref: AppRef) -> Bool {
  guard let entry = textLock.withLock({ asked[ref.pid] }), entry.launch == ref.start, entry.bundle == ref.bundleId else { return false }
  return entry.on
}

func rememberAX(_ ref: AppRef, _ error: AXError) {
  guard error == .success || error == .apiDisabled else { return }
  textLock.withLock { checked[ref.pid] = (ref.start, ref.bundleId, error == .apiDisabled) }
}

// Only a trusted, direct role probe can identify a stuck Chrome process.
// A renderer with an empty document or a refused windows read can recover.
private var chromeRoles: [pid_t: (start: UInt64, stuck: Bool)] = [:]

func stuckRole(bundle: String, trusted: Bool, role: Int32?) -> Bool {
  bundle == "com.google.Chrome" && trusted && role == AXError.apiDisabled.rawValue
}

func chromeReadingStuck(_ ref: AppRef, probe: Bool = false, refresh: Bool = false) -> Bool {
  guard ref.bundleId == "com.google.Chrome", let start = ref.start, AXIsProcessTrusted() else { return false }
  if !refresh, let previous = textLock.withLock({ chromeRoles[ref.pid] }), previous.start == start {
    if previous.stuck || !probe { return previous.stuck }
    // A later refusal reading windows invalidates an earlier healthy role.
    if textLock.withLock({ checked[ref.pid]?.refused }) != true { return false }
  }
  guard probe else { return false }
  let element = appElement(ref.pid)
  AXUIElementSetMessagingTimeout(element, 0.05)
  var role: CFTypeRef?
  let error = AXUIElementCopyAttributeValue(element, kAXRoleAttribute as CFString, &role)
  let stuck = stuckRole(bundle: ref.bundleId, trusted: AXIsProcessTrusted(), role: error.rawValue)
  if stuck || error == .success {
    textLock.withLock { chromeRoles[ref.pid] = (start, stuck) }
  }
  return stuck
}

// The chat button is the only caller. Re-check the process and its AX state
// before posting a PID-addressed quit. Never force-quit or dismiss a prompt.
func restartChrome(_ req: [String: Any], job: Job) throws -> [String: Any] {
  guard env["HELM_COMPUTER_NO_ACTIVATE"] != "1", let pid = req["pid"] as? Int32,
        let start = req["start"] as? String, let ref = try? findApp(String(pid)),
        ref.pid == pid, ref.start == UInt64(start), let url = ref.bundleURL,
        Bundle(url: url)?.bundleIdentifier == "com.google.Chrome",
        chromeReadingStuck(ref, probe: true, refresh: true) else {
    throw HelperError("Chrome changed or page reading recovered.")
  }
  try activate(ref.pid, job: job)
  try waitForHands(job)
  try checkKeyboard(ref.pid)
  let (code, flags) = try parseCombo("cmd+q")
  guard ref.alive else { throw HelperError("Chrome changed.") }
  try pressKey(code, flags: flags, fixture: ref.pid, job: job)
  let exited = pollUntil(uptimeMs() + 8000, sleep: { Thread.sleep(forTimeInterval: $0 / 1000) }) { !ref.alive }
  guard exited else { throw HelperError("Chrome stayed open.") }
  let config = NSWorkspace.OpenConfiguration()
  config.arguments = ["--restore-last-session"]
  let ready = DispatchSemaphore(value: 0)
  var reopened = false
  NSWorkspace.shared.openApplication(at: url, configuration: config) { app, _ in
    reopened = app?.bundleIdentifier == "com.google.Chrome"
    ready.signal()
  }
  guard ready.wait(timeout: .now() + 5) == .success, reopened else { throw HelperError("Chrome did not reopen.") }
  return ["reopened": true]
}

// A per-process refusal is different from Helm lacking its own permission.
// The lightweight app query reads just the role, once, without an AX prompt.
func accessibilityRefused(_ ref: AppRef, probe: Bool = false) -> Bool {
  // Chromium may reject the role/windows probe until a client requests
  // accessibility. Only a permitted tree read may turn it on.
  if ref.chromium { return chromeReadingStuck(ref, probe: probe) }
  if let result = textLock.withLock({ checked[ref.pid] }), result.launch == ref.start, result.bundle == ref.bundleId {
    return result.refused
  }
  guard probe, AXIsProcessTrusted() else { return false }
  let element = appElement(ref.pid)
  AXUIElementSetMessagingTimeout(element, 0.015)
  var role: CFTypeRef?
  let error = AXUIElementCopyAttributeValue(element, kAXRoleAttribute as CFString, &role)
  rememberAX(ref, error)
  return error == .apiDisabled
}

func refusalText(_ name: String) -> String { "\(name) refuses accessibility. Use the window picture." }

struct TextStats {
  let controls: Int
  let available: Bool
  let webAreas: Int
  let emptyWebAreas: Int
  let pageContent: Bool

  func filled(expectWeb: Bool) -> Bool {
    available && (expectWeb ? pageContent : emptyWebAreas == 0)
  }
}

extension Snapshot {
  var stats: TextStats {
    var webDepth: Int?
    let content = nodes.contains { node in
      if let depth = webDepth, node.depth <= depth { webDepth = nil }
      if node.role == "AXWebArea" { webDepth = node.depth }
      return webDepth != nil && (INTERACTIVE.contains(node.role) || node.role == "AXStaticText" || node.role == "AXHeading")
    }
    let count = nodes.filter { INTERACTIVE.contains($0.role) && !$0.windowButton }.count
    return TextStats(controls: count, available: count > 0 || nodes.contains {
      $0.role == "AXStaticText" || $0.role == "AXHeading"
    }, webAreas: nodes.filter { $0.role == "AXWebArea" }.count, emptyWebAreas: nodes.filter(\.emptyWebArea).count, pageContent: content)
  }
}

// An empty AXWebArea is evidence even on a page with readable browser controls.
// A shallow read that simply ran out of budget is not.
func needsTextMode(_ s: Snapshot, alreadyAsked: Bool, bundle: String, expectWeb: Bool, chromium: Bool, visible: @autoclosure () -> Bool) -> Bool {
  guard !pictureOnlyEditor(bundle), chromium || (!alreadyAsked && !s.refused) else { return false }
  if chromium && s.refused { return visible() }
  let stats = s.stats
  // Empty embedded frames should not hold up an already readable page.
  if expectWeb && stats.pageContent { return false }
  return (stats.emptyWebAreas > 0 || ((expectWeb || !stats.available) && s.truncated == 0)) && visible()
}

func pollUntil(_ end: Double, now: () -> Double = uptimeMs, sleep: (Double) throws -> Void,
               ready: () throws -> Bool) rethrows -> Bool {
  while now() < end {
    if try ready() { return true }
    let left = end - now()
    if left > 0 { try sleep(min(25, left)) }
  }
  return false
}

let textLimitMs = 500.0

struct TextRead {
  let snapshot: Snapshot
  let before: TextStats
  let readMs: Double
  let askMs: Double
  let fillMs: Double
  let writes: [String: Int32]
}

// Only read error codes and process identity here, never names of windows,
// addresses or page text. This runs only for an explicit helper diagnostic.
func diagnoseText(_ ref: AppRef) -> [String: Any] {
  let app = appElement(ref.pid)
  var pid: pid_t = 0
  let pidStatus = AXUIElementGetPid(app, &pid)
  let owners = windowOwners(onScreen: true).filter { $0.canConfirmFocus }
  func probe(_ el: AXUIElement, _ attribute: String) -> Int32 {
    AXUIElementSetMessagingTimeout(el, 0.1)
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(el, attribute as CFString, &value).rawValue
  }
  let main = DispatchQueue.main.sync { probe(AXUIElementCreateApplication(ref.pid), kAXRoleAttribute) }
  return ["pid": Int(pid), "pidError": pidStatus.rawValue, "bundle": ref.bundleId, "source": ref.source,
          "trusted": AXIsProcessTrusted(), "chromium": ref.chromium, "helper": ref.record.helper,
          "visible": owners.contains { $0.pid == ref.pid },
          "matchingWindowPids": Array(Set(owners.filter { $0.name == ref.name }.map { Int($0.pid) })),
          "role": probe(app, kAXRoleAttribute), "mainThreadRole": main,
          "windows": probe(app, kAXWindowsAttribute), "focusedWindow": probe(app, kAXFocusedWindowAttribute),
          "systemFocus": probe(AXUIElementCreateSystemWide(), kAXFocusedApplicationAttribute)]
}

func readWithTextMode(_ ref: AppRef, req: [String: Any], job: Job, remember: Bool = true, visible: Bool? = nil) throws -> TextRead {
  let start = uptimeMs()
  let scope = req["scope"] as? String
  let window = req["window"] as? String
  var options = treeOptions(req)
  if !remember {
    options.shortCalls = true
    options.deadline = Date().addingTimeInterval(0.65)
  }
  var s = try snapshot(ref, windowQuery: window, opts: options, scope: scope, remember: remember)
  let before = s.stats
  let readMs = uptimeMs() - start
  let previous = textLock.withLock { asked[ref.pid] }
  let tried = previous?.bundle == ref.bundleId && previous?.launch == ref.start
  var askMs = 0.0, fillMs = 0.0
  var writes: [String: Int32] = [:]
  let chromium = ref.chromium
  let expectWeb = chromium || (req["forms"] as? Bool == true && req["expectWeb"] as? Bool == true)
  // Re-arm for late renderers and new tabs, throttling repeated reads of a blank page.
  let cooling = chromium && tried && start - (previous?.at ?? 0) < 750
  if scope != "menubar" && !cooling && !chromeReadingStuck(ref, probe: s.refused) && needsTextMode(s, alreadyAsked: tried, bundle: ref.bundleId, expectWeb: expectWeb, chromium: chromium,
      visible: visible ?? windowOwners(onScreen: true).contains { $0.pid == ref.pid && $0.onScreen }) {
    try job.check()
    let begin = uptimeMs()
    let end = begin + textLimitMs
    let app = appElement(ref.pid)
    AXUIElementSetMessagingTimeout(app, 0.08)
    func enable(_ attribute: String) -> AXError {
      let status = AXUIElementSetAttributeValue(app, attribute as CFString, kCFBooleanTrue)
      writes[attribute] = status.rawValue
      return status
    }
    let manual = enable("AXManualAccessibility")
    let enhanced = !chromium && manual == .apiDisabled ? AXError.apiDisabled : enable("AXEnhancedUserInterface")
    // A busy app can accept the setting and miss the reply deadline.
    let on = manual == .success || enhanced == .success
    textLock.withLock { asked[ref.pid] = (ref.start, ref.bundleId, on, begin) }
    let sent = uptimeMs()
    askMs = sent - begin
    if !chromium && !on && enhanced == .apiDisabled {
      rememberAX(ref, .apiDisabled)
      s = refusedSnapshot(ref)
    } else if chromium || on || manual == .cannotComplete || enhanced == .cannotComplete {
      _ = try pollUntil(end, sleep: job.sleep) {
        try job.check()
        var opts = treeOptions(req)
        opts.deadline = Date().addingTimeInterval(max(0, end - uptimeMs()) / 1000)
        opts.shortCalls = true
        if let updated = try? snapshot(ref, windowQuery: window, opts: opts, scope: scope, remember: remember) { s = updated }
        return (!chromium && s.refused) || s.stats.filled(expectWeb: expectWeb)
      }
      fillMs = uptimeMs() - sent
    }
  }
  return TextRead(snapshot: s, before: before, readMs: readMs, askMs: askMs, fillMs: fillMs, writes: writes)
}

// Counts only. Keep the shared scan timings separate from the per-app calls.
// Never serialize a snapshot, title, bundle path, or a failure from the app.
func census(job: Job) throws -> [String: Any] {
  let start = uptimeMs()
  let owners = windowOwners()
  let scanned = uptimeMs()
  let all = inventory(runningApps(), owners: owners, includeExecutables: true)
  let apps = all.regularApps
  let indexed = uptimeMs()
  let trusted = AXIsProcessTrusted()
  let lock = NSLock()
  var rows = [[String: Any]](repeating: [:], count: apps.count)
  DispatchQueue.concurrentPerform(iterations: apps.count) { i in
    guard !job.aborted else { return }
    let record = apps[i]
    let begin = uptimeMs()
    let hit = try? all.find(String(record.pid), allowPrefix: false)
    let ref = hit.flatMap { try? realApp($0.record) }
    let resolved = uptimeMs()
    let windows = owners.filter { $0.pid == record.pid && $0.onScreen }.count
    let counted = uptimeMs()
    let read = trusted ? ref.flatMap {
      try? readWithTextMode($0, req: ["max_nodes": 1500], job: job, remember: false, visible: windows > 0)
    } : nil
    let after = read?.snapshot.stats
    let row: [String: Any] = [
      "name": (record.name as NSString).lastPathComponent, "found": ref != nil, "source": ref == nil ? "none" : hit?.source ?? "none",
      "windows": windows, "beforeText": read?.before.available ?? false, "beforeControls": read?.before.controls ?? 0,
      "afterText": after?.available ?? false, "afterControls": after?.controls ?? 0,
      "refused": read?.snapshot.refused ?? false, "webAreas": after?.webAreas ?? 0, "emptyWebAreas": after?.emptyWebAreas ?? 0,
      "textMode": ref.map(textModeOn) ?? false, "truncated": (read?.snapshot.truncated ?? 0) > 0,
      "lookupMs": msValue(resolved - begin), "windowsMs": msValue(counted - resolved),
      "readMs": msValue(read?.readMs ?? 0), "askMs": msValue(read?.askMs ?? 0), "fillMs": msValue(read?.fillMs ?? 0)
    ]
    lock.withLock { rows[i] = row }
  }
  try job.check()
  return ["apps": rows, "accessibility": trusted, "scanMs": msValue(scanned - start), "indexMs": msValue(indexed - scanned)]
}

// Same walker, decision and deadlines, on JSON elements and a virtual clock.
// Like --compact-fixture this exits before the helper starts its app services.
func probeFixture() -> Never {
  guard let j = (try? JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile())) as? [String: Any] else { exit(1) }
  var elapsed = 0.0
  let mode = ActionSnapshot(rawValue: j["snapshot"] as? String ?? "") ?? .full
  if j["runningWindow"] == nil, let fronts = j["fronts"] as? [Int], let target = j["target"] as? Int {
    var attempts: [String] = []
    let method = confirmedActivation({ method in
      attempts.append(method)
      return method != "app" || j["noApp"] as? Bool != true
    }, confirm: {
      let i = attempts.count - 1
      return isInFront(pid_t(target), workspace: j["workspacePid"] as? pid_t, window: fronts.indices.contains(i) ? pid_t(fronts[i]) : nil)
    })
    writeLine(["attempts": attempts, "activated": method as Any? ?? NSNull()])
  } else if let state = j["runningWindow"] as? String {
    var operations: [String] = []
    var readyAt = state == "front" ? 0.0 : Double.infinity
    openRunningWindow(now: { elapsed }, sleep: { elapsed += $0 }, visible: { elapsed >= readyAt },
      restore: {
        guard state == "hidden" || state == "minimized" else { return false }
        operations.append("restore")
        readyAt = elapsed
        return true
      }, activate: { operations.append("activate") }, reopen: {
        operations.append("reopen")
        if state == "windowless" { readyAt = elapsed + 100 }
      }, create: {
        operations.append("new")
        if state == "ignores" { readyAt = elapsed }
      })
    writeLine(["ready": elapsed >= readyAt, "elapsed": elapsed, "operations": operations])
  } else if let delay = num(j["windowMs"]) {
    let ready = waitForWindow(deadline: launchLimitMs, now: { elapsed }, sleep: { elapsed += $0 }) { elapsed >= delay }
    writeLine(["ready": ready, "elapsed": elapsed, "nodes": mode.options(j).maxNodes])
  } else {
    var first = fixtureSnapshot(["root": j["before"] ?? [:]])
    first.refused = j["error"] as? Int32 == AXError.apiDisabled.rawValue
    let bundle = j["bundle"] as? String ?? (j["excluded"] as? Bool == true ? "com.microsoft.VSCode" : "fixture")
    let chromium = chromiumBundle(bundle) || j["electron"] as? Bool == true
    let expectWeb = chromium || j["expectWeb"] as? Bool == true
    let stuck = stuckRole(bundle: bundle, trusted: j["trusted"] as? Bool == true, role: j["role"] as? Int32)
    let ask = !stuck && needsTextMode(first, alreadyAsked: j["asked"] as? Bool == true, bundle: bundle, expectWeb: expectWeb, chromium: chromium, visible: j["visible"] as? Bool != false)
    var last = first
    if ask {
      _ = pollUntil(textLimitMs, now: { elapsed }, sleep: { elapsed += $0 }) {
        if elapsed >= (num(j["delay"]) ?? 0) { last = fixtureSnapshot(["root": j["after"] ?? [:]]) }
        return last.stats.filled(expectWeb: expectWeb)
      }
    }
    writeLine(["asked": ask, "elapsed": elapsed, "before": first.stats.controls, "after": last.stats.controls,
               "available": last.stats.available, "refused": last.refused, "text": last.refused ? refusalText(last.app) : "",
               "beforeEmpty": first.stats.emptyWebAreas, "webAreas": last.stats.webAreas, "emptyWebAreas": last.stats.emptyWebAreas])
  }
  exit(0)
}
