import AppKit
import ApplicationServices

// AX and CG use a top-left origin on the primary display. AppKit uses
// the bottom left, even for screens above or to the left of the primary.
func usableScreens() -> [[CGFloat]] {
  DispatchQueue.main.sync {
    let displays = NSScreen.screens
    guard let top = displays.first?.frame.maxY else { return [] }
    return displays.map {
      let f = $0.visibleFrame
      return [f.minX, top - f.maxY, f.width, f.height]
    }
  }
}

private func checkedAttribute(_ el: AXUIElement, _ key: String, optional: Bool = false) throws -> AnyObject? {
  var value: CFTypeRef?
  let error = AXUIElementCopyAttributeValue(el, key as CFString, &value)
  if optional && (error == .attributeUnsupported || error == .noValue) { return nil }
  guard error == .success else { throw HelperError("Accessibility couldn’t read \(key) (\(error.rawValue)).") }
  return value
}

func liveList(_ ref: AppRef, timeout: Float = 1) throws -> [AXUIElement] {
  guard ref.alive else { throw HelperError("The app closed.") }
  let app = appElement(ref.pid)
  AXUIElementSetMessagingTimeout(app, timeout)
  guard let list = cfElements(try checkedAttribute(app, kAXWindowsAttribute)) else {
    throw HelperError("Accessibility couldn’t list the windows.")
  }
  return try list.filter { window in
    let subrole = cfString(try checkedAttribute(window, kAXSubroleAttribute, optional: true))
    return subrole == nil || subrole == kAXStandardWindowSubrole || subrole == kAXUnknownSubrole
  }
}

// Only exact, enabled creation commands. Never send an unconstrained
// shortcut into a terminal or guess which menu item a prefix describes.
func newLiveWindow(_ ref: AppRef, _ job: Job, onlyIfEmpty: Bool = false) throws {
  let app = appElement(ref.pid)
  if onlyIfEmpty { AXUIElementSetMessagingTimeout(app, 0.12) }
  guard let bar = try checkedAttribute(app, kAXMenuBarAttribute), CFGetTypeID(bar) == AXUIElementGetTypeID(),
    let items = cfElements(try checkedAttribute(bar as! AXUIElement, kAXChildrenAttribute))
    else { throw HelperError("The app has no accessible menu bar.") }
  var document: AXUIElement?
  var window: AXUIElement?
  for root in items {
    guard let children = cfElements(try checkedAttribute(root, kAXChildrenAttribute, optional: true)),
      let menu = children.first, let commands = cfElements(try checkedAttribute(menu, kAXChildrenAttribute, optional: true))
      else { continue }
    for item in commands {
      let name = cfString(try checkedAttribute(item, kAXTitleAttribute, optional: true))
      if name == "New Window" { window = item; break }
      if name == "New" || name == "New Document" { document = item }
    }
    if window != nil { break }
  }
  guard let item = window ?? (onlyIfEmpty ? nil : document), cfBool(try checkedAttribute(item, kAXEnabledAttribute)) == true else {
    throw HelperError("I couldn’t find an enabled New Window command in \(ref.name).")
  }
  if onlyIfEmpty {
    try waitForHands(job)
    guard isInFront(ref.pid), try liveList(ref, timeout: 0.12).isEmpty else { return }
  }
  try job.check()
  guard AXUIElementPerformAction(item, kAXPressAction as CFString) == .success else {
    throw HelperError("Accessibility couldn’t create a window in \(ref.name).")
  }
}

func liveWindows(_ req: [String: Any], job: Job) throws -> [String: Any] {
  try requireAX()
  guard let query = req["app"] as? String, let pid = pid_t(query), pid > 0 else { throw HelperError("Missing window owner.") }
  let ref = try findApp(query)
  let changes = req["changes"] as? [[String: Any]] ?? []
  guard changes.count <= 16 else { throw HelperError("Too many window changes.") }
  var list = try liveList(ref)
  let initial = Dictionary(uniqueKeysWithValues: list.map { (idFor($0, pid: pid), $0) })
  if !changes.isEmpty {
    try waitForHands(job)
    if changes.first?["op"] as? String != "minimize" { try activate(pid, job: job) }
  }
  for change in changes {
    try job.check()
    guard ref.alive, let op = change["op"] as? String else { throw HelperError("The app changed.") }
    if op == "new" && changes.count == 1 {
      try newLiveWindow(ref, job)
      let end = uptimeMs() + 2000
      repeat {
        try job.sleep(ms: 20)
        list = try liveList(ref)
        let added = list.filter { initial[idFor($0, pid: pid)] == nil }
        if added.count == 1 { break }
        if !added.isEmpty || uptimeMs() >= end { throw HelperError("I couldn’t confirm one new window in \(ref.name).") }
      } while true
      break
    }
    guard let id = change["id"] as? String, let win = initial[id] else { throw HelperError("The requested window is gone.") }
    func write(_ key: String, _ value: CFTypeRef) throws {
      try job.check()
      let result = AXUIElementSetAttributeValue(win, key as CFString, value)
      guard result == .success else { throw HelperError("\(ref.name) refused \(key) (\(result.rawValue)).") }
    }
    func raise() throws {
      try job.check()
      guard AXUIElementPerformAction(win, kAXRaiseAction as CFString) == .success else { throw HelperError("I couldn’t raise the window.") }
    }
    switch op {
    case "set":
      guard let f = change["frame"] as? [Double], f.count == 4, f.allSatisfy({ $0.isFinite }), f[2] > 0, f[3] > 0,
        let old = frameOf(win) else { throw HelperError("I couldn’t read the window frame.") }
      var origin = CGPoint(x: f[0], y: f[1])
      var size = CGSize(width: f[2], height: f[3])
      guard let pos = AXValueCreate(.cgPoint, &origin), let dim = AXValueCreate(.cgSize, &size) else { throw HelperError("Invalid frame.") }
      // Shrink before moving to an edge. Grow on the destination display.
      if old.size != size && (size.width < old.width || size.height < old.height) { try write(kAXSizeAttribute, dim) }
      if old.origin != origin { try write(kAXPositionAttribute, pos) }
      if size.width > old.width || size.height > old.height { try write(kAXSizeAttribute, dim) }
      try raise()
    case "raise": try raise()
    case "minimize", "restore", "fullscreen", "exit-fullscreen":
      let key = op == "minimize" || op == "restore" ? kAXMinimizedAttribute : "AXFullScreen"
      let desired = op == "minimize" || op == "fullscreen"
      try write(key, desired ? kCFBooleanTrue : kCFBooleanFalse)
      let deadline = uptimeMs() + 2000
      while cfBool(try checkedAttribute(win,key)) != desired {
        if uptimeMs() >= deadline { throw HelperError("I couldn’t confirm \(key).") }
        try job.sleep(ms: 25)
      }
    default: throw HelperError("Unknown window operation.")
    }
  }
  if !changes.isEmpty { list = try liveList(ref) }
  let screens = usableScreens()
  let focused = attr(appElement(pid), kAXFocusedWindowAttribute)
  let windows = try list.enumerated().map { index, win -> [String: Any] in
    try job.check()
    guard let frame = frameOf(win), !frame.isEmpty else { throw HelperError("Accessibility couldn’t read a window frame.") }
    let display = screens.indices.max { i,j in
      func area(_ a: [CGFloat]) -> CGFloat {
        let r = frame.intersection(CGRect(x:a[0],y:a[1],width:a[2],height:a[3]))
        return r.isNull ? 0 : r.width*r.height
      }
      return area(screens[i]) < area(screens[j])
    }
    return ["id": idFor(win, pid: pid), "app": ref.name, "order": index, "display": (display ?? 0)+1,
      "title": cfString(try checkedAttribute(win, kAXTitleAttribute, optional: true)) ?? "",
      "focused": focused.map { CFEqual(win, $0) } ?? false,
      "minimized": cfBool(try checkedAttribute(win, kAXMinimizedAttribute, optional: true)) ?? false,
      "fullscreen": cfBool(try checkedAttribute(win, "AXFullScreen", optional: true)) ?? false,
      "frame": [frame.minX, frame.minY, frame.width, frame.height]]
  }
  return ["windows": windows]
}
