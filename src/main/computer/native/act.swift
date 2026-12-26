// Batches of actions. His own mouse pointer is never moved: a click is done through accessibility when
// the element allows it (press, confirm, pick, focus, select), else as mouse events delivered to that app's
// process only (CGEventPostToPid: the system pointer stays put). The one exception is an app that ignores those: on
// request ("real_mouse"), a real click with the pointer put straight back. A batch stops at the first failure and
// reports what changed on screen, and how each click got through.
import AppKit
import ApplicationServices
import Carbon.HIToolbox
import Foundation

let MARK: Int64 = 0x4845_4C4D  // "HELM": set on every event the helper posts

func eventSource() -> CGEventSource? {
  let s = CGEventSource(stateID: .hidSystemState)
  s?.userData = MARK
  return s
}

// MARK: - Keys

let NAMED_KEYS: [String: CGKeyCode] = [
  "return": 36, "enter": 36, "tab": 48, "space": 49, "backspace": 51, "delete": 51, "forwarddelete": 117,
  "escape": 53, "esc": 53, "left": 123, "right": 124, "down": 125, "up": 126, "home": 115, "end": 119,
  "pageup": 116, "pagedown": 121, "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98,
  "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
]

let ANSI: [Character: CGKeyCode] = [
  "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13,
  "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25,
  "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "l": 37, "j": 38,
  "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "`": 50,
]

/// Character -> key code for the Mac's current keyboard layout (so ⌘S is S on AZERTY too).
/// Read once, on the main thread (the input-source calls require it).
var layoutMap: [Character: CGKeyCode]?

func keyMap() -> [Character: CGKeyCode] {
  if let m = layoutMap { return m }
  var map = ANSI
  let build = {
    guard let src = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
      let ptr = TISGetInputSourceProperty(src, kTISPropertyUnicodeKeyLayoutData)
    else { return }
    let data = Unmanaged<CFData>.fromOpaque(ptr).takeUnretainedValue() as Data
    data.withUnsafeBytes { raw in
      guard let layout = raw.bindMemory(to: UCKeyboardLayout.self).baseAddress else { return }
      for code in 0..<128 {
        var dead: UInt32 = 0
        var len = 0
        var chars = [UniChar](repeating: 0, count: 4)
        let r = UCKeyTranslate(layout, UInt16(code), UInt16(kUCKeyActionDisplay), 0, UInt32(LMGetKbdType()), OptionBits(kUCKeyTranslateNoDeadKeysBit), &dead, 4, &len, &chars)
        if r == noErr, len == 1, let ch = String(utf16CodeUnits: chars, count: len).lowercased().first, ch.isLetter || ch.isNumber || ch.isPunctuation || ch.isSymbol {
          if map[ch] == nil || ANSI[ch] != nil { map[ch] = CGKeyCode(code) }
        }
      }
    }
  }
  if Thread.isMainThread { build() } else { DispatchQueue.main.sync(execute: build) }
  layoutMap = map
  return map
}

func parseCombo(_ combo: String) throws -> (CGKeyCode, CGEventFlags) {
  let parts = combo.lowercased().replacingOccurrences(of: " ", with: "").split(separator: "+").map(String.init)
  guard let keyName = parts.last, !keyName.isEmpty else { throw HelperError("key needs keys like \"cmd+s\" or \"enter\"") }
  var flags: CGEventFlags = []
  for m in parts.dropLast() {
    switch m {
    case "cmd", "command", "⌘", "meta", "super": flags.insert(.maskCommand)
    case "shift", "⇧": flags.insert(.maskShift)
    case "option", "opt", "alt", "⌥": flags.insert(.maskAlternate)
    case "ctrl", "control", "⌃": flags.insert(.maskControl)
    case "fn": flags.insert(.maskSecondaryFn)
    default: throw HelperError("Unknown modifier \"\(m)\" in \"\(combo)\" (use cmd, shift, option, ctrl).")
    }
  }
  if let code = NAMED_KEYS[keyName] { return (code, flags) }
  if keyName.count == 1, let ch = keyName.first, let code = keyMap()[ch] { return (code, flags) }
  throw HelperError("Unknown key \"\(keyName)\" in \"\(combo)\".")
}

/// Tests can only post to their own explicitly named process. No fallback to global keys.
func postKeys(_ down: CGEvent?, _ up: CGEvent?, fixture: pid_t?) {
  for event in [down, up].compactMap({ $0 }) {
    event.setIntegerValueField(.eventSourceUserData, value: MARK)
    if let fixture { event.postToPid(fixture) }
    else if env["HELM_COMPUTER_NO_ACTIVATE"] != "1" { event.post(tap: .cghidEventTap) }
  }
}

func pressKey(_ code: CGKeyCode, flags: CGEventFlags, fixture: pid_t?, job: Job) throws {
  if code == 53 {
    // Tell Helm first: this Escape is ours, not his Stop.
    writeLine(["event": "esc"])
    try job.sleep(ms: 40)
  }
  let src = eventSource()
  let down = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: true)
  let up = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: false)
  down?.flags = flags
  up?.flags = flags
  try job.check()
  postKeys(down, up, fixture: fixture)
}

/// The user may have switched apps while we were waiting for a keyboard gap.
func checkKeyboard(_ expected: pid_t?) throws {
  guard let expected, env["HELM_COMPUTER_NO_ACTIVATE"] != "1" else { return }
  if (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool == true {
    throw HelperError("The screen is locked. Unlock it before continuing.")
  }
  if frontPid() != expected {
    throw HelperError("The keyboard moved to another app. Read the app again before continuing.", focusRefused: true)
  }
}

func typeText(_ text: String, fixture: pid_t?, expected: pid_t?, job: Job) throws {
  let src = eventSource()
  var n = 0
  for ch in text {
    try job.check()
    if n % 40 == 0 { try checkKeyboard(expected) }
    if ch == "\n" || ch == "\r" {
      try pressKey(36, flags: [], fixture: fixture, job: job)
    } else if ch == "\t" {
      try pressKey(48, flags: [], fixture: fixture, job: job)
    } else {
      let units = Array(String(ch).utf16)
      let down = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true)
      let up = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false)
      down?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
      up?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
      down?.flags = []
      up?.flags = []
      postKeys(down, up, fixture: fixture)
    }
    n += 1
    // Let the app keep up with long text.
    if n % 40 == 0 { Thread.sleep(forTimeInterval: 0.004) }
  }
}

// MARK: - Mouse (never his pointer)

/// How each click or scroll of the running batch got through: ax, pid or warp (Helm tallies it per app).
var clickRecords: [[String: Any]] = []
/// Apps known to ignore events sent to their process (Helm passes them with each batch).
var warpBundles: Set<String> = []
var mouseEventNumber: Int64 = 0

/// Why the last click by id could not go through accessibility ("no AXPress action", "AXPress failed (-25204)"); nil = it was not tried.
var axMiss: String?

/// `key`: did the clicked window have the keyboard when the events were sent (nil = the app does not say).
func noteClick(_ method: String, pid: pid_t?, key: Bool? = nil) {
  var r: [String: Any] = ["method": method]
  if let pid, let app = metadata(pid) {
    r["bundleId"] = app.bundle
    r["app"] = app.name
  }
  if let key { r["key"] = key }
  if method != "ax", let axMiss { r["ax"] = axMiss }
  axMiss = nil
  clickRecords.append(r)
}

func isHelm(_ pid: pid_t) -> Bool {
  metadata(pid)?.bundle.hasPrefix("com.matixacik.helm") == true
}

/// The process that really owns an element (a sandboxed app's Save sheet lives in another process).
func ownerPid(_ k: Known) -> pid_t {
  var p: pid_t = 0
  return AXUIElementGetPid(k.el, &p) == .success && p > 0 ? p : k.pid
}

/// The window of that app holding the point (also behind other apps' windows). The windows on screen come front to
/// back; the full list (hidden ones, other desktops) promises no order, so it is only asked when none of those fits.
func windowOf(pid: pid_t, at p: CGPoint) -> (id: CGWindowID, origin: CGPoint)? {
  let lists: [CGWindowListOption] = [[.optionOnScreenOnly, .excludeDesktopElements], [.optionAll, .excludeDesktopElements]]
  for option in lists {
    guard let list = CGWindowListCopyWindowInfo(option, kCGNullWindowID) as? [[String: Any]] else { continue }
    for w in list where (w[kCGWindowOwnerPID as String] as? Int32) == pid {
      guard (w[kCGWindowAlpha as String] as? Double ?? 1) > 0,
        let b = w[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b), r.contains(p),
        let n = w[kCGWindowNumber as String] as? Int
      else { continue }
      return (CGWindowID(n), r.origin)
    }
  }
  return nil
}

/// Where a window is right now, by its window-server id (nil = it is gone).
func windowFrame(_ id: CGWindowID) -> CGRect? {
  guard let list = CGWindowListCopyWindowInfo([.optionIncludingWindow], id) as? [[String: Any]], let w = list.first,
    let b = w[kCGWindowBounds as String] as? NSDictionary
  else { return nil }
  return CGRect(dictionaryRepresentation: b)
}

// MARK: - The key window (why a click sent to an app can turn into a hover)

/// The accessibility window an element sits in (itself, when it is one).
func axWindow(of el: AXUIElement) -> AXUIElement? {
  if cfString(attr(el, kAXRoleAttribute)) == "AXWindow" { return el }
  guard let w = attr(el, kAXWindowAttribute), CFGetTypeID(w) == AXUIElementGetTypeID() else { return nil }
  return (w as! AXUIElement)
}

/// The app's accessibility window holding the point: by its own hit test, else the first of its windows (they come
/// front to back) whose frame holds it.
func axWindow(at p: CGPoint, pid: pid_t) -> AXUIElement? {
  var hit: AXUIElement?
  if AXUIElementCopyElementAtPosition(appElement(pid), Float(p.x), Float(p.y), &hit) == .success, let hit, let w = axWindow(of: hit) { return w }
  return windows(of: pid).first { frameOf($0)?.contains(p) == true }
}

/// Does that window have the keyboard: its app is the active one (as the app itself sees it) and it is that app's
/// focused window. Both are needed: an app in the background still names a focused window. nil = the app does not say.
func hasKeyboard(_ win: AXUIElement) -> Bool? {
  guard let focused = cfBool(attr(win, kAXFocusedAttribute)) ?? cfBool(attr(win, kAXMainAttribute)) else { return nil }
  var pid: pid_t = 0
  guard AXUIElementGetPid(win, &pid) == .success, pid > 0 else { return nil }
  let active = cfBool(attr(appElement(pid), kAXFrontmostAttribute)) ?? (frontPid() == pid)
  return focused && active
}

/// A mouse-down for a window that does not have the keyboard is a "first click": AppKit asks the view whether it takes
/// those (acceptsFirstMouse), a web page in Chrome says no, and the click is dropped while the hover still shows. A real
/// click would have given the window the keyboard first, so Helm does that through accessibility and waits for it
/// (an app that just came to the front needs a moment too). Returns what the window says afterwards.
func makeKey(_ win: AXUIElement?, job: Job) throws -> Bool? {
  guard let win, let key = hasKeyboard(win) else { return nil }
  if key { return true }
  // Native tests never take the keyboard from him.
  if ProcessInfo.processInfo.environment["HELM_COMPUTER_NO_ACTIVATE"] == "1" { return false }
  try waitForHands(job)
  let end = Date().addingTimeInterval(0.4)
  var asked = false
  while Date() < end {
    try job.sleep(ms: 20)
    if hasKeyboard(win) == true { return true }
    if !asked {
      asked = true
      var pid: pid_t = 0
      if AXUIElementGetPid(win, &pid) == .success, pid > 0 { AXUIElementSetAttributeValue(appElement(pid), kAXFrontmostAttribute as CFString, kCFBooleanTrue) }
      AXUIElementSetAttributeValue(win, kAXMainAttribute as CFString, kCFBooleanTrue)
      AXUIElementSetAttributeValue(win, kAXFocusedAttribute as CFString, kCFBooleanTrue)
      AXUIElementPerformAction(win, kAXRaiseAction as CFString)
    }
  }
  return hasKeyboard(win)
}

// WebKit can intermittently fail an AX hit test inside a web area. Never
// retry a successful answer, even when it identifies a different app.
private func accessibilityOwner(_ query: () -> (AXError, pid_t?)) -> pid_t? {
  let (error, owner) = query()
  if error == .cannotComplete || error == .notImplemented { return query().1 }
  return owner
}

private func windowOwner(at p: CGPoint, windows: [[String: Any]], display: CGRect?,
                         bundleOf: (pid_t) -> String) -> pid_t? {
  for w in windows {
    guard let owner = w[kCGWindowOwnerPID as String] as? pid_t, owner > 0,
      (w[kCGWindowAlpha as String] as? Double ?? 1) > 0,
      let b = w[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b), r.contains(p)
    else { continue }
    let bundle = bundleOf(owner)
    if bundle.hasPrefix("com.matixacik.helm") { continue }
    // A display-sized system layer can sit above every app while passing
    // clicks through. Keep panels, normal windows and full-screen apps.
    if let display, r == display, (w[kCGWindowLayer as String] as? Int ?? 0) > 0,
      ["com.apple.dock", "com.apple.windowserver", "com.apple.windowmanager"].contains(bundle.lowercased()) { continue }
    return owner
  }
  return nil
}

func processAt(_ p: CGPoint) -> pid_t? {
  let system = AXUIElementCreateSystemWide()
  let owner = accessibilityOwner {
    var hit: AXUIElement?
    let error = AXUIElementCopyElementAtPosition(system, Float(p.x), Float(p.y), &hit)
    guard error == .success, let hit else { return (error, nil) }
    var pid: pid_t = 0
    let status = AXUIElementGetPid(hit, &pid)
    return (status, status == .success && pid > 0 && !isHelm(pid) ? pid : nil)
  }
  if let owner { return owner }
  guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
  var id: CGDirectDisplayID = 0, count: UInt32 = 0
  let found = CGGetDisplaysWithPoint(p, 1, &id, &count) == .success && count == 1
  return windowOwner(at: p, windows: list, display: found ? CGDisplayBounds(id) : nil) { pid in
    if let bundle = metadata(pid)?.bundle, !bundle.isEmpty { return bundle }
    // WindowServer can run without an app bundle. Do not trust a window's
    // display name as proof of a system process.
    if let path = executablePath(pid), path.hasPrefix("/System/Library/"), path.hasSuffix("/WindowServer") {
      return "com.apple.windowserver"
    }
    return ""
  }
}

// Only synthetic answers and window records. No AX or window server access.
func hitTestFixture() -> Never {
  let data = FileHandle.standardInput.readDataToEndOfFile()
  guard let input = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
    let hits = input["hits"] as? [[String: Int32]], let windows = input["windows"] as? [[String: Any]],
    let bundles = input["bundles"] as? [String: String], let point = point(input)
  else { exit(1) }
  let display = (input["display"] as? NSDictionary).flatMap { CGRect(dictionaryRepresentation: $0) }
  var calls = 0
  let hit = accessibilityOwner {
    guard calls < hits.count else { exit(1) }
    let answer = hits[calls]
    calls += 1
    return (AXError(rawValue: answer["error"] ?? 0) ?? .failure, answer["pid"])
  }
  let owner = hit ?? windowOwner(at: point, windows: windows, display: display) { bundles[String($0)] ?? "" }
  writeLine(["calls": calls, "owner": owner as Any? ?? NSNull()])
  exit(0)
}

/// macOS has no public way to say which window an event sent to a process is for. These two are undocumented (the same
/// ones the window server fills in itself): without them AppKit drops the event as having no window. If a macOS update
/// removed them the click would do nothing, the AI is told, and the last resort still works; `npm run e2e:pointer` catches it.
let EVENT_WINDOW_FIELD = CGEventField(rawValue: 51)!
typealias SetWindowLocation = @convention(c) (CGEvent, CGPoint) -> Void
let setWindowLocation: SetWindowLocation? = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGEventSetWindowLocation").map { unsafeBitCast($0, to: SetWindowLocation.self) }

func aim(_ e: CGEvent, at p: CGPoint, window: (id: CGWindowID, origin: CGPoint)?) {
  guard let window else { return }
  e.setIntegerValueField(EVENT_WINDOW_FIELD, value: Int64(window.id))
  e.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(window.id))
  e.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(window.id))
  setWindowLocation?(e, CGPoint(x: p.x - window.origin.x, y: p.y - window.origin.y))
}

/// A mouse event for that app's process only: it never goes through the system's pointer.
func mouseEvent(_ type: CGEventType, at p: CGPoint, button: CGMouseButton, clicks: Int64, number: Int64) -> CGEvent? {
  guard let e = CGEvent(mouseEventSource: eventSource(), mouseType: type, mouseCursorPosition: p, mouseButton: button) else { return nil }
  e.setIntegerValueField(.eventSourceUserData, value: MARK)
  e.setIntegerValueField(.mouseEventClickState, value: clicks)
  e.setIntegerValueField(.mouseEventNumber, value: number)  // a down and its up belong together
  e.setDoubleValueField(.mouseEventPressure, value: [.leftMouseDown, .rightMouseDown, .leftMouseDragged, .rightMouseDragged].contains(type) ? 1 : 0)
  return e
}

func postToApp(_ type: CGEventType, at p: CGPoint, button: CGMouseButton, clicks: Int64, number: Int64, pid: pid_t, window: (id: CGWindowID, origin: CGPoint)?, flags: CGEventFlags? = nil) {
  guard let e = mouseEvent(type, at: p, button: button, clicks: clicks, number: number) else { return }
  if let flags { e.flags = flags }
  aim(e, at: p, window: window)
  e.postToPid(pid)
}

func clickInApp(_ p: CGPoint, pid: pid_t, button: CGMouseButton, count: Int) {
  let (downT, upT): (CGEventType, CGEventType) = button == .right ? (.rightMouseDown, .rightMouseUp) : (.leftMouseDown, .leftMouseUp)
  let window = windowOf(pid: pid, at: p)
  postToApp(.mouseMoved, at: p, button: button, clicks: 0, number: 0, pid: pid, window: window)
  usleep(8_000)
  for i in 1...max(1, count) {
    mouseEventNumber += 1
    postToApp(downT, at: p, button: button, clicks: Int64(i), number: mouseEventNumber, pid: pid, window: window)
    usleep(12_000)
    postToApp(upT, at: p, button: button, clicks: Int64(i), number: mouseEventNumber, pid: pid, window: window)
    if i < count { usleep(30_000) }
  }
}

/// Last resort, for an app that ignores events sent to its process: real events at that point, with his pointer
/// put straight back and his hand's movement held for that instant, so it never visibly jumps.
func withPointerAt(_ p: CGPoint, _ post: () -> Void) throws {
  // Tests can never reach his pointer.
  if ProcessInfo.processInfo.environment["HELM_COMPUTER_NO_WARP"] == "1" { throw HelperError("real_mouse is switched off here.") }
  let home = CGEvent(source: nil)?.location ?? p
  CGAssociateMouseAndMouseCursorPosition(0)
  CGWarpMouseCursorPosition(p)
  post()
  // The events travel to the window server on their own. Sent home at once, the pointer could be pulled back to the
  // click when they arrive, so they get a moment first, and the pointer is checked before his hand gets it back.
  usleep(30_000)
  CGWarpMouseCursorPosition(home)
  if let now = CGEvent(source: nil)?.location, hypot(now.x - home.x, now.y - home.y) > 2 {
    usleep(20_000)
    CGWarpMouseCursorPosition(home)
  }
  CGAssociateMouseAndMouseCursorPosition(1)
}

func realClick(_ p: CGPoint, button: CGMouseButton, count: Int) throws {
  let (downT, upT): (CGEventType, CGEventType) = button == .right ? (.rightMouseDown, .rightMouseUp) : (.leftMouseDown, .leftMouseUp)
  func post(_ type: CGEventType, _ clicks: Int64) {
    let e = CGEvent(mouseEventSource: eventSource(), mouseType: type, mouseCursorPosition: p, mouseButton: button)
    e?.setIntegerValueField(.eventSourceUserData, value: MARK)
    e?.setIntegerValueField(.mouseEventClickState, value: clicks)
    e?.post(tap: .cghidEventTap)
  }
  try withPointerAt(p) {
    for i in 1...max(1, count) {
      post(downT, Int64(i))
      usleep(12_000)
      post(upT, Int64(i))
      if i < count { usleep(30_000) }
    }
  }
}

/// Two processes of one app (its window may belong to a helper process of the same bundle).
func sameApp(_ a: pid_t, _ b: pid_t) -> Bool {
  guard let x = metadata(a)?.bundle, !x.isEmpty, let y = metadata(b)?.bundle else { return false }
  return x == y
}

func needsRealMouse(_ pid: pid_t?, asked: Bool) -> Bool {
  asked || pid.flatMap({ metadata($0)?.bundle }).map({ warpBundles.contains($0) }) == true
}

/// A click at a point: to the app's process, unless this app needs the last resort. Either way its window gets the
/// keyboard first (`el`: the element there, when known), or the app would take the click as a mere "first click".
func deliverClick(_ p: CGPoint, pid: pid_t?, el: AXUIElement? = nil, button: CGMouseButton, count: Int, realMouse: Bool, job: Job) throws {
  // A known element answers for itself (a menu item sits in no window: nothing to bring forward then).
  let key = try makeKey(el.map { axWindow(of: $0) } ?? pid.flatMap { axWindow(at: p, pid: $0) }, job: job)
  if needsRealMouse(pid, asked: realMouse) {
    // A real click goes to whatever is at that spot on screen. If that is another app's window (the app did not come
    // forward, something floats above it), the click must not happen at all.
    try waitForHands(job)
    if let pid, let top = processAt(p), top != pid, !sameApp(top, pid) {
      throw HelperError("Another app's window is over that spot, so a real click would land in it. Nothing was clicked.")
    }
    try job.check()
    try realClick(p, button: button, count: count)
    noteClick("warp", pid: pid, key: key)
    return
  }
  guard let pid else { throw HelperError("There is no app window at that point.") }
  try job.check()
  clickInApp(p, pid: pid, button: button, count: count)
  noteClick("pid", pid: pid, key: key)
}

/// A scroll at the point, for that app's process (the pointer stays where it is).
func deliverScroll(_ p: CGPoint?, pid: pid_t?, dy: Int32, dx: Int32, realMouse: Bool, job: Job) throws {
  guard let e = CGEvent(scrollWheelEvent2Source: eventSource(), units: .line, wheelCount: 2, wheel1: -dy, wheel2: -dx, wheel3: 0) else { return }
  e.setIntegerValueField(.eventSourceUserData, value: MARK)
  if let p { e.location = p }
  if let p, needsRealMouse(pid, asked: realMouse) {
    try waitForHands(job)
    if let pid, let top = processAt(p), top != pid, !sameApp(top, pid) {
      throw HelperError("Another app is over that spot. Nothing was scrolled.")
    }
    try job.check()
    try withPointerAt(p) { e.post(tap: .cghidEventTap) }
    noteClick("warp", pid: pid)
    return
  }
  guard let p, let pid else {
    guard env["HELM_COMPUTER_NO_WARP"] != "1" else { throw HelperError("No test window.") }
    try waitForHands(job)
    // Nowhere to aim it: the wheel event as it is, it does not move the pointer either.
    e.post(tap: .cghidEventTap)
    return
  }
  aim(e, at: p, window: windowOf(pid: pid, at: p))
  e.postToPid(pid)
  noteClick("pid", pid: pid)
}

/// True when that boolean attribute could be switched on.
func switchOn(_ el: AXUIElement, _ name: String) -> Bool {
  var settable = DarwinBoolean(false)
  guard AXUIElementIsAttributeSettable(el, name as CFString, &settable) == .success, settable.boolValue else { return false }
  return AXUIElementSetAttributeValue(el, name as CFString, kCFBooleanTrue) == .success
}

/// The click through accessibility alone, when the element allows it. True = done, and no pointer was involved.
func clickByAX(_ el: AXUIElement, what: String) -> Bool {
  let names = actions(el)
  var failed: String?
  func perform(_ name: String) -> Bool {
    guard names.contains(name) else { return false }
    let r = AXUIElementPerformAction(el, name as CFString)
    if r != .success { failed = "\(name) failed (\(r.rawValue))" }
    return r == .success
  }
  func done(_ ok: Bool, wanted: String) -> Bool {
    axMiss = ok ? nil : (failed ?? "no \(wanted) action")
    return ok
  }
  switch what {
  case "right_click":
    return done(perform(kAXShowMenuAction), wanted: kAXShowMenuAction)
  case "double_click":
    return done(perform("AXOpen"), wanted: "AXOpen")
  default:
    if perform(kAXPressAction) { return done(true, wanted: kAXPressAction) }
    let role = (attr(el, kAXRoleAttribute) as? String) ?? ""
    // Before Confirm: on a text field that action means pressing Return, and a click must not submit anything.
    if ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"].contains(role) { return done(switchOn(el, kAXFocusedAttribute), wanted: kAXPressAction) }
    if ["AXRow", "AXOutlineRow", "AXTableRow", "AXCell", "AXTab"].contains(role), switchOn(el, kAXSelectedAttribute) { return done(true, wanted: kAXPressAction) }
    return done(perform(kAXConfirmAction) || perform(kAXPickAction), wanted: kAXPressAction)
  }
}

// MARK: - Elements

func frameOf(_ el: AXUIElement) -> CGRect? {
  guard let p = cfPoint(attr(el, kAXPositionAttribute)), let s = cfSize(attr(el, kAXSizeAttribute)), s.width > 0, s.height > 0 else { return nil }
  return CGRect(origin: p, size: s)
}

/// The frame of the app's front window.
func frontWindowFrame(_ pid: pid_t) -> CGRect? {
  let app = AXUIElementCreateApplication(pid)
  guard let win = attr(app, kAXFocusedWindowAttribute) ?? attr(app, kAXMainWindowAttribute) else { return nil }
  return frameOf(win as! AXUIElement)
}

/// Listed but scrolled away is not an error: it is brought into view first.
func centerOf(_ el: AXUIElement, _ id: String, job: Job) throws -> CGPoint {
  _ = try bringIntoView(el, job: job)
  guard let f = frameOf(el) else { throw HelperError("\(id) has no place on screen (it may be hidden or gone): read the tree again.") }
  return CGPoint(x: f.midX, y: f.midY)
}

func actions(_ el: AXUIElement) -> [String] {
  var names: CFArray?
  guard AXUIElementCopyActionNames(el, &names) == .success, let arr = names as? [String] else { return [] }
  return arr
}

// Confirm each attempt with the ordered on-screen window list. A successful
// API return alone does not mean the requested process received focus.
func confirmedActivation(_ attempt: (String) throws -> Bool, confirm: () throws -> Bool) rethrows -> String? {
  for method in ["app", "ax", "open"] {
    if try attempt(method), try confirm() { return method }
  }
  return nil
}

func activate(_ pid: pid_t, job: Job, launching: Bool = false) throws {
  // Native tests click a window of their own and must never take the focus from him.
  if env["HELM_COMPUTER_NO_ACTIVATE"] == "1" { return }
  guard pid > 0 else { throw HelperError("Choose a running app.") }
  if isInFront(pid) { return }
  let ref = try findApp(String(pid))
  try waitForHands(job)
  let method = try confirmedActivation({ method in
    try job.check()
    guard ref.alive else { throw HelperError("\(ref.name) quit. Reopen it.") }
    switch method {
    case "app":
      guard let app = NSRunningApplication(processIdentifier: pid) else { return false }
      app.activate(options: [.activateAllWindows])
    case "ax":
      let element = appElement(pid)
      AXUIElementSetMessagingTimeout(element, 0.06)
      AXUIElementSetAttributeValue(element, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
      if let main = attr(element, kAXMainWindowAttribute), CFGetTypeID(main) == AXUIElementGetTypeID() {
        let window = main as! AXUIElement
        AXUIElementSetMessagingTimeout(window, 0.06)
        AXUIElementPerformAction(window, kAXRaiseAction as CFString)
      }
    default:
      guard let url = ref.bundleURL else { return false }
      let cfg = NSWorkspace.OpenConfiguration()
      cfg.activates = true
      NSWorkspace.shared.openApplication(at: url, configuration: cfg) { _, _ in }
    }
    return true
  }, confirm: {
    try pollUntil(uptimeMs() + (launching ? 120 : 250), sleep: job.sleep) {
      refreshApps()
      return isInFront(pid) && ref.alive
    }
  })
  // Opening promises a window. Every subsequent input must still confirm focus.
  guard let method else {
    if launching { return }
    throw HelperError("Could not bring \(ref.name) to the front. Check its window and try again.", focusRefused: true)
  }
  job.activated = method
}

func refuseSecure(_ password: Bool?) throws {
  if password == true { throw HelperError("SECURE_FIELD") }
}

// Canvas apps may expose no focused element. Ordinary typing checks once.
// Only private fills need positive confirmation of the exact field.
func ordinaryType(focusedPassword: () -> Bool?, send: () throws -> Void) throws {
  try refuseSecure(focusedPassword())
  try send()
}

let CARD = try! NSRegularExpression(pattern: "(?:\\d[ -]?){13,19}")

/// 13-19 digits (spaces / dashes allowed) that pass the Luhn check.
func looksLikeCard(_ text: String) -> Bool {
  let ns = text as NSString
  for m in CARD.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
    let digits = ns.substring(with: m.range).compactMap { $0.wholeNumberValue }
    guard digits.count >= 13 && digits.count <= 19 else { continue }
    var sum = 0
    for (i, d) in digits.reversed().enumerated() {
      var x = d
      if i % 2 == 1 { x *= 2; if x > 9 { x -= 9 } }
      sum += x
    }
    if sum % 10 == 0 { return true }
  }
  return false
}

// MARK: - Menus

func menuPress(_ pid: pid_t, path: [String]) throws -> String {
  guard !path.isEmpty else { throw HelperError("menu needs path like [\"File\", \"Save\"]") }
  let appEl = appElement(pid)
  guard let barV = attr(appEl, kAXMenuBarAttribute), CFGetTypeID(barV) == AXUIElementGetTypeID() else { throw HelperError("This app has no menu bar.") }
  var cur = barV as! AXUIElement
  for (i, name) in path.enumerated() {
    let want = name.lowercased().replacingOccurrences(of: "...", with: "…")
    var items = cfElements(attr(cur, kAXChildrenAttribute)) ?? []
    // A menu bar item's children = one AXMenu; its children = the items.
    if items.count == 1, cfString(attr(items[0], kAXRoleAttribute)) == "AXMenu" { items = cfElements(attr(items[0], kAXChildrenAttribute)) ?? [] }
    let titles = items.map { cfString(attr($0, kAXTitleAttribute)) ?? "" }
    guard let idx = titles.firstIndex(where: { $0.lowercased() == want }) ?? titles.firstIndex(where: { $0.lowercased().hasPrefix(want) }) else {
      let some = titles.filter { !$0.isEmpty }.prefix(20).joined(separator: ", ")
      throw HelperError("No menu item \"\(name)\". There: \(some)")
    }
    cur = items[idx]
    if i == path.count - 1 {
      if cfBool(attr(cur, kAXEnabledAttribute)) == false { throw HelperError("\"\(path.joined(separator: " > "))\" is greyed out right now.") }
      let r = AXUIElementPerformAction(cur, kAXPressAction as CFString)
      if r != .success { throw HelperError("Could not choose \"\(path.joined(separator: " > "))\" (\(r.rawValue)).") }
    }
  }
  return path.joined(separator: " > ")
}

// MARK: - App launch

func appURL(_ name: String) -> URL? {
  if let u = NSWorkspace.shared.urlForApplication(withBundleIdentifier: name) { return u }
  let fm = FileManager.default
  let dirs = ["/Applications", "/System/Applications", "/System/Applications/Utilities", "/Applications/Utilities", NSHomeDirectory() + "/Applications", "/System/Library/CoreServices"]
  for d in dirs {
    let p = "\(d)/\(name).app"
    if fm.fileExists(atPath: p) { return URL(fileURLWithPath: p) }
  }
  // Case-insensitive match in /Applications and /System/Applications.
  for d in dirs.prefix(2) {
    if let list = try? fm.contentsOfDirectory(atPath: d), let hit = list.first(where: { $0.lowercased() == "\(name.lowercased()).app" }) {
      return URL(fileURLWithPath: "\(d)/\(hit)")
    }
  }
  return nil
}

let launchLimitMs = 2500.0

func waitForWindow(deadline: Double, now: () -> Double = uptimeMs, sleep: (Double) throws -> Void,
                   ready: () throws -> Bool) rethrows -> Bool {
  try pollUntil(deadline - 40, now: now, sleep: sleep, ready: ready)
}

// Activating a process does not reopen its last closed window. Give the
// Dock-style request time to land before considering one menu operation.
func openRunningWindow(now: () -> Double = uptimeMs, sleep: (Double) throws -> Void,
                       visible: () -> Bool, restore: () throws -> Bool, activate: () throws -> Void,
                       reopen: () throws -> Void, create: () throws -> Void) rethrows {
  if try visible() || restore() {
    try activate()
    return
  }
  try reopen()
  let appeared = try pollUntil(now() + 450, now: now, sleep: sleep, ready: visible)
  try activate()
  if !appeared && !visible() { try create() }
}

func openApp(_ name: String, job: Job) throws -> AppRef {
  if let ref = try? findApp(name), ref.record.regular {
    if env["HELM_COMPUTER_NO_ACTIVATE"] == "1" { return ref }
    let pid = ref.pid
    func visible() -> Bool {
      // Match the usable size threshold of the windows command.
      windowOwners(onScreen: true).contains {
        $0.pid == pid && $0.canConfirmFocus && ($0.width ?? 0) > 80 && ($0.height ?? 0) > 80
      }
    }
    try waitForHands(job)
    try openRunningWindow(sleep: job.sleep, visible: visible, restore: {
      try job.check()
      let running = NSRunningApplication(processIdentifier: pid)
      if running?.isHidden == true { running?.unhide() }
      guard let list = try? liveList(ref, timeout: 0.12), !list.isEmpty else { return false }
      // Restore only one window. An existing window in another Space
      // needs activation, never another document.
      let win = list.first { cfBool(attr($0, kAXMinimizedAttribute)) != true } ?? list[0]
      if cfBool(attr(win, kAXMinimizedAttribute)) == true {
        try job.check()
        AXUIElementSetAttributeValue(win, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
      }
      try job.check()
      AXUIElementPerformAction(win, kAXRaiseAction as CFString)
      return true
    }, activate: {
      try activate(pid, job: job, launching: true)
    }, reopen: {
      try job.check()
      guard ref.alive, let url = ref.bundleURL else { throw HelperError("Couldn’t reopen \(ref.name).") }
      let config = NSWorkspace.OpenConfiguration()
      config.activates = true
      NSWorkspace.shared.openApplication(at: url, configuration: config) { _, _ in }
    }, create: {
      // Only a confirmed empty list permits creation. Never guess a
      // shortcut when Accessibility is unavailable or the app is busy.
      try job.check()
      guard ref.alive, !visible(), (try? liveList(ref, timeout: 0.12))?.isEmpty == true else { return }
      guard isInFront(pid) else { return }
      do { try newLiveWindow(ref, job, onlyIfEmpty: true) } catch is HelperError { /* Live checks for a late window. */ }
    })
    return ref
  }
  guard let url = appURL(name) else {
    if let app = runningApps().first(where: { appRecord($0).matches(name.lowercased()) }) {
      throw HelperError("\(app.localizedName ?? name) is listed by macOS but has no running process. Reopen it.")
    }
    throw HelperError("Could not find an app called \"\(name)\".")
  }
  let cfg = NSWorkspace.OpenConfiguration()
  try waitForHands(job)
  cfg.activates = true
  let bundle = Bundle(url: url)?.bundleIdentifier ?? name
  let lock = NSLock()
  var launched: NSRunningApplication?
  var failure: Error?
  let deadline = uptimeMs() + launchLimitMs
  job.launchDeadline = deadline
  NSWorkspace.shared.openApplication(at: url, configuration: cfg) { app, err in
    lock.withLock {
      launched = app
      failure = err
    }
  }
  // The completion can trail the first window. Check both kinds of window
  // while it is outstanding. Leave a small margin for the last OS call.
  var ref: AppRef?
  let ready = try waitForWindow(deadline: deadline, sleep: job.sleep) {
    try job.check()
    let (app, error) = lock.withLock { (launched, failure) }
    if let error { throw HelperError("\(name) did not open: \(error.localizedDescription)") }
    let owners = windowOwners()
    if ref?.alive != true {
      refreshApps()
      let apps = runningApps() + (app.map { [$0] } ?? [])
      let current = inventory(apps, owners: owners, includeExecutables: false)
      ref = (try? current.find(bundle, allowPrefix: false)).flatMap { try? realApp($0.record, source: $0.source) }
    }
    guard let ref else { return false }
    if owners.contains(where: { $0.pid == ref.pid && $0.visible && $0.layer == 0 }) { return true }
    let element = appElement(ref.pid)
    AXUIElementSetMessagingTimeout(element, 0.015)
    return cfElements(attr(element, kAXWindowsAttribute))?.isEmpty == false
  }
  guard let ref else { throw HelperError("\(name) has not started yet. Check apps again.") }
  job.launchReady = ready
  try activate(ref.pid, job: job, launching: true)
  return ref
}

enum ActionSnapshot: String {
  case none, small, full

  func options(_ req: [String: Any], launchDeadline: Double? = nil) -> TreeOptions {
    var opts = treeOptions(req)
    if self == .none { opts.maxNodes = 0 }
    if self == .small {
      opts.maxNodes = min(80, opts.maxNodes)
      // Preserve the settle interval for keys whose results appear late.
      let settle = max(0, min(150, num(req["settle_ms"]) ?? 150))
      opts.deadline = Date().addingTimeInterval((settle + 60) / 1000)
      opts.shortCalls = true
    }
    if let deadline = launchDeadline {
      opts.shortCalls = true
      opts.deadline = Date().addingTimeInterval(max(0, min(55, deadline - uptimeMs() - 35)) / 1000)
    }
    return opts
  }
}

// MARK: - wait_for

func findByLabel(_ pid: pid_t, label: String, role: String?) -> String? {
  let want = label.lowercased()
  guard let s = try? snapshot(try findApp(String(pid)), windowQuery: nil, opts: TreeOptions(maxNodes: 600, maxDepth: 40, deadline: Date().addingTimeInterval(0.4), menus: false)) else { return nil }
  for n in s.nodes where n.line.lowercased().contains(want) {
    if let role, !n.line.contains(" \(role)") { continue }
    return n.id
  }
  return nil
}

// MARK: - The batch

func num(_ v: Any?) -> Double? {
  if let d = v as? Double { return d }
  if let i = v as? Int { return Double(i) }
  if let s = v as? String { return Double(s) }
  return nil
}

func runBatch(_ req: [String: Any], job: Job) throws -> [String: Any] {
  try requireAX()
  let list = req["actions"] as? [[String: Any]] ?? []
  if list.contains(where: { $0["secure"] as? Bool == true }) {
    return try secureBatch(list, app: req["app"] as? String, job: job)
  }
  guard !list.isEmpty else { throw HelperError("act needs actions: [{\"do\": \"click\", \"id\": \"e3\"}, ...]") }
  guard list.count <= 30 else { throw HelperError("At most 30 actions per batch.") }
  if let form = req["privateForm"] as? [String: String] {
    return try fillFields(list, form: form, app: req["app"] as? String, job: job)
  }
  let mode = ActionSnapshot(rawValue: req["snapshot"] as? String ?? "") ?? .full
  var target: AppRef?
  if let query = req["app"] as? String {
    // A stale named target must never silently become the front app.
    if list.first?["do"] as? String == "open_app" { target = try? findApp(query) }
    else { target = try findApp(query) }
  }
  clickRecords = []
  warpBundles = Set(req["warp_apps"] as? [String] ?? [])
  // The "before" for the diff: the last read of that app, else read it now.
  var before: Snapshot? = target.flatMap { lastTree[$0.pid] }
  if mode != .none, before == nil, let t = target, list.first?["do"] as? String != "open_app" {
    before = try? snapshot(t, windowQuery: nil, opts: mode.options(req))
  }

  var events: AppChanges?
  defer { events?.close() }
  func observe(_ pid: pid_t?) {
    guard let pid, pid != events?.pid else { return }
    if let target, target.pid == pid, chromeReadingStuck(target) { return }
    events?.close()
    events = AppChanges(pid)
  }
  var done = 0
  var failure: [String: Any]?
  var notes: [String] = []
  var writtenHere: [Written] = [], changedByApp: [[String: Any]] = []
  // Every x,y was picked before the first step ran.
  let (stood, first) = places(list, batch: num(req["batch"]).map { Int($0) })
  for (i, a) in list.enumerated() {
    do {
      try job.check()
      let elementPid = (a["id"] as? String).flatMap { try? element($0).pid }
      job.launchDeadline = nil
      let opening = a["do"] as? String == "open_app"
      let observeAction = i < list.count - 1 || (!opening && mode != .none)
      if !opening && observeAction { observe(elementPid ?? target?.pid) }
      try job.check()
      job.place = stood[i]
      job.firstSpot = i == first && i + 1 < list.count && list[i + 1]["do"] as? String == "type"
      let note = try runAction(a, target: &target, job: job, events: events)
      if let w = job.written { writtenHere.append(w) }
      if let reads = job.reads { changedByApp.append(["index": i, "reads": clip(reads, 200)]) }
      (job.written, job.reads) = (nil, nil)
      if elementPid == nil && observeAction { observe(target?.pid) }
      if let note { notes.append(note) }
      if job.drags.last?["interrupted"] as? Bool == true { break }
      done += 1
      // A short breath between actions so the app reacts in order (menus, sheets).
      if i < list.count - 1 {
        let gap = max(0, min(40, num(req["gap_ms"]) ?? 40))
        if let events { try events.settle(until: uptimeMs() + gap, job: job) }
        else { try job.sleep(ms: gap) }
      }
    } catch is Aborted {
      throw Aborted()
    } catch let e as HelperError {
      failure = ["index": i, "error": e.message]
      if e.focusRefused { failure?["focusRefused"] = true }
      if let there = e.there { failure?["there"] = there }
      break
    }
  }
  if let drag = job.drags.last, drag["interrupted"] as? Bool == true {
    return ["done": done, "total": list.count, "interrupted": true, "drag": drag, "drags": job.drags,
      "failed": ["index": done, "error": "Paused because you used the mouse or keyboard. Say go to continue."]]
  }
  for reads in lastLook(writtenHere) where !changedByApp.contains(where: { $0["reads"] as? String == reads }) { changedByApp.append(["reads": clip(reads, 200)]) }
  // Read as soon as the app reports a change. Static and slow apps can use the full budget.
  try job.check()
  var changes = ""
  var focused: Any = NSNull()
  var appOut: Any = NSNull()
  var refused = false
  if target == nil && env["HELM_COMPUTER_NO_ACTIVATE"] == "1" { throw HelperError("Missing test app.") }
  let opening = list.last?["do"] as? String == "open_app"
  if let t = target ?? (opening ? nil : try? findApp(nil)) {
    // The pixels were waited for already.
    let watched = list.last?["pixels"] as? Bool == true && clickRecords.last?["pixels"] != nil
    let budget = watched ? 0 : max(0, min(150, num(req["settle_ms"]) ?? 150))
    let deadline = uptimeMs() + budget
    let options = mode.options(req, launchDeadline: job.launchDeadline)
    let original = before?.pid == t.pid ? before : nil
    // A quiet start does not mean a key, scroll, menu or AX press had no effect.
    // Only shorten the first look when the caller will check a delayed PID click
    // again. Scroll also records "pid", so the last action must itself be a click.
    let recheckedClick = req["recheck_click"] as? Bool == true && failure == nil &&
      clickRecords.last?["method"] as? String == "pid" &&
      ["click", "double_click", "right_click"].contains(list.last?["do"] as? String ?? "")
    var settled = false
    while mode != .none && (job.launchDeadline == nil || job.launchReady) && Date() < options.deadline {
      let seen = events?.pulse
      guard let after = try? snapshot(t, windowQuery: nil, opts: options) else { break }
      try job.check()
      let delta = diff(before: original, after: after)
      changes = (req["tree"] as? Bool == true) ? render(after) : delta
      focused = after.focusedId ?? NSNull()
      let remaining = min(deadline - uptimeMs(), options.deadline.timeIntervalSinceNow * 1000)
      if opening || settled || original == nil || remaining <= 0 ||
        (delta != "Nothing changed on screen." && !delta.hasPrefix("Focus: ")) { break }
      if let events, events.available, events.pid == t.pid, let seen {
        if recheckedClick {
          try events.settle(until: deadline, job: job)
          settled = true
        } else {
          // A notification wakes the read immediately. Keep v4's 25 ms checks
          // up to the original deadline for silent or unrelated notifications.
          try events.wait(since: seen, until: min(deadline, uptimeMs() + min(25, remaining)), job: job)
        }
      } else { try job.sleep(ms: min(25, remaining)) }
    }
    refused = accessibilityRefused(t, probe: true)
    if refused && mode != .none { changes = refusalText(t.name) }
    var info = appInfo(t)
    if refused, chromeReadingStuck(t), let start = t.start { info["chromeStuck"] = String(start) }
    appOut = info
  }
  var out: [String: Any] = ["done": done, "total": list.count, "refused": refused, "changes": changes, "focused": focused, "app": appOut]
  if let drag = job.drags.last { out["drag"] = drag; out["drags"] = job.drags }
  if let activated = job.activated { out["activated"] = activated }
  if let failure { out["failed"] = failure }
  if !notes.isEmpty { out["notes"] = notes }
  if !changedByApp.isEmpty { out["typed"] = changedByApp }
  if !clickRecords.isEmpty { out["clicks"] = clickRecords }
  return out
}

func point(_ a: [String: Any]) -> CGPoint? {
  guard let x = num(a["x"]), let y = num(a["y"]) else { return nil }
  return CGPoint(x: x, y: y)
}

/// One action. Returns a note for the AI (e.g. the id wait_for found), or nil.
func runAction(_ a: [String: Any], target: inout AppRef?, job: Job, events: AppChanges?) throws -> String? {
  let what = (a["do"] as? String ?? "").lowercased()
  let id = a["id"] as? String
  let fixture = env["HELM_COMPUTER_NO_ACTIVATE"] == "1" ? target?.pid : nil
  switch what {
  case "drag":
    let ref = try target ?? findApp(nil)
    target = ref
    return try drag(a, app: ref, job: job)
  case "click", "double_click", "right_click":
    let real = a["real_mouse"] as? Bool == true
    let button: CGMouseButton = what == "right_click" ? .right : .left
    let count = what == "double_click" ? 2 : 1
    if let id {
      let k = try element(id)
      (picked, choseAll) = (nil, false)
      target = (try? findApp(String(k.pid))) ?? target
      axMiss = nil
      if !real && clickByAX(k.el, what: what) {
        noteClick("ax", pid: k.pid)
        return nil
      }
      let p = try centerOf(k.el, id, job: job)
      try activate(k.pid, job: job)
      try deliverClick(p, pid: ownerPid(k), el: k.el, button: button, count: count, realMouse: real, job: job)
      return nil
    }
    guard var p = point(a) else { throw HelperError("\(what) needs an id (from the tree) or x and y.") }
    axMiss = nil
    var pid = processAt(p) ?? target?.pid
    var place = job.place
    if let was = place {
      // Another app lies there by now (the step before opened it): its own things count.
      place = was.pid == pid ? try was.again() : pid.flatMap { Standing(p, pid: $0) }
      if let place { p = place.at; pid = place.pid }
    }
    let watched = a["pixels"] as? Bool == true, seen = num(a["seen"]).map { Int($0) }
    // Text says where a thing went; without it, and for the first spot of a batch, the picture has to be the same.
    if watched || place == nil || job.firstSpot, let pid { try checkSpot(p, pid: pid, seen: seen, job: job) }
    choseAll = false
    picked = pid.map { pid in
      Picked(p: p, pid: pid, place: place, seen: seen, click: { try deliverClick($0, pid: pid, button: button, count: count, realMouse: real, job: job) })
    }
    // A real click would have brought that app forward; an event sent to it does not.
    if let pid { try activate(pid, job: job) }
    func click() throws { try deliverClick(p, pid: pid, button: button, count: count, realMouse: real, job: job) }
    if watched, let pid { try watchedClick(p, pid: pid, real: needsRealMouse(pid, asked: real), seen: seen, button: button, job: job, click) }
    else { try click() }
    return nil

  case "type":
    guard let text = a["text"] as? String else { throw HelperError("type needs text") }
    if looksLikeCard(text) { throw HelperError("CARD_NUMBER") }
    if let id {
      let k = try element(id)
      target = (try? findApp(String(k.pid))) ?? target
      try refuseSecure(readAttrs(k.el).map(isSecure))
      (picked, choseAll) = (nil, choseAll && writingFieldIs(k.el, k.pid))
      try activate(k.pid, job: job)
      if AXUIElementSetAttributeValue(k.el, kAXFocusedAttribute as CFString, kCFBooleanTrue) != .success {
        axMiss = nil
        try deliverClick(try centerOf(k.el, id, job: job), pid: ownerPid(k), el: k.el, button: .left, count: 1, realMouse: false, job: job)
      }
      try job.sleep(ms: 30)
    } else if let t = target {
      try activate(t.pid, job: job)
    }
    // Whatever has the keyboard now must not be a password field.
    try waitForHands(job)
    try ordinaryType(focusedPassword: {
      guard fixture == nil, let (el, _) = focusedElement(target?.pid) else { return nil }
      return readAttrs(el).map(isSecure)
    }, send: {
      let was = try beforeWriting(target?.pid, replaces: a["replaces"] as? String, after: a["after"] as? String, typing: true, job: job)
      try typeText(text, fixture: fixture, expected: target?.pid, job: job)
      (picked, choseAll) = (nil, false)
      if let was { (job.written, job.reads) = try afterWriting(was, text, fixture: fixture, expected: target?.pid, job: job) }
    })
    return nil

  case "key":
    guard let combo = a["keys"] as? String ?? a["key"] as? String else { throw HelperError("key needs keys like \"cmd+s\"") }
    let (code, flags) = try parseCombo(combo)
    if let t = target { try activate(t.pid, job: job) }
    try waitForHands(job)
    let times = max(1, min(20, Int(num(a["repeat"]) ?? 1)))
    if picked != nil, erases(combo) { _ = try beforeWriting(target?.pid, replaces: a["replaces"] as? String, after: nil, typing: false, job: job) }
    if combo.lowercased().replacingOccurrences(of: " ", with: "") == "cmd+a" { choseAll = true } else { (picked, choseAll) = (nil, false) }
    for _ in 0..<times {
      try job.check()
      try checkKeyboard(target?.pid)
      try pressKey(code, flags: flags, fixture: fixture, job: job)
    }
    return nil

  case "scroll":
    let dy = Int32(num(a["dy"]) ?? 0)
    let dx = Int32(num(a["dx"]) ?? 0)
    guard dy != 0 || dx != 0 else { throw HelperError("scroll needs dy (lines, + is down) or dx") }
    var p = point(a)
    var pid = p.flatMap(processAt) ?? target?.pid
    if let id {
      let k = try element(id)
      // A slider or stepper moves through accessibility, one step per line.
      if ["AXSlider", "AXIncrementor", "AXStepper"].contains((attr(k.el, kAXRoleAttribute) as? String) ?? "") {
        let step = (dy != 0 ? dy < 0 : dx > 0) ? kAXIncrementAction : kAXDecrementAction
        if actions(k.el).contains(step) {
          for _ in 0..<max(1, min(20, abs(Int(dy != 0 ? dy : dx)))) { AXUIElementPerformAction(k.el, step as CFString) }
          noteClick("ax", pid: k.pid)
          return nil
        }
      }
      p = try centerOf(k.el, id, job: job)
      pid = ownerPid(k)
    }
    pid = pid ?? frontPid()
    if let pid { try activate(pid, job: job) }
    // No place named: the middle of the app's front window, so the event can go to the app alone.
    if p == nil, let pid, let f = frontWindowFrame(pid) { p = CGPoint(x: f.midX, y: f.midY) }
    try deliverScroll(p, pid: pid, dy: dy, dx: dx, realMouse: a["real_mouse"] as? Bool == true, job: job)
    return nil

  case "menu":
    let path = (a["path"] as? [String]) ?? ((a["path"] as? String)?.components(separatedBy: ">").map { $0.trimmingCharacters(in: .whitespaces) } ?? [])
    guard let t = target else { throw HelperError("menu needs the app (set app on the batch)") }
    try activate(t.pid, job: job)
    _ = try menuPress(t.pid, path: path)
    return nil

  case "focus_app":
    (picked, choseAll) = (nil, false)
    let ref = try findApp(a["app"] as? String ?? target?.name)
    try activate(ref.pid, job: job)
    target = ref
    return nil

  case "open_app":
    (picked, choseAll) = (nil, false)
    guard let name = a["app"] as? String ?? target?.name else { throw HelperError("open_app needs app") }
    target = try openApp(name, job: job)
    return job.launchDeadline != nil && !job.launchReady ? "Waiting for \(name) to show its window. Read it again shortly." : nil

  case "wait_for":
    let timeout = max(50, min(15000, num(a["timeout_ms"]) ?? 3000))
    let gone = a["gone"] as? Bool ?? false
    let end = uptimeMs() + timeout
    while true {
      let seen = events?.pulse
      try job.check()
      if let id {
        let k = try element(id)
        let exists = readAttrs(k.el) != nil && frameOf(k.el) != nil
        if exists != gone { return nil }
      } else if let label = a["label"] as? String, let t = target {
        let hit = findByLabel(t.pid, label: label, role: a["role"] as? String)
        if (hit != nil) != gone { return hit.map { "found \(label): \($0)" } }
      } else {
        throw HelperError("wait_for needs id or label (and the batch's app)")
      }
      if uptimeMs() >= end { throw HelperError("Waited \(Int(timeout)) ms: \(gone ? "still there" : "not there yet").") }
      if let events, let seen { try events.wait(since: seen, until: min(end, uptimeMs() + 50), job: job) }
      else { try job.sleep(ms: min(50, end - uptimeMs())) }
    }

  case "wait":
    try job.sleep(ms: max(0, min(10000, num(a["ms"]) ?? 300)))
    return nil

  default:
    throw HelperError("Unknown action \"\(what)\". Use click, double_click, right_click, drag, type, key, scroll, menu, focus_app, open_app, wait_for, wait.")
  }
}
