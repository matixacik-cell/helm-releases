import AppKit
import ApplicationServices
import Foundation

func uptimeMs() -> Double { Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000 }

/// The main run loop receives AX notifications even when the command queue is waiting.
/// Keep only the most recent pulse. No elements, text, or queued work per notification.
final class AppChanges {
  let pid: pid_t
  private var observer: AXObserver?
  private let condition = NSCondition()
  private var last = 0.0
  var pulse: Double { condition.withLock { last } }
  var available: Bool { observer != nil }

  init(_ pid: pid_t) {
    self.pid = pid
    var ref: AXObserver?
    guard AXObserverCreate(pid, { _, _, _, context in
      guard let context else { return }
      let changes = Unmanaged<AppChanges>.fromOpaque(context).takeUnretainedValue()
      changes.condition.withLock {
        changes.last = uptimeMs()
        changes.condition.broadcast()
      }
    }, &ref) == .success, let ref else { return }
    let app = appElement(pid)
    let context = Unmanaged.passUnretained(self).toOpaque()
    let names = [kAXCreatedNotification, kAXUIElementDestroyedNotification, kAXValueChangedNotification,
      kAXTitleChangedNotification, kAXFocusedUIElementChangedNotification, kAXFocusedWindowChangedNotification,
      kAXMainWindowChangedNotification, kAXWindowCreatedNotification, kAXSelectedChildrenChangedNotification,
      kAXLayoutChangedNotification]
    for name in names {
      if AXObserverAddNotification(ref, app, name as CFString, context) == .success { observer = ref }
    }
    if available { CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(ref), .commonModes) }
  }

  /// Drain callbacks before releasing their unretained context. Called only from a worker.
  func close() {
    guard let observer else { return }
    DispatchQueue.main.sync {
      CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .commonModes)
    }
    self.observer = nil
  }

  /// Remember the pulse from BEFORE the read so an update during it cannot be missed.
  func wait(since: Double, until deadline: Double, job: Job) throws {
    condition.lock()
    defer { condition.unlock() }
    while last == since {
      try job.check()
      let left = deadline - uptimeMs()
      if left <= 0 { break }
      _ = condition.wait(until: Date().addingTimeInterval(min(10, left) / 1000))
    }
    try job.check()
  }

  func settle(until deadline: Double, job: Job) throws {
    let start = uptimeMs()
    while true {
      let seen = pulse
      let end = available ? min(deadline, max(start, seen) + 30) : deadline
      if end <= uptimeMs() { return }
      try wait(since: seen, until: end, job: job)
    }
  }
}

/// One optional subscription. A separate serial queue keeps it alive during a long
/// wait_for, without racing the command's "before" or stacking up slow tree reads.
private let stream = DispatchQueue(label: "helm.computer.watch")
private var watching: Watch?
private var frames: FrameWatch?

private final class Watch {
  let app: AppRef
  let changes: AppChanges
  let timer = DispatchSource.makeTimerSource(queue: stream)
  var before: Snapshot
  var seen = 0.0
  var lastRead = 0.0
  var lastSent = 0.0

  init(_ app: AppRef) throws {
    self.app = app
    let listener = AppChanges(app.pid)
    do {
      before = try snapshot(app, windowQuery: nil, opts: TreeOptions(), remember: false)
    } catch {
      listener.close()
      throw error
    }
    changes = listener
    timer.schedule(deadline: .now() + .milliseconds(50), repeating: .milliseconds(50))
    timer.setEventHandler { [weak self] in self?.tick() }
    timer.resume()
  }

  func close() {
    timer.cancel()
    changes.close()
  }

  func tick() {
    guard app.alive, AXIsProcessTrusted() else {
      close()
      watching = nil
      return
    }
    let now = uptimeMs()
    let pulse = changes.pulse
    guard now - lastSent >= 50, pulse != seen || now - lastRead >= 250 else { return }
    lastRead = now
    seen = pulse
    let options = TreeOptions(deadline: Date().addingTimeInterval(0.12))
    guard let after = try? snapshot(app, windowQuery: nil, opts: options, remember: false),
      Date() < options.deadline else { return }
    let delta = diff(before: before, after: after)
    before = after
    guard delta != "Nothing changed on screen." else { return }
    writeLine(["event": "changes", "app": appInfo(app), "changes": compactChanges(delta),
               "focused": after.focusedId ?? NSNull()])
    lastSent = uptimeMs()
  }
}

func compactChanges(_ delta: String) -> String {
  if delta.utf8.count <= 2048 { return delta }
  var prefix = String(decoding: delta.utf8.prefix(2000), as: UTF8.self)
  if let end = prefix.lastIndex(of: "\n") { prefix = String(prefix[..<end]) }
  return prefix + "\n… more changes (read the tree)"
}

func watch(_ req: [String: Any]) throws -> [String: Any] {
  try stream.sync {
    frames?.close()
    frames = nil
    watching?.close()
    watching = nil
    guard req["on"] as? Bool == true else { return ["on": false] }
    let ref: AppRef?
    if req["app"] != nil {
      guard let name = req["app"] as? String, !name.isEmpty else { throw HelperError("Invalid app.") }
      try requireAX()
      ref = try findApp(name)
    } else {
      ref = nil
    }
    // A named window may be painted entirely without AX. Start the stream
    // before taking the optional baseline, which can be slow in such apps.
    if req["frames"] as? Bool == true && CGPreflightScreenCaptureAccess() {
      let skip = req["exclude_windows"] as? [CGWindowID] ?? []
      frames = FrameWatch(ref, req["watch"] as? String ?? "", skip)
    }
    if let ref, !accessibilityRefused(ref), !pictureOnlyEditor(ref.bundleId) {
      watching = try? Watch(ref)
    }
    var result: [String: Any] = ["on": watching != nil || frames != nil, "frames": frames != nil,
                                "observer": watching?.changes.available ?? false]
    if let ref { result["app"] = appInfo(ref) }
    return result
  }
}
