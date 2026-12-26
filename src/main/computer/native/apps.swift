import AppKit
import Darwin

// A workspace record can outlive its process, or describe an updater instead of
// the process LaunchServices returns for the window's owner. Keep these sources
// separate so a bad record can never supply an event destination.
struct AppRecord: Decodable {
  let pid: pid_t
  let name: String
  let bundle: String
  let regular: Bool
  let path: String?
  let executable: String?

  var helper: Bool {
    let n = name.lowercased()
    return n.hasSuffix(" helper") || n.contains(" helper (") || n.hasPrefix("autofill (") ||
      bundle.lowercased().contains(".helper.") || bundle.lowercased().hasSuffix(".helper") ||
      executable?.contains("/Contents/Frameworks/") == true
  }

  func matches(_ query: String) -> Bool {
    !helper && (name.lowercased() == query || bundle.lowercased() == query)
  }
}

struct WindowOwner: Decodable {
  let pid: pid_t
  let name: String
  let layer: Int
  let visible: Bool
  var width: Double?
  var height: Double?
  var alpha: Double?

  var onScreen: Bool { visible && layer == 0 }
  var canConfirmFocus: Bool {
    onScreen && (width ?? 40) >= 40 && (height ?? 40) >= 40 && (alpha ?? 1) > 0
  }
}

struct FoundApp {
  let record: AppRecord
  let source: String
}

// The kernel owns the PID. LaunchServices may return a ghost (even for an
// explicit PID lookup), or nothing. Never substitute its number for the PID.
struct ProcessFact: Decodable {
  let processPid: pid_t
  let executable: String?
  let alive: Bool
  let lookup: AppRecord?
  var inferred: AppRecord? = nil

  func verified(workspace: [AppRecord], owners: [WindowOwner], explicitNumber: Bool = false) -> AppRecord? {
    guard processPid > 0, alive, lookup?.helper != true else { return nil }
    let windows = owners.filter { $0.pid == processPid }
    func matchesPath(_ record: AppRecord) -> Bool {
      guard let executable else { return false }
      if let path = record.path { return executable.hasPrefix(path + "/Contents/MacOS/") }
      return record.executable == executable
    }
    func ownsWindow(_ record: AppRecord) -> Bool {
      windows.contains { !$0.name.isEmpty && $0.name.caseInsensitiveCompare(record.name) == .orderedSame }
    }
    let listed = workspace.first { $0.pid == processPid }
    // A worker can share both the bundle and the executable with a real
    // app. Only recover windowless processes for a broken workspace entry.
    let shadow = workspace.first { $0.pid <= 0 && executable != nil && $0.executable == executable }
    guard listed != nil || !windows.isEmpty || shadow != nil || (explicitNumber && lookup?.pid == processPid) else { return nil }
    let entry = listed ?? shadow ?? workspace.first(where: matchesPath) ?? inferred ?? workspace.first(where: ownsWindow)
    let owner = windows.first { $0.layer == 0 && !$0.name.isEmpty }
    let fromWindow = owner.map { AppRecord(pid: processPid, name: $0.name, bundle: "", regular: true,
      path: nil, executable: nil) }
    guard let metadata = lookup ?? entry ?? fromWindow, !metadata.helper else { return nil }
    let bundle = metadata.bundle.isEmpty ? entry?.bundle ?? "" : metadata.bundle
    let record = AppRecord(pid: processPid, name: metadata.name, bundle: bundle, regular: metadata.regular,
      path: metadata.path ?? entry?.path, executable: executable)
    // An ordinary listed process may have a nonstandard executable (Dock,
    // applets). A missing or invalid record needs independent corroboration.
    let listedMatch = listed.map { executable == nil || $0.executable == executable } ?? false
    guard !record.helper, listedMatch || matchesPath(metadata) || ownsWindow(record) ||
      (entry.map(matchesPath) == true && entry?.bundle == bundle) else { return nil }
    return record
  }
}

struct InventoryInput: Decodable {
  let workspace: [AppRecord]
  let owners: [WindowOwner]
  let processes: [ProcessFact]

  // An explicit number may resolve directly without qualifying for discovery.
  func resolve(_ query: String) throws -> FoundApp {
    let inventory = verified()
    if let pid = pid_t(query), !inventory.processes.contains(where: { $0.pid == pid }),
       let fact = processes.first(where: { $0.processPid == pid }),
       let record = fact.verified(workspace: workspace, owners: owners, explicitNumber: true) {
      return FoundApp(record: record, source: "executable")
    }
    return try inventory.find(query)
  }

  func verified() -> AppInventory {
    let records = processes.compactMap { $0.verified(workspace: workspace, owners: owners) }
    return AppInventory(workspace: workspace, owners: owners, processes: records)
  }
}

struct AppInventory {
  let workspace: [AppRecord]
  let owners: [WindowOwner]
  let processes: [AppRecord]

  var regularApps: [AppRecord] {
    var seen = Set<pid_t>()
    let visible = Set(owners.filter(\.onScreen).map(\.pid))
    let foregroundBundles = Set(processes.filter { $0.regular && visible.contains($0.pid) && !$0.bundle.isEmpty }.map(\.bundle))
    return processes.filter {
      $0.pid > 0 && $0.regular && !$0.helper && seen.insert($0.pid).inserted &&
        (visible.contains($0.pid) || !foregroundBundles.contains($0.bundle))
    }
  }

  func find(_ query: String, allowPrefix: Bool = true) throws -> FoundApp {
    let q = query.lowercased()
    guard !q.isEmpty else { throw HelperError("Choose an app by name.") }
    let real = processes.filter { $0.pid > 0 && !$0.helper }
    func found(_ p: AppRecord) -> FoundApp {
      let listed = workspace.contains { $0.pid == p.pid }
      let window = owners.contains { $0.pid == p.pid }
      return FoundApp(record: p, source: listed ? "list" : window ? "windows" : "executable")
    }
    if let pid = pid_t(q) {
      if let p = real.first(where: { $0.pid == pid }) { return found(p) }
      throw HelperError("Process \(q) is not running. Use apps to find the app again.")
    }

    let named = workspace.filter { $0.matches(q) }
    // A name alone must never redirect a bundle lookup to a different app.
    func same(_ p: AppRecord, _ entry: AppRecord) -> Bool {
      if !entry.bundle.isEmpty && !p.bundle.isEmpty && entry.bundle.lowercased() != p.bundle.lowercased() { return false }
      if let path = entry.path, let exe = p.executable { return exe.hasPrefix(path + "/Contents/MacOS/") }
      if !entry.bundle.isEmpty && entry.bundle == p.bundle { return true }
      return p.name == entry.name || owners.contains { $0.pid == p.pid && $0.name == entry.name }
    }
    let ids = Set(owners.filter { $0.name.lowercased() == q }.map(\.pid))
    var candidates = real.filter { p in
      p.matches(q) || (p.regular && ((named.isEmpty && ids.contains(p.pid)) || named.contains { same(p, $0) }))
    }
    if allowPrefix && candidates.isEmpty && named.isEmpty {
      candidates = real.filter { $0.regular && $0.name.lowercased().hasPrefix(q) }
    }
    func score(_ p: AppRecord) -> Int {
      let windows = owners.filter { $0.pid == p.pid }
      let layer = windows.filter { $0.layer == 0 }
      let rank = layer.contains { $0.canConfirmFocus } ? 4 :
        layer.contains { $0.visible } ? 3 : !layer.isEmpty ? 2 : !windows.isEmpty ? 1 : 0
      return (p.bundle.lowercased() == q ? 16 : 0) + (p.regular ? 8 : 0) + rank
    }
    if let p = candidates.max(by: { score($0) < score($1) }) { return found(p) }
    if let entry = named.first {
      throw HelperError("\(entry.name) is listed by macOS but has no running process. Reopen it.")
    }
    throw HelperError("\"\(query)\" is not open. Use open_app to start it, or apps to see what is open.")
  }
}

func appRecord(_ app: NSRunningApplication) -> AppRecord {
  AppRecord(pid: app.processIdentifier, name: app.localizedName ?? app.bundleURL?.deletingPathExtension().lastPathComponent ?? "App",
    bundle: app.bundleIdentifier ?? "", regular: app.activationPolicy == .regular,
    path: app.bundleURL?.path, executable: app.executableURL?.path ??
      (app.processIdentifier <= 0 ? app.bundleURL.flatMap { Bundle(url: $0)?.executableURL?.path } : nil))
}

func windowOwners(onScreen: Bool = false) -> [WindowOwner] {
  let options: CGWindowListOption = onScreen ? [.optionOnScreenOnly, .excludeDesktopElements] : [.optionAll, .excludeDesktopElements]
  let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] ?? []
  return list.compactMap { w in
    guard let pid = w[kCGWindowOwnerPID as String] as? pid_t, pid > 0 else { return nil }
    let bounds = w[kCGWindowBounds as String] as? [String: Any]
    return WindowOwner(pid: pid, name: w[kCGWindowOwnerName as String] as? String ?? "",
      layer: w[kCGWindowLayer as String] as? Int ?? -1, visible: onScreen || w[kCGWindowIsOnscreen as String] as? Bool == true,
      width: bounds?["Width"] as? Double, height: bounds?["Height"] as? Double, alpha: w[kCGWindowAlpha as String] as? Double)
  }
}

// Only inspect executable paths, never arguments or the environment. Skip
// programs nested in Frameworks, PlugIns and other auxiliary bundles.
func executablePath(_ pid: pid_t) -> String? {
  var bytes = [CChar](repeating: 0, count: 4096)
  guard pid > 0, proc_pidpath(pid, &bytes, UInt32(bytes.count)) > 0 else { return nil }
  return String(cString: bytes)
}

func applicationExecutables() -> [(pid_t, String)] {
  var ids = [pid_t](repeating: 0, count: max(0, Int(proc_listallpids(nil, 0))) + 128)
  let count = ids.withUnsafeMutableBytes { proc_listallpids($0.baseAddress, Int32($0.count)) }
  return ids.prefix(max(0, Int(count))).compactMap { pid in
    guard let path = executablePath(pid), path.contains(".app/Contents/MacOS/"), !path.contains("/Contents/Frameworks/"),
      !path.contains("/Contents/PlugIns/") else { return nil }
    return (pid, path)
  }
}

// Recover bundle metadata for a process absent from LaunchServices. Only
// consider an app's own executable, never a nested framework or plug-in.
func inferredRecord(_ pid: pid_t, _ executable: String?, _ owners: [WindowOwner]) -> AppRecord? {
  guard let executable, let range = executable.range(of: ".app/Contents/MacOS/", options: .backwards),
    !executable.contains("/Contents/Frameworks/"), !executable.contains("/Contents/PlugIns/") else { return nil }
  let path = String(executable[..<range.lowerBound]) + ".app"
  let url = URL(fileURLWithPath: path)
  guard let bundle = Bundle(url: url), bundle.executableURL?.path == executable else { return nil }
  let owner = owners.first { $0.pid == pid && !$0.name.isEmpty }
  let name = owner?.name ?? url.deletingPathExtension().lastPathComponent
  let regular = bundle.object(forInfoDictionaryKey: "LSUIElement") as? Bool != true &&
    bundle.object(forInfoDictionaryKey: "LSBackgroundOnly") as? Bool != true
  return AppRecord(pid: pid, name: name, bundle: bundle.bundleIdentifier ?? "", regular: regular, path: path, executable: executable)
}

func processFact(_ pid: pid_t, owners: [WindowOwner], path: String? = nil, listed: AppRecord? = nil) -> ProcessFact {
  let exe = path ?? executablePath(pid)
  let alive = pid > 0 && (exe != nil || kill(pid, 0) == 0)
  let lookup = listed ?? NSRunningApplication(processIdentifier: pid).map { appRecord($0) }
  return ProcessFact(processPid: pid, executable: exe, alive: alive, lookup: lookup,
    inferred: lookup == nil ? inferredRecord(pid, exe, owners) : nil)
}

func inventory(_ apps: [NSRunningApplication], owners: [WindowOwner], includeExecutables: Bool) -> AppInventory {
  // Do not probe hundreds of unrelated services while polling a cold launch.
  let ws = apps.filter { $0.activationPolicy != .prohibited }.map { appRecord($0) }
  var processes: [ProcessFact] = []
  var seen = Set<pid_t>()
  for record in ws where record.pid > 0 && seen.insert(record.pid).inserted {
    processes.append(processFact(record.pid, owners: owners, listed: record))
  }
  for owner in owners where seen.insert(owner.pid).inserted {
    processes.append(processFact(owner.pid, owners: owners))
  }
  let missing = Set(ws.filter { $0.pid <= 0 }.compactMap(\.executable))
  if includeExecutables && !missing.isEmpty {
    for (pid, exe) in applicationExecutables() where missing.contains(exe) && seen.insert(pid).inserted {
      processes.append(processFact(pid, owners: owners, path: exe))
    }
  }
  return InventoryInput(workspace: ws, owners: owners, processes: processes).verified()
}

func processStart(_ pid: pid_t) -> UInt64? {
  var info = proc_bsdinfo()
  let size = Int32(MemoryLayout.size(ofValue: info))
  guard pid > 0, proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else { return nil }
  return info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec
}

struct AppRef {
  let record: AppRecord
  let source: String
  let start: UInt64?
  var pid: pid_t { record.pid }
  var name: String { record.name }
  var bundleId: String { record.bundle }
  var bundleURL: URL? { record.path.map { URL(fileURLWithPath: $0) } }

  var alive: Bool {
    guard pid > 0 else { return false }
    if let start, processStart(pid) != start { return false }
    if let expected = record.executable { return executablePath(pid) == expected }
    return kill(pid, 0) == 0
  }
}

func realApp(_ record: AppRecord, source: String = "list") throws -> AppRef {
  let ref = AppRef(record: record, source: source, start: processStart(record.pid))
  guard !record.helper, ref.alive else {
    throw HelperError("\(record.name) has no running process. Reopen it.")
  }
  return ref
}

func frontWindowPid(_ owners: [WindowOwner]) -> pid_t? {
  owners.first { $0.pid > 0 && $0.canConfirmFocus }?.pid
}

func frontWindowPid() -> pid_t? {
  frontWindowPid(windowOwners(onScreen: true))
}

func isInFront(_ pid: pid_t, workspace: pid_t?, window: @autoclosure () -> pid_t?) -> Bool {
  pid > 0 && (workspace == pid || window() == pid)
}

func isInFront(_ pid: pid_t) -> Bool {
  isInFront(pid, workspace: NSWorkspace.shared.frontmostApplication?.processIdentifier, window: frontWindowPid())
}

func frontPid() -> pid_t? {
  if let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier, pid > 0 { return pid }
  return frontWindowPid()
}

// Used in hit testing and click logging. Metadata can still be useful when
// the workspace has lost the process number. Keep the caller's PID throughout.
func metadata(_ pid: pid_t) -> AppRecord? {
  guard pid > 0 else { return nil }
  if let app = NSRunningApplication(processIdentifier: pid) { return appRecord(app) }
  return inferredRecord(pid, executablePath(pid), []) ?? (try? findApp(String(pid)))?.record
}

// Runs before serve(), without touching NSWorkspace, the window server or AX.
func lookupFixture(_ query: String) -> Never {
  guard let input = try? JSONDecoder().decode(InventoryInput.self, from: FileHandle.standardInput.readDataToEndOfFile()) else { exit(1) }
  do {
    let all = input.verified()
    let hit = try input.resolve(query)
    let lookup = input.processes.first { $0.processPid == hit.record.pid }?.lookup
    writeLine(["lookupPid": lookup?.pid as Any? ?? NSNull(), "pid": hit.record.pid, "source": hit.source,
      "front": frontWindowPid(input.owners) as Any? ?? NSNull(), "appPids": all.regularApps.map(\.pid), "apps": all.regularApps.map(\.name)])
  } catch let e as HelperError { writeLine(["error": e.message]) }
  catch { exit(1) }
  exit(0)
}
