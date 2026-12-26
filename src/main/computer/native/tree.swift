// Reading apps through the macOS Accessibility tree: a compact text list (role, label,
// value, short id) instead of a screenshot. Ids are stable for the helper's lifetime:
// the same element keeps its id across reads, so "what changed" diffs and later
// actions line up.
import AppKit
import ApplicationServices
import Foundation

// MARK: - Element ids

final class ElKey: Hashable {
  let el: AXUIElement
  init(_ e: AXUIElement) { el = e }
  static func == (a: ElKey, b: ElKey) -> Bool { CFEqual(a.el, b.el) }
  func hash(into h: inout Hasher) { h.combine(CFHash(el)) }
}

struct Known {
  let el: AXUIElement
  let pid: pid_t
  var seen: Int
}

var idOf: [ElKey: String] = [:]
var known: [String: Known] = [:]
var nextId = 1
var readCount = 0
// The watch queue and command queue share stable element ids, never diff baselines.
private let idLock = NSLock()

func idFor(_ el: AXUIElement, pid: pid_t) -> String {
  idLock.lock()
  defer { idLock.unlock() }
  let key = ElKey(el)
  if let id = idOf[key] {
    known[id]?.seen = readCount
    return id
  }
  let id = "e\(nextId)"
  nextId += 1
  idOf[key] = id
  known[id] = Known(el: el, pid: pid, seen: readCount)
  return id
}

/// Forget elements not seen in the last few reads (keeps memory flat in a long session).
func trimIds() {
  idLock.lock()
  defer { idLock.unlock() }
  guard known.count > 20000 else { return }
  let keep = readCount - 3
  for (id, k) in known where k.seen < keep {
    known.removeValue(forKey: id)
    idOf.removeValue(forKey: ElKey(k.el))
  }
}

func element(_ id: String) throws -> Known {
  idLock.lock()
  defer { idLock.unlock() }
  guard let k = known[id] else { throw HelperError("Unknown id \(id): read the app again (tree) and use an id from that list.") }
  return k
}

// MARK: - Attributes

let ATTRS: [String] = [
  kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, "AXRequired",
  kAXEnabledAttribute, kAXFocusedAttribute, kAXPositionAttribute, kAXSizeAttribute, kAXChildrenAttribute,
  kAXSelectedAttribute, "AXPlaceholderValue", "AXVisibleChildren", "AXHelp",
]
let ATTRS_CF = ATTRS as CFArray

struct Attrs {
  var role = ""
  var subrole = ""
  var title: String?
  var desc: String?
  var value: String?
  var numValue: Double?
  var enabled = true
  var focused = false
  var selected = false
  var frame: CGRect?
  var children: [AnyObject] = []
  var visibleChildren: [AnyObject]?
  var placeholder: String?
  var help: String?
  var address: String?
  var required: Bool?
  var fieldName: String?
}

func cfString(_ v: AnyObject?) -> String? {
  guard let v else { return nil }
  if CFGetTypeID(v) == CFStringGetTypeID() {
    let s = (v as! CFString) as String
    return s.isEmpty ? nil : s
  }
  return nil
}

func cfBool(_ v: AnyObject?) -> Bool? {
  guard let v else { return nil }
  if CFGetTypeID(v) == CFBooleanGetTypeID() { return CFBooleanGetValue((v as! CFBoolean)) }
  if CFGetTypeID(v) == CFNumberGetTypeID() { return (v as! NSNumber).boolValue }
  return nil
}

func cfElements(_ v: AnyObject?) -> [AXUIElement]? {
  guard let v, CFGetTypeID(v) == CFArrayGetTypeID() else { return nil }
  let arr = v as! [AnyObject]
  return arr.compactMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? ($0 as! AXUIElement) : nil }
}

func cfPoint(_ v: AnyObject?) -> CGPoint? {
  guard let v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
  var p = CGPoint.zero
  return AXValueGetValue(v as! AXValue, .cgPoint, &p) ? p : nil
}

func cfSize(_ v: AnyObject?) -> CGSize? {
  guard let v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
  var s = CGSize.zero
  return AXValueGetValue(v as! AXValue, .cgSize, &s) ? s : nil
}

func readAttrs(_ el: AXUIElement) -> Attrs? {
  var raw: CFArray?
  let err = AXUIElementCopyMultipleAttributeValues(el, ATTRS_CF, AXCopyMultipleAttributeOptions(rawValue: 0), &raw)
  guard err == .success, let arr = raw as? [AnyObject], arr.count == ATTRS.count else { return nil }
  var a = Attrs()
  a.role = cfString(arr[0]) ?? ""
  a.subrole = cfString(arr[1]) ?? ""
  a.title = cfString(arr[2])
  a.desc = cfString(arr[3])
  // Determine the role before asking for AXValue. Even a provider that
  // returns clear text for a secure control must never hand it to Helm.
  a.required = cfBool(arr[4])
  if !a.role.isEmpty, !isSecure(a), !FLATTEN.contains(a.role), !HEADINGS.contains(a.role),
     !SKIP.contains(a.role), let v = attr(el, kAXValueAttribute) {
    if let s = cfString(v) {
      a.value = s
    } else if CFGetTypeID(v) == CFNumberGetTypeID() {
      a.numValue = (v as! NSNumber).doubleValue
    } else if CFGetTypeID(v) == CFBooleanGetTypeID() {
      a.numValue = CFBooleanGetValue((v as! CFBoolean)) ? 1 : 0
    }
  }
  formFacts(el, &a)
  a.enabled = cfBool(arr[5]) ?? true
  a.focused = cfBool(arr[6]) ?? false
  if let p = cfPoint(arr[7]), let s = cfSize(arr[8]) { a.frame = CGRect(origin: p, size: s) }
  a.children = cfElements(arr[9]) ?? []
  a.selected = cfBool(arr[10]) ?? false
  a.placeholder = cfString(arr[11])
  a.visibleChildren = cfElements(arr[12])
  a.help = cfString(arr[13])
  return a
}

func attr(_ el: AXUIElement, _ name: String) -> AnyObject? {
  var v: CFTypeRef?
  return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
}

func isSecure(_ a: Attrs) -> Bool { a.subrole == "AXSecureTextField" || a.role == "AXSecureTextField" }

// MARK: - Roles

let SHORT_ROLE: [String: String] = [
  "AXButton": "button", "AXCheckBox": "checkbox", "AXRadioButton": "radio", "AXTextField": "textfield",
  "AXTextArea": "textarea", "AXPopUpButton": "popup", "AXComboBox": "combobox", "AXSlider": "slider",
  "AXLink": "link", "AXMenuItem": "menuitem", "AXMenuButton": "menubutton", "AXMenuBarItem": "menu",
  "AXMenuBar": "menubar", "AXMenu": "menu-list", "AXDisclosureTriangle": "disclosure", "AXIncrementor": "stepper",
  "AXColorWell": "colorwell", "AXRow": "row", "AXTable": "table", "AXOutline": "outline", "AXList": "list",
  "AXBrowser": "browser", "AXToolbar": "toolbar", "AXTabGroup": "tabs", "AXStaticText": "text", "AXImage": "image", "AXCanvas": "canvas",
  "AXWebArea": "web", "AXHeading": "heading", "AXSheet": "sheet", "AXDialog": "dialog", "AXWindow": "window",
  "AXDockItem": "dockitem", "AXPopover": "popover", "AXSegmentedControl": "segments", "AXDateField": "datefield",
  "AXTimeField": "timefield", "AXLevelIndicator": "level", "AXProgressIndicator": "progress", "AXGroup": "group",
  "AXRadioGroup": "radiogroup", "AXSplitGroup": "split", "AXScrollArea": "scroll", "AXCell": "cell",
  "AXApplication": "app", "AXDrawer": "drawer", "AXRuler": "ruler", "AXGrid": "grid", "AXHandle": "handle",
]

let INTERACTIVE: Set<String> = [
  "AXButton", "AXCheckBox", "AXRadioButton", "AXSecureTextField", "AXTextField", "AXTextArea", "AXPopUpButton", "AXComboBox",
  "AXSlider", "AXLink", "AXMenuItem", "AXMenuButton", "AXMenuBarItem", "AXDisclosureTriangle", "AXIncrementor",
  "AXColorWell", "AXRow", "AXDockItem", "AXDateField", "AXTimeField", "AXSegmentedControl", "AXCell",
]

/// Containers that only group things: not printed, their children move up a level.
let FLATTEN: Set<String> = ["AXMenu", "AXGroup", "AXScrollArea", "AXSplitGroup", "AXLayoutArea", "AXLayoutItem", "AXUnknown", "AXMatte", "AXCell", "AXRadioGroup", "AXGrid", ""]
/// Never useful to the AI.
let SKIP: Set<String> = ["AXScrollBar", "AXSplitter", "AXGrowArea", "AXValueIndicator", "AXColumn", "AXRuler", "AXHandle"]
/// Printed as a heading so the list has structure (when something inside is printed).
let HEADINGS: Set<String> = ["AXToolbar", "AXTabGroup", "AXTable", "AXOutline", "AXList", "AXBrowser", "AXWebArea", "AXSheet", "AXDialog", "AXPopover", "AXMenuBar", "AXDrawer", "AXWindow"]

func shortRole(_ a: Attrs) -> String {
  if isSecure(a) { return "password" }
  if a.subrole == "AXSearchField" { return "searchfield" }
  if a.subrole == "AXSwitch" { return "switch" }
  if a.subrole == "AXTabButton" || (a.role == "AXRadioButton" && a.subrole == "AXTab") { return "tab" }
  if let s = SHORT_ROLE[a.role] { return s }
  return a.role.hasPrefix("AX") ? String(a.role.dropFirst(2)).lowercased() : a.role.lowercased()
}

func clip(_ s: String, _ n: Int) -> String {
  let one = s.replacingOccurrences(of: "\r", with: " ")
  if one.count <= n { return one }
  return String(one.prefix(n - 1)) + "…"
}

func quote(_ s: String, _ n: Int = 80) -> String {
  let c = clip(s, n).replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"").replacingOccurrences(of: "\n", with: "\\n")
  return "\"\(c)\""
}

func labelOf(_ a: Attrs) -> String? {
  if a.role == "AXStaticText" || a.role == "AXHeading" { return a.value ?? a.title ?? a.desc }
  return a.title ?? a.desc ?? (INTERACTIVE.contains(a.role) ? a.placeholder ?? a.help : nil)
}

// MARK: - Tree

struct Node {
  let id: String
  let depth: Int
  /// The line without its indent (what diffs compare).
  let line: String
  let role: String
  var windowButton = false
  var emptyWebArea = false
}

struct TreeOptions {
  var maxNodes = 300
  var maxDepth = 40
  var deadline = Date().addingTimeInterval(1.2)
  var menus = false
  var shortCalls = false
  /// Also collect the words of the texts the list cuts (whole.swift).
  var whole = false
}

final class Walker {
  var nodes: [Node] = []
  var opts: TreeOptions
  let pid: pid_t
  var truncated = 0
  var focusedId: String?
  var elements = 0
  var whole: [WholeText] = []
  private var wholeLeft = wholeAll

  init(pid: pid_t, opts: TreeOptions) {
    self.pid = pid
    self.opts = opts
  }

  func add(_ el: AnyObject, _ a: Attrs, depth: Int, label: String?, extra: String? = nil) -> String {
    let id = (el as? FakeEl)?.id ?? idFor(el as! AXUIElement, pid: pid)
    var parts = ["\(id) \(shortRole(a))"]
    if let label, !label.isEmpty { parts.append(quote(label)) }
    let secure = isSecure(a)
    if !secure {
      if a.role == "AXCheckBox" || a.role == "AXRadioButton" || a.subrole == "AXSwitch" || a.subrole == "AXToggle" {
        if let n = a.numValue { parts.append(n >= 1 ? "on" : "off") }
      } else if a.role == "AXSlider" || a.role == "AXIncrementor" || a.role == "AXLevelIndicator" || a.role == "AXProgressIndicator" {
        if let n = a.numValue { parts.append("= \(n == n.rounded() ? String(Int(n)) : String(format: "%.2f", n))") }
      } else if a.role != "AXStaticText" && a.role != "AXHeading", let v = a.value, v != label {
        parts.append("= \(quote(v, 120))")
      } else if (a.role == "AXTextField" || a.role == "AXTextArea" || a.role == "AXComboBox") && a.value == nil {
        parts.append("= \"\"")
      }
    } else {
      parts.append("(password field)")
    }
    if let address = a.address { parts.append("url " + quote(address, 512)) }
    if ["AXTextField", "AXSecureTextField", "AXTextArea", "AXComboBox"].contains(a.role) {
      if let hint = a.placeholder { parts.append("placeholder " + quote(hint)) }
      if let name = a.fieldName { parts.append("name " + quote(name)) }
      if let required = a.required { parts.append(required ? "required" : "optional") }
    }
    if let extra { parts.append(extra) }
    if a.focused { parts.append("focused"); focusedId = id }
    if a.selected { parts.append("selected") }
    if !a.enabled && INTERACTIVE.contains(a.role) { parts.append("disabled") }
    nodes.append(Node(id: id, depth: depth, line: parts.joined(separator: " "), role: a.role,
      windowButton: ["AXCloseButton", "AXZoomButton", "AXMinimizeButton", "AXFullScreenButton"].contains(a.subrole),
      emptyWebArea: a.role == "AXWebArea" && a.children.isEmpty))
    if opts.whole, let text = wholeText(el, a, id: id, label: label, left: wholeLeft) {
      whole.append(text)
      wholeLeft -= text.text.utf16.count
    }
    return id
  }

  /// Texts inside a row (file name, date...) make the row's label.
  func rowTexts(_ el: AnyObject, depth: Int, into texts: inout [String]) {
    guard depth < 4, texts.count < 3, let a = read(el), !isSecure(a) else { return }
    elements += 1
    if (a.role == "AXStaticText" || a.role == "AXTextField"), let t = a.value ?? a.title, !t.trimmingCharacters(in: .whitespaces).isEmpty {
      if !texts.contains(t) { texts.append(t) }
      return
    }
    if a.role == "AXImage", let t = a.desc, texts.isEmpty { texts.append(t) }
    for c in a.children { rowTexts(c, depth: depth + 1, into: &texts) }
  }

  func read(_ el: AnyObject) -> Attrs? {
    if let f = el as? FakeEl { return f.attrs }
    guard CFGetTypeID(el) == AXUIElementGetTypeID() else { return nil }
    let element = el as! AXUIElement
    if opts.shortCalls {
      guard opts.deadline > Date() else { return nil }
      AXUIElementSetMessagingTimeout(element, Float(min(0.03, max(0.001, opts.deadline.timeIntervalSinceNow))))
    }
    return readAttrs(element)
  }

  private var webDepth = 0

  func walk(_ el: AnyObject, depth: Int, printed: Int, clipRect: CGRect?, parentLabel: String?, inRow: Bool = false) {
    if nodes.count >= opts.maxNodes { truncated += 1; return }
    if depth > opts.maxDepth || Date() > opts.deadline { truncated += 1; return }
    guard let a = read(el) else { return }
    elements += 1
    if SKIP.contains(a.role) { return }
    if a.role == "AXMenuBar" && !opts.menus { return }
    // Offscreen: outside the visible part of its scroll area or window.
    var clipNext = clipRect
    if let f = a.frame {
      if f.width <= 0 || f.height <= 0 {
        if a.children.isEmpty && a.role != "AXMenuItem" { return }
      } else if let c = clipRect, !c.intersects(f) {
        return
      }
      if a.role == "AXScrollArea" || a.role == "AXWindow" || a.role == "AXSheet" {
        clipNext = clipRect.map { $0.intersection(f) } ?? f
        if clipNext?.isNull == true { return }
      }
    }
    // Long lists: only the rows on screen (AXVisibleChildren). Elsewhere it can be empty
    // for things that are merely closed (menus), so it is not used there.
    let kids = ["AXTable", "AXOutline", "AXList", "AXBrowser", "AXGrid"].contains(a.role) ? (a.visibleChildren ?? a.children) : a.children
    let label = labelOf(a)

    if a.role == "AXWebArea" { webDepth += 1 }
    defer { if a.role == "AXWebArea" { webDepth -= 1 } }
    if let frame = a.frame, frame.width > 0, frame.height > 0,
       a.role == "AXCanvas" || a.role == "AXImage" || (webDepth > 0 && a.role == "AXGroup" && kids.isEmpty) {
      let visible = clipNext?.intersection(frame) ?? frame
      if !visible.isNull && (a.role == "AXCanvas" || (visible.width >= 160 && visible.height >= 120)) {
        var canvas = a
        canvas.role = "AXCanvas"
        _ = add(el, canvas, depth: printed, label: nil, extra: "\(Int(visible.width))x\(Int(visible.height))")
        return
      }
    }
    if a.role == "AXRow" {
      var texts: [String] = []
      if label == nil { for c in a.children { rowTexts(c, depth: 0, into: &texts) } }
      let rowLabel = label ?? texts.prefix(3).joined(separator: " · ")
      _ = add(el, a, depth: printed, label: rowLabel)
      // Only the buttons / checkboxes inside a row (its texts are in its label).
      for c in a.children { walk(c, depth: depth + 1, printed: printed + 1, clipRect: clipNext, parentLabel: rowLabel, inRow: true) }
      return
    }
    if inRow && (a.role == "AXStaticText" || a.role == "AXTextField" || a.role == "AXImage") { return }

    if a.role == "AXStaticText" || a.role == "AXHeading" {
      guard let t = label, !t.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, t != parentLabel else {
        if a.role == "AXHeading" { for c in kids { walk(c, depth: depth + 1, printed: printed, clipRect: clipNext, parentLabel: parentLabel, inRow: inRow) } }
        return
      }
      _ = add(el, a, depth: printed, label: t)
      return
    }
    if a.role == "AXImage" {
      if let t = label, t != parentLabel { _ = add(el, a, depth: printed, label: t) }
      return
    }
    // Menu separators: an unlabeled item with nothing inside.
    if a.role == "AXMenuItem" && label == nil && a.children.isEmpty { return }
    if INTERACTIVE.contains(a.role) && a.role != "AXCell" {
      _ = add(el, a, depth: printed, label: label)
      // Buttons with a text inside: the text is the label; other controls may hold more controls.
      if a.role == "AXButton" || a.role == "AXMenuItem" || a.role == "AXLink" || a.role == "AXDockItem" || a.role == "AXCheckBox" || a.role == "AXRadioButton" {
        if label == nil || a.role == "AXLink" {
          for c in kids { walk(c, depth: depth + 1, printed: printed + 1, clipRect: clipNext, parentLabel: label, inRow: inRow) }
        }
        return
      }
      for c in kids { walk(c, depth: depth + 1, printed: printed + 1, clipRect: clipNext, parentLabel: label, inRow: inRow) }
      return
    }
    if HEADINGS.contains(a.role) || (FLATTEN.contains(a.role) && label != nil && a.role != "AXCell" && !inRow) {
      let before = nodes.count
      _ = add(el, a, depth: printed, label: label)
      for c in kids { walk(c, depth: depth + 1, printed: printed + 1, clipRect: clipNext, parentLabel: label, inRow: inRow) }
      // A heading with nothing printed inside is noise (keep sheets and dialogs: they matter).
      if nodes.count == before + 1 && !["AXSheet", "AXDialog", "AXWebArea", "AXWindow"].contains(a.role) && a.subrole != "AXDialog" {
        nodes.removeLast()
      }
      return
    }
    // Plain containers: their children move up.
    for c in kids { walk(c, depth: depth + 1, printed: printed, clipRect: clipNext, parentLabel: label ?? parentLabel, inRow: inRow) }
  }
}

// MARK: - Apps

func runningApps() -> [NSRunningApplication] {
  NSWorkspace.shared.runningApplications
}

// Shared by the command and watch queues. Never cache the meaning of
// "frontmost". Resolve that to a number first, then validate the process.
private let lookupLock = NSLock()
private var resolvedApps: [String: AppRef] = [:]

/// "Finder", "com.apple.finder", "notes", a pid as text, "frontmost".
func findApp(_ query: String?) throws -> AppRef {
  var q = (query ?? "").trimmingCharacters(in: .whitespaces)
  if q.isEmpty || q.lowercased() == "frontmost" {
    guard let pid = frontPid() else { throw HelperError("No app is in front. Use apps to choose one.") }
    q = String(pid)
  }
  let key = q.lowercased()
  if let cached = lookupLock.withLock({ resolvedApps[key] }), cached.alive { return cached }
  let ref = try scanApp(q)
  lookupLock.withLock {
    if resolvedApps.count >= 256 { resolvedApps.removeAll(keepingCapacity: true) }
    resolvedApps[key] = ref
  }
  return ref
}

private func scanApp(_ q: String) throws -> AppRef {
  let apps = runningApps()
  let key = q.lowercased()
  let number = pid_t(q)
  if let number, number <= 0 { throw HelperError("Use apps to choose a running app.") }
  let direct = apps.filter {
    if let number { return $0.processIdentifier == number }
    return $0.bundleIdentifier?.lowercased() == key || $0.localizedName?.lowercased() == key
  }
  // A regular workspace entry can belong to a background Chrome instance.
  // For a browser name, rank the visible window owners before binding its PID.
  if direct.count == 1, let hit = direct.first, hit.processIdentifier > 0,
     number != nil || (hit.activationPolicy == .regular && !chromiumBundle(hit.bundleIdentifier ?? "")) {
    let entry = appRecord(hit)
    let fact = processFact(entry.pid, owners: [], listed: entry)
    if let record = fact.verified(workspace: [entry], owners: []) { return try realApp(record) }
  }
  let owners = windowOwners()
  if let number {
    let input = InventoryInput(workspace: apps.map { appRecord($0) }, owners: owners,
      processes: [processFact(number, owners: owners)])
    let hit = try input.resolve(q)
    return try realApp(hit.record, source: hit.source)
  }
  let windows = inventory(apps, owners: owners, includeExecutables: false)
  if let hit = try? windows.find(q, allowPrefix: false) {
    return try realApp(hit.record, source: hit.source)
  }
  let hit = try inventory(apps, owners: owners, includeExecutables: true).find(q)
  return try realApp(hit.record, source: hit.source)
}

func appElement(_ pid: pid_t) -> AXUIElement {
  let el = AXUIElementCreateApplication(pid)
  AXUIElementSetMessagingTimeout(el, 1.0)
  return el
}

func windows(of pid: pid_t) -> [AXUIElement] {
  cfElements(attr(appElement(pid), kAXWindowsAttribute)) ?? []
}

func title(of el: AXUIElement) -> String { cfString(attr(el, kAXTitleAttribute)) ?? "" }

func requireAX() throws {
  if !AXIsProcessTrusted() {
    throw HelperError("NO_ACCESSIBILITY")
  }
}

func listApps() throws -> [String: Any] {
  let trusted = AXIsProcessTrusted()
  let front = frontPid()
  let all = inventory(runningApps(), owners: windowOwners(), includeExecutables: true)
  let apps = all.regularApps.compactMap { try? realApp($0) }
  // Window titles: one AX call per app, all apps at once, short timeout (a busy app must not stall the list).
  var wins = [[[String: Any]]](repeating: [], count: apps.count)
  if trusted {
    let lock = NSLock()
    DispatchQueue.concurrentPerform(iterations: apps.count) { i in
      let el = AXUIElementCreateApplication(apps[i].pid)
      AXUIElementSetMessagingTimeout(el, 0.25)
      let list = (cfElements(attr(el, kAXWindowsAttribute)) ?? []).prefix(8).map { w -> [String: Any] in
        var d: [String: Any] = ["title": title(of: w)]
        if cfBool(attr(w, kAXMinimizedAttribute)) == true { d["minimized"] = true }
        return d
      }
      lock.lock()
      wins[i] = Array(list)
      lock.unlock()
    }
  }
  var out: [[String: Any]] = []
  for (i, app) in apps.enumerated() {
    var item: [String: Any] = [
      "name": app.name, "bundleId": app.bundleId, "pid": Int(app.pid),
      "active": app.pid == front, "hidden": NSRunningApplication(processIdentifier: app.pid)?.isHidden ?? false,
    ]
    if trusted { item["windows"] = wins[i] }
    out.append(item)
  }
  return ["apps": out, "accessibility": trusted]
}

// MARK: - tree

struct Snapshot {
  let pid: pid_t
  let app: String
  let window: String
  let nodes: [Node]
  let header: String
  let truncated: Int
  let focusedId: String?
  let elements: Int
  var refused = false
  var whole: [WholeText] = []
}

func refusedSnapshot(_ ref: AppRef) -> Snapshot {
  Snapshot(pid: ref.pid, app: ref.name, window: "", nodes: [], header: refusalText(ref.name),
    truncated: 0, focusedId: nil, elements: 0, refused: true)
}

/// Last read per app (the "before" of the next batch's diff).
var lastTree: [pid_t: Snapshot] = [:]

func snapshot(_ ref: AppRef, windowQuery: String?, opts: TreeOptions, scope: String? = nil, remember: Bool = true) throws -> Snapshot {
  try requireAX()
  if accessibilityRefused(ref) { return refusedSnapshot(ref) }
  idLock.withLock { readCount += 1 }
  let appEl = appElement(ref.pid)
  if opts.shortCalls { AXUIElementSetMessagingTimeout(appEl, 0.015) }
  var root: AXUIElement?
  var wTitle = ""
  var rawWindows: CFTypeRef?
  let status = AXUIElementCopyAttributeValue(appEl, kAXWindowsAttribute as CFString, &rawWindows)
  rememberAX(ref, status)
  if status == .apiDisabled { return refusedSnapshot(ref) }
  let wins = cfElements(rawWindows) ?? []
  if scope == "menubar" {
    guard let v = attr(appEl, kAXMenuBarAttribute), CFGetTypeID(v) == AXUIElementGetTypeID() else { throw HelperError("\(ref.name) has no menu bar.") }
    let w = Walker(pid: ref.pid, opts: TreeOptions(maxNodes: opts.maxNodes, maxDepth: opts.maxDepth, deadline: opts.deadline, menus: true))
    w.walk(v as! AXUIElement, depth: 0, printed: 0, clipRect: nil, parentLabel: nil)
    let snap = Snapshot(pid: ref.pid, app: ref.name, window: "", nodes: w.nodes, header: "\(ref.name) · menu bar", truncated: w.truncated, focusedId: nil, elements: w.elements)
    return snap
  }
  if let q = windowQuery?.lowercased(), !q.isEmpty {
    root = wins.first { title(of: $0).lowercased() == q } ?? wins.first { title(of: $0).lowercased().contains(q) }
    if root == nil { throw HelperError("\(ref.name) has no window called \"\(windowQuery!)\". Its windows: \(wins.map { "\"\(title(of: $0))\"" }.joined(separator: ", "))") }
  } else {
    if let v = attr(appEl, kAXFocusedWindowAttribute), CFGetTypeID(v) == AXUIElementGetTypeID() { root = (v as! AXUIElement) }
    if root == nil, let v = attr(appEl, kAXMainWindowAttribute), CFGetTypeID(v) == AXUIElementGetTypeID() { root = (v as! AXUIElement) }
    if root == nil { root = wins.first }
  }
  let w = Walker(pid: ref.pid, opts: opts)
  var header = ref.name
  if let r = root {
    if opts.shortCalls { AXUIElementSetMessagingTimeout(r, 0.015) }
    wTitle = title(of: r)
    header += " · window \(quote(wTitle, 60))"
    if wins.count > 1 { header += " (\(wins.count) windows)" }
    w.walk(r, depth: 0, printed: 0, clipRect: nil, parentLabel: nil)
    // The window line itself is the header: drop it from the list (its children keep depth 1 -> 0).
    if let first = w.nodes.first, first.role == "AXWindow" {
      w.nodes.removeFirst()
      w.nodes = w.nodes.map { Node(id: $0.id, depth: max(0, $0.depth - 1), line: $0.line, role: $0.role, windowButton: $0.windowButton, emptyWebArea: $0.emptyWebArea) }
    }
  } else {
    // No windows (the Dock, a menu-bar app): read the app itself.
    header += " · no window"
    w.walk(appEl, depth: 0, printed: 0, clipRect: nil, parentLabel: nil)
    if let first = w.nodes.first, first.role == "AXApplication" {
      w.nodes.removeFirst()
      w.nodes = w.nodes.map { Node(id: $0.id, depth: max(0, $0.depth - 1), line: $0.line, role: $0.role, windowButton: $0.windowButton, emptyWebArea: $0.emptyWebArea) }
    }
  }
  if w.focusedId == nil, Date() < opts.deadline, let v = attr(appEl, kAXFocusedUIElementAttribute), CFGetTypeID(v) == AXUIElementGetTypeID() {
    let f = v as! AXUIElement
    if let id = idLock.withLock({ idOf[ElKey(f)] }), w.nodes.contains(where: { $0.id == id }) { w.focusedId = id }
  }
  trimIds()
  var snap = Snapshot(pid: ref.pid, app: ref.name, window: wTitle, nodes: w.nodes, header: header, truncated: w.truncated, focusedId: w.focusedId, elements: w.elements)
  // Remembered without them: what changed is told from the list.
  if remember { lastTree[ref.pid] = snap }
  snap.whole = w.whole
  return snap
}

func render(_ s: Snapshot) -> String {
  if s.refused { return s.header }
  var lines = [s.header + (s.focusedId.map { " · focused \($0)" } ?? "")]
  for n in s.nodes { lines.append(String(repeating: "  ", count: n.depth) + n.line) }
  if s.nodes.isEmpty { lines.append("(nothing readable here: try a screenshot)") }
  if s.truncated > 0 { lines.append("… more not shown (list cut at \(s.nodes.count) items: ask for one window, or max_nodes up to 1500)") }
  return lines.joined(separator: "\n")
}

func treeOptions(_ req: [String: Any]) -> TreeOptions {
  var o = TreeOptions()
  if let n = req["max_nodes"] as? Int { o.maxNodes = max(20, min(req["forms"] as? Bool == true ? 12000 : 1500, n)) }
  if let d = req["max_depth"] as? Int { o.maxDepth = max(2, min(60, d)) }
  if let m = req["menus"] as? Bool { o.menus = m }
  o.whole = req["whole"] as? Bool == true
  o.deadline = Date().addingTimeInterval(req["forms"] as? Bool == true ? 3 : 1.2)
  return o
}

func readTree(_ req: [String: Any], job: Job) throws -> [String: Any] {
  let ref = try findApp(req["app"] as? String)
  let read = try readWithTextMode(ref, req: req, job: job)
  let s = read.snapshot
  let stats = s.stats
  var result: [String: Any] = [
    "chromeStuck": chromeReadingStuck(ref), "axErrors": read.writes, "pid": Int(ref.pid),
    "webAreas": stats.webAreas, "pageContent": stats.pageContent, "pageContentBefore": read.before.pageContent,
    "askMs": msValue(read.askMs), "fillMs": msValue(read.fillMs),
    "textMode": textModeOn(ref), "textAvailable": stats.available && !pictureOnlyEditor(ref.bundleId), "refused": s.refused,
    "app": appInfo(ref), "window": s.window, "text": render(s), "count": s.nodes.count, "elements": s.elements,
    "truncated": s.truncated > 0, "focused": s.focusedId ?? NSNull(),
  ]
  if !s.whole.isEmpty { result["whole"] = s.whole.map(\.json) }
  if req["axDiagnostics"] as? Bool == true { result["axDiagnostics"] = diagnoseText(ref) }
  return result
}

func appInfo(_ ref: AppRef) -> [String: Any] { ["name": ref.name, "bundleId": ref.bundleId, "pid": Int(ref.pid)] }

// MARK: - Diff ("what changed")

func diff(before: Snapshot?, after: Snapshot) -> String {
  if after.refused { return after.header }
  var out: [String] = []
  guard let before else { return render(after) }
  if before.pid != after.pid || before.window != after.window {
    out.append("Now in \(after.header)")
  }
  let old = Dictionary(before.nodes.map { ($0.id, $0.line) }, uniquingKeysWith: { a, _ in a })
  let new = Dictionary(after.nodes.map { ($0.id, $0.line) }, uniquingKeysWith: { a, _ in a })
  let added = after.nodes.filter { old[$0.id] == nil }
  // A shorter snapshot says nothing about controls past the cut. Invalidate
  // the pilot's cached view without claiming those controls disappeared.
  let missing = before.nodes.filter { new[$0.id] == nil }
  let removed = after.truncated == 0 ? missing : []
  if after.truncated > 0 && !missing.isEmpty { out.append("Partial view. Read the tree again.") }
  let changed = after.nodes.filter { n in old[n.id].map { $0 != n.line } ?? false }
  if !added.isEmpty {
    let base = added.map(\.depth).min() ?? 0
    out.append("New (\(added.count)):")
    for n in added.prefix(25) { out.append("  " + String(repeating: "  ", count: max(0, n.depth - base)) + n.line) }
    if added.count > 25 { out.append("  … \(added.count - 25) more (read the tree to see all)") }
  }
  if !changed.isEmpty {
    out.append("Changed:")
    for n in changed.prefix(10) {
      out.append("  \(n.line)   (was: \(old[n.id].map { String($0.dropFirst(n.id.count + 1)) } ?? ""))")
    }
    if changed.count > 10 { out.append("  … \(changed.count - 10) more") }
  }
  if !removed.isEmpty {
    let names = removed.prefix(6).map { $0.line }
    out.append("Gone (\(removed.count)): " + names.joined(separator: "; ") + (removed.count > 6 ? "; …" : ""))
  }
  if before.focusedId != after.focusedId, let f = after.focusedId, let line = new[f] {
    out.append("Focus: \(line)")
  }
  if out.isEmpty { return "Nothing changed on screen." }
  return out.joined(separator: "\n")
}

// MARK: - resolve (what an action would touch: Helm's safety check reads this first)

func dialogContext(_ el: AXUIElement) -> (kind: String, text: String)? {
  var cur: AXUIElement? = el
  var hops = 0
  while let c = cur, hops < 25 {
    let role = cfString(attr(c, kAXRoleAttribute)) ?? ""
    let sub = cfString(attr(c, kAXSubroleAttribute)) ?? ""
    if role == "AXSheet" || role == "AXDialog" || sub == "AXDialog" || sub == "AXSystemDialog" || role == "AXPopover" {
      var texts: [String] = []
      collectTexts(c, depth: 0, into: &texts)
      return (role == "AXSheet" ? "sheet" : "dialog", clip(texts.joined(separator: " "), 300))
    }
    if role == "AXWindow" || role == "AXApplication" { return nil }
    if let p = attr(c, kAXParentAttribute), CFGetTypeID(p) == AXUIElementGetTypeID() { cur = (p as! AXUIElement) } else { cur = nil }
    hops += 1
  }
  return nil
}

/// A link, or something inside one (the text of a link is what a click at a point hits). A click there should take
/// the app somewhere, so Helm can tell a dropped click from one that worked.
func insideLink(_ el: AXUIElement, role: String) -> Bool {
  if role == "AXLink" { return true }
  var cur = el
  for _ in 0..<6 {
    guard let p = attr(cur, kAXParentAttribute), CFGetTypeID(p) == AXUIElementGetTypeID() else { return false }
    cur = p as! AXUIElement
    let r = cfString(attr(cur, kAXRoleAttribute)) ?? ""
    if r == "AXLink" { return true }
    if r == "AXWebArea" || r == "AXWindow" || r == "AXApplication" { return false }
  }
  return false
}

func collectTexts(_ el: AXUIElement, depth: Int, into texts: inout [String]) {
  guard depth < 6, texts.count < 12, let a = readAttrs(el) else { return }
  if a.role == "AXStaticText", let t = a.value ?? a.title { texts.append(t) }
  if a.role == "AXButton", let t = a.title { texts.append("[\(t)]") }
  for c in a.children where CFGetTypeID(c) == AXUIElementGetTypeID() { collectTexts(c as! AXUIElement, depth: depth + 1, into: &texts) }
}

func describe(_ el: AXUIElement, pid: pid_t, id: String?) -> [String: Any] {
  var d: [String: Any] = [:]
  if let id { d["id"] = id }
  let app = metadata(pid)
  d["app"] = ["name": app?.name ?? "", "bundleId": app?.bundle ?? "", "pid": Int(pid)]
  guard let a = readAttrs(el) else {
    d["gone"] = true
    return d
  }
  d["role"] = a.role
  d["subrole"] = a.subrole
  d["label"] = labelOf(a) ?? NSNull()
  d["secure"] = isSecure(a)
  if a.role == "AXSlider", !isSecure(a), let value = a.numValue,
    let low = attr(el, kAXMinValueAttribute) as? NSNumber, let high = attr(el, kAXMaxValueAttribute) as? NSNumber,
    high.doubleValue > low.doubleValue {
    d["percent"] = (value - low.doubleValue) * 100 / (high.doubleValue - low.doubleValue)
  }
  if !isSecure(a), let v = a.value { d["value"] = clip(v, 200) }
  if let p = a.placeholder { d["placeholder"] = p }
  if let url = a.address { d["url"] = url }
  if let name = a.fieldName { d["name"] = name }
  if let required = a.required { d["required"] = required }
  d["enabled"] = a.enabled
  if var f = a.frame {
    if ["AXCanvas", "AXImage", "AXGroup"].contains(a.role), let window = axWindow(of: el), let visible = frameOf(window) {
      f = f.intersection(visible)
    }
    if !f.isEmpty { d["frame"] = [f.origin.x, f.origin.y, f.size.width, f.size.height] }
  }
  if insideLink(el, role: a.role) { d["link"] = true }
  if let ctx = dialogContext(el) { d["dialog"] = ["kind": ctx.kind, "text": ctx.text] }
  // The window it is in.
  if let w = attr(el, kAXWindowAttribute), CFGetTypeID(w) == AXUIElementGetTypeID() { d["window"] = title(of: w as! AXUIElement) }
  return d
}

// A missing system answer is common in Chromium. A conflicting answer
// must never be overridden by an inactive app's own last-focused element.
func lookupFocus<T>(system: () -> T?, application: () -> T?) -> T? {
  system() ?? application()
}

func focusedElement(_ expected: pid_t? = nil) -> (AXUIElement, pid_t)? {
  func read(_ source: AXUIElement) -> (AXUIElement, pid_t)? {
    guard let v = attr(source, kAXFocusedUIElementAttribute), CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
    let el = v as! AXUIElement
    var pid: pid_t = 0
    guard AXUIElementGetPid(el, &pid) == .success, pid > 0 else { return nil }
    return (el, pid)
  }
  return lookupFocus(system: {
    // A timeout set on the system object applies to the whole process.
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, 1.0)
    return read(system)
  }, application: {
    guard let pid = expected ?? frontPid() else { return nil }
    let app = appElement(pid)
    AXUIElementSetMessagingTimeout(app, 0.04)
    return read(app)
  })
}

func waitForFocus<T>(sleep: (Double) throws -> Void, read: () -> T?) throws -> T {
  let end = uptimeMs() + 300
  for i in 0...24 {
    if let current = read() { return current }
    if i == 24 || uptimeMs() >= end { break }
    try sleep(12)
  }
  throw HelperError("NO_FIELD_FOCUS")
}

func keyboardField(_ pid: pid_t, _ field: AXUIElement, job: Job) throws -> AXUIElement {
  try waitForFocus(sleep: job.sleep) {
    guard let (el, owner) = focusedElement(pid), owner == pid,
          CFEqual(field, el) else { return nil }
    return el
  }
}

func resolveTargets(_ req: [String: Any]) throws -> [String: Any] {
  try requireAX()
  let targets = req["targets"] as? [[String: Any]] ?? []
  var out: [Any] = []
  for t in targets.prefix(50) {
    if let id = t["id"] as? String {
      if let k = try? element(id) { out.append(describe(k.el, pid: k.pid, id: id)) } else { out.append(["id": id, "unknown": true]) }
    } else if let x = t["x"] as? Double, let y = t["y"] as? Double {
      let sys = AXUIElementCreateSystemWide()
      var hit: AXUIElement?
      if AXUIElementCopyElementAtPosition(sys, Float(x), Float(y), &hit) == .success, let h = hit {
        var pid: pid_t = 0
        guard AXUIElementGetPid(h, &pid) == .success, pid > 0 else { out.append(["unknown": true]); continue }
        out.append(describe(h, pid: pid, id: idFor(h, pid: pid)))
      } else {
        out.append(["x": x, "y": y, "unknown": true])
      }
    } else if t["focused"] as? Bool == true {
      if let (el, pid) = focusedElement() { out.append(describe(el, pid: pid, id: idFor(el, pid: pid))) } else { out.append(["focused": true, "unknown": true]) }
    } else {
      out.append(["unknown": true])
    }
  }
  let front = (try? findApp(nil)).map(appInfo) ?? [:]
  return ["targets": out, "frontmost": front]
}

// MARK: - Fixtures (unit tests: the same walker and diff on a JSON tree, no app touched)

final class FakeEl {
  let id: String
  let visibleFrom: Int
  var attrs = Attrs()
  init(_ j: [String: Any]) {
    id = j["id"] as? String ?? "f?"
    visibleFrom = j["visibleFrom"] as? Int ?? 0
    attrs.role = j["role"] as? String ?? ""
    attrs.subrole = j["subrole"] as? String ?? ""
    attrs.title = j["title"] as? String
    attrs.desc = j["desc"] as? String
    if !isSecure(attrs) { attrs.value = j["value"] as? String }
    attrs.address = pageAddress(j["url"] as? String)
    attrs.fieldName = j["name"] as? String
    attrs.required = j["required"] as? Bool
    attrs.numValue = (j["num"] as? NSNumber)?.doubleValue
    attrs.enabled = j["enabled"] as? Bool ?? true
    attrs.focused = j["focused"] as? Bool ?? false
    attrs.selected = j["selected"] as? Bool ?? false
    attrs.placeholder = j["placeholder"] as? String
    if let f = j["frame"] as? [Double], f.count == 4 { attrs.frame = CGRect(x: f[0], y: f[1], width: f[2], height: f[3]) }
    attrs.children = (j["children"] as? [[String: Any]] ?? []).map { FakeEl($0) }
    if let v = j["visible"] as? [[String: Any]] { attrs.visibleChildren = v.map { FakeEl($0) } }
  }
}

func fixtureSnapshot(_ j: [String: Any], app: String = "Fixture") -> Snapshot {
  let root = FakeEl(j["root"] as? [String: Any] ?? [:])
  var o = TreeOptions()
  if let n = j["max_nodes"] as? Int { o.maxNodes = n }
  o.menus = j["menus"] as? Bool ?? true
  o.whole = j["whole"] as? Bool == true
  o.deadline = Date().addingTimeInterval(5)
  let w = Walker(pid: 0, opts: o)
  w.walk(root, depth: 0, printed: 0, clipRect: nil, parentLabel: nil)
  if let first = w.nodes.first, first.role == "AXWindow" {
    w.nodes.removeFirst()
    w.nodes = w.nodes.map { Node(id: $0.id, depth: max(0, $0.depth - 1), line: $0.line, role: $0.role, windowButton: $0.windowButton, emptyWebArea: $0.emptyWebArea) }
  }
  let header = "\(app) · window \(quote(root.attrs.title ?? "", 60))"
  var snap = Snapshot(pid: 0, app: app, window: root.attrs.title ?? "", nodes: w.nodes, header: header, truncated: w.truncated, focusedId: w.focusedId, elements: w.elements)
  snap.whole = w.whole
  return snap
}

/// `--compact-fixture` (stdin {root}) prints {text}; `--diff-fixture` (stdin {before, after}) prints {text}.
func runFixture(_ mode: String) -> Never {
  let data = FileHandle.standardInput.readDataToEndOfFile()
  guard let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
    print("{\"error\":\"bad fixture\"}")
    exit(1)
  }
  var text = ""
  var whole: [WholeText] = []
  if mode == "--diff-fixture" {
    let before = fixtureSnapshot(["root": j["before"] ?? [:]])
    let after = fixtureSnapshot(["root": j["after"] ?? [:], "max_nodes": j["max_nodes"] ?? 300])
    text = diff(before: before, after: after)
    if j["watch"] as? Bool == true { text = compactChanges(text) }
  } else {
    let snap = fixtureSnapshot(j)
    text = render(snap)
    whole = snap.whole
  }
  writeLine(whole.isEmpty ? ["text": text] : ["text": text, "whole": whole.map(\.json)])
  exit(0)
}
