// Everything in a window, also what is scrolled out of view, as names only (`outline`), and one of those things
// brought into view without a wheel event (`reveal`). Neither presses, selects or types anything. `go` opens another part
// of the window (a sidebar row, a tab, a link of a page's own navigation) and nothing else.
import AppKit
import ApplicationServices

private let OUTLINE_ATTRS = [
  kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXChildrenAttribute,
  kAXPositionAttribute, kAXSizeAttribute, "AXPlaceholderValue", "AXHelp",
] as CFArray
/// The app answers on its main thread. After a burst this long it gets a moment for its own work.
private let burstMs = 12.0, restMs = 3.0

private struct Found {
  let el: AXUIElement
  /// A line of a text area: where it starts and ends in its text.
  var range: CFRange?
}

/// The last outline of each app. `reveal` and `go` take a number from exactly that one.
private var outlines: [pid_t: (stamp: Int, items: [Found], places: [Place], search: AXUIElement?)] = [:]
private var outlineStamp = 0

/// A way to another part of the window: a sidebar row, a tab, a link of a page's own navigation.
struct Place {
  let el: AXUIElement
  let label: String
  let kind: String
  var selected: Bool
  let web: Bool
}
/// Never a place to look into, wherever it stands: these do something.
private let DOES = try! NSRegularExpression(pattern: "^(?:log|sign) ?(?:out|off|in|up)\\b|^(?:delete|remove|erase|reset|buy|upgrade|pay|subscribe|new|create|add|invite|download|install|update now|restart|shut down|quit|leave|cancel|send|share|start|stop)\\b", options: .caseInsensitive)

private final class Outliner {
  var places: [Place] = []
  var search: AXUIElement?
  var typed = false
  /// A password field is in this window, in view or not.
  var secret = false
  private var window = CGRect.zero
  private var title = ""
  private var page: AXUIElement?
  /// Read only when there are links to compare with it.
  private lazy var address = page.flatMap { attr($0, kAXURLAttribute) as? URL }
  var items: [Found] = []
  var rows: [[Any]] = []
  var elements = 0
  var cut = false
  var emptyPage = false
  private let job: Job, end: Double, limit: Int
  private var burst = uptimeMs()
  private var heading = -1
  private var later: [(AXUIElement, CGRect?, Int)] = []

  init(job: Job, end: Double, limit: Int) {
    self.job = job
    self.end = end
    self.limit = limit
  }

  private func read(_ el: AXUIElement) throws -> Attrs? {
    if elements % 64 == 0 { try job.check() }
    elements += 1
    if elements > 60_000 || rows.count >= limit || uptimeMs() > end { cut = true; return nil }
    if uptimeMs() - burst > burstMs {
      try job.sleep(ms: restMs)
      burst = uptimeMs()
    }
    var raw: CFArray?
    guard AXUIElementCopyMultipleAttributeValues(el, OUTLINE_ATTRS, AXCopyMultipleAttributeOptions(rawValue: 0), &raw) == .success,
      let v = raw as? [AnyObject], v.count == 9 else { return nil }
    var a = Attrs()
    a.role = cfString(v[0]) ?? ""
    a.subrole = cfString(v[1]) ?? ""
    a.title = cfString(v[2])
    a.desc = cfString(v[3])
    a.children = cfElements(v[4]) ?? []
    if let p = cfPoint(v[5]), let s = cfSize(v[6]) { a.frame = CGRect(origin: p, size: s) }
    a.placeholder = cfString(v[7])
    a.help = cfString(v[8])
    return a
  }

  private func add(_ el: AXUIElement, _ a: Attrs, _ label: String, shown: Bool, kind: String? = nil, range: CFRange? = nil) {
    let text = clip(label.split(whereSeparator: \.isWhitespace).joined(separator: " "), 160)
    guard !text.isEmpty else { return }
    let kind = kind ?? shortRole(a)
    rows.append([kind, text, heading, shown ? 1 : 0])
    items.append(Found(el: el, range: range))
    if kind == "heading" { heading = rows.count - 1 }
  }

  /// What was found inside a row or an unnamed control becomes one line, named after all of it.
  private func join(from start: Int, _ el: AXUIElement, _ a: Attrs, shown: Bool, by mark: String) {
    let inner = rows[start...].map { $0[1] as? String ?? "" }
    // A whole page built as one row keeps its own lines.
    guard !inner.isEmpty, inner.count <= 6 else { return }
    rows.removeSubrange(start...)
    items.removeSubrange(start...)
    if heading >= start { heading = -1 }
    var seen = Set<String>()
    add(el, a, inner.filter { seen.insert($0).inserted }.joined(separator: mark), shown: shown)
  }

  private func place(_ el: AXUIElement, _ role: String, _ nav: String?, web: Bool, row: Int) {
    guard let nav, rows.indices.contains(row), rows.count == row + 1, places.count < 60, let label = rows[row][1] as? String else { return }
    let fits = nav == "sidebar" ? role == "AXRow" : nav == "tab" ? ["AXRadioButton", "AXTab"].contains(role) : ["AXLink", "AXButton", "AXRadioButton"].contains(role)
    guard fits, label.count <= 80, !places.contains(where: { $0.label == label }),
      DOES.firstMatch(in: label, range: NSRange(location: 0, length: label.utf16.count)) == nil else { return }
    var selected = cfBool(attr(el, kAXSelectedAttribute)) ?? false
    if role == "AXRadioButton" { selected = selected || cfBool(attr(el, kAXValueAttribute)) == true }
    if nav == "toolbar" { selected = label == title }
    if nav == "link" {
      if let now = cfString(attr(el, "AXARIACurrent")), !now.isEmpty, now != "false" { selected = true }
      if role == "AXLink", let url = attr(el, kAXURLAttribute) as? URL, let page = address {
        // Another site is another place altogether.
        guard url.host == page.host, url.scheme == page.scheme else { return }
        if url.path == page.path, url.fragment == page.fragment { selected = true }
      }
    }
    places.append(Place(el: el, label: label, kind: nav == "toolbar" ? "tab" : nav, selected: selected, web: web))
  }

  /// Which part of the window leads somewhere else, judged by what it is and where it stands.
  private func leads(_ a: Attrs, web: Bool) -> String? {
    if a.subrole == "AXLandmarkNavigation" { return web ? "link" : nil }
    let roles = { a.children.prefix(40).map { CFGetTypeID($0) == AXUIElementGetTypeID() ? cfString(attr($0 as! AXUIElement, kAXRoleAttribute)) ?? "" : "" } }
    if a.role == "AXTabGroup" {
      // A browser's strip of open pages has only tabs. Tabs of a window come with what they show.
      return web || roles().contains { !["AXRadioButton", "AXButton", "AXMenuButton", "AXImage", ""].contains($0) } ? "tab" : nil
    }
    if web { return nil }
    // The toolbar of a settings window has its sections and nothing else.
    if a.role == "AXToolbar" { return roles().allSatisfy { ["AXButton", "AXRadioButton", "AXStaticText"].contains($0) } ? "toolbar" : nil }
    if ["AXOutline", "AXTable"].contains(a.role), let f = a.frame, window.width > 400 {
      return f.minX - window.minX < 40 && f.width < window.width * 0.45 && f.height > window.height * 0.4 ? "sidebar" : nil
    }
    return nil
  }

  func read(_ window: AXUIElement) throws {
    self.window = frameOf(window) ?? .zero
    title = cfString(attr(window, kAXTitleAttribute)) ?? ""
    try walk(window, clip: nil, parent: nil)
    // Buttons of a toolbar are places only where the window is named after one of them, as settings windows are.
    if places.contains(where: { $0.kind == "tab" && !$0.web }), !places.contains(where: { $0.kind == "tab" && $0.selected }) { places.removeAll { $0.kind == "tab" && !$0.web } }
    // Next to a page they belong to a browser or a mail, not to settings.
    if page != nil { places.removeAll { !$0.web } }
    heading = -1
    for (el, area, depth) in later where !cut { try walk(el, clip: area, parent: nil, depth: depth) }
  }

  private func walk(_ el: AXUIElement, clip: CGRect?, parent: String?, depth: Int = 0, web: Bool = false, nav: String? = nil) throws {
    guard depth < 80, !cut, let a = try read(el) else { return }
    if isSecure(a) { secret = true; return }
    if SKIP.contains(a.role) || a.role == "AXMenuBar" { return }
    var area = clip
    var shown = true
    if let f = a.frame {
      if f.width <= 0 || f.height <= 0 {
        // Chromium gives what is scrolled away no size at all. In a native app it means hidden.
        if a.children.isEmpty && !web { return }
        shown = false
      } else {
        shown = clip?.intersects(f) ?? true
        if ["AXScrollArea", "AXWindow", "AXSheet"].contains(a.role) { area = clip?.intersection(f) ?? f }
      }
    }
    let kids = a.children.compactMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? ($0 as! AXUIElement) : nil }
    if a.role == "AXWebArea" {
      if kids.isEmpty { emptyPage = true }
      if page == nil { page = el }
    }
    if a.subrole == kAXSearchFieldSubrole, !web, search == nil, (attr(el, kAXNumberOfCharactersAttribute) as? NSNumber)?.intValue == 0 { search = el }
    if web, !typed, a.role == "AXTextArea" || a.role == "AXTextField" && cfBool(attr(el, kAXFocusedAttribute)) == true {
      typed = ((attr(el, kAXNumberOfCharactersAttribute) as? NSNumber)?.intValue ?? 0) > 0
    }
    let nav = leads(a, web: web) ?? nav
    func inside(_ label: String?) throws {
      // The rest of a very long list comes after everything else in the window.
      if ["AXTable", "AXOutline"].contains(a.role), kids.count > 250 {
        later += kids[250...].map { ($0, area, depth + 1) }
        for k in kids[..<250] { try walk(k, clip: area, parent: label ?? parent, depth: depth + 1, nav: nav) }
        return
      }
      for k in kids { try walk(k, clip: area, parent: label ?? parent, depth: depth + 1, web: web || a.role == "AXWebArea", nav: nav) }
    }
    switch a.role {
    case "AXStaticText", "AXHeading":
      let label = cfString(attr(el, kAXValueAttribute)) ?? a.title ?? a.desc
      if let label { if label != parent { add(el, a, label, shown: shown) } } else if a.role == "AXHeading" {
        let start = rows.count
        try inside(nil)
        join(from: start, el, a, shown: shown, by: " ")
      }
    case "AXImage":
      if let label = a.title ?? a.desc, label != parent { add(el, a, label, shown: shown) }
    case "AXTextArea":
      // An editor: each line of its text can be found. The text itself is never kept past this answer.
      add(el, a, labelOf(a) ?? "", shown: shown)
      guard let text = cfString(attr(el, kAXValueAttribute)), text.utf16.count > 120 || text.contains("\n") else { return }
      var visible = CFRange(location: 0, length: 0)
      if let v = attr(el, kAXVisibleCharacterRangeAttribute), CFGetTypeID(v) == AXValueGetTypeID() { AXValueGetValue(v as! AXValue, .cfRange, &visible) }
      var at = 0
      for line in text.components(separatedBy: "\n") {
        let n = line.utf16.count
        if rows.count >= limit { cut = true; return }
        add(el, a, line, shown: shown && at < visible.location + visible.length && at + n >= visible.location, kind: "line", range: CFRange(location: at, length: n))
        at += n + 1
      }
    default:
      let label = labelOf(a)
      if INTERACTIVE.contains(a.role) && a.role != "AXCell" {
        let start = rows.count
        // A settings window is named after the button of the section that is open.
        if let label { if label != parent || nav == "toolbar" { add(el, a, label, shown: shown) } }
        // A named button has nothing more inside that a person would look for.
        if label == nil || ["AXRow", "AXTextField", "AXComboBox"].contains(a.role) { try inside(label) }
        if a.role == "AXRow" { join(from: start, el, a, shown: shown, by: " · ") }
        else if label == nil, a.role != "AXTextField", a.role != "AXComboBox" { join(from: start, el, a, shown: shown, by: " ") }
        place(el, a.role, nav, web: web, row: start)
        return
      }
      // A named group or list is a part of the window people ask for. The window and the page are not.
      if let label, label != parent, !["AXWindow", "AXWebArea", "AXApplication"].contains(a.role), !kids.isEmpty {
        add(el, a, label, shown: shown, kind: "group")
      }
      try inside(label)
    }
  }
}

private func frontWindow(_ ref: AppRef) -> AXUIElement? {
  let app = appElement(ref.pid)
  return [kAXFocusedWindowAttribute, kAXMainWindowAttribute].lazy.compactMap { attr(app, $0) }
    .first { CFGetTypeID($0) == AXUIElementGetTypeID() }.map { $0 as! AXUIElement } ?? windows(of: ref.pid).first
}

/// The commands of the menu bar as "Insert > Comment". No menu is opened. Lists that are his (open windows, pages he
/// visited, documents) are left out.
private func menuRows(_ pid: pid_t, end: Double, job: Job) throws -> [[Any]] {
  guard let bar = attr(appElement(pid), kAXMenuBarAttribute), CFGetTypeID(bar) == AXUIElementGetTypeID() else { return [] }
  var out: [[Any]] = []
  func items(_ el: AXUIElement) -> [AXUIElement] {
    let kids = cfElements(attr(el, kAXChildrenAttribute)) ?? []
    return kids.count == 1 && cfString(attr(kids[0], kAXRoleAttribute)) == "AXMenu" ? cfElements(attr(kids[0], kAXChildrenAttribute)) ?? [] : kids
  }
  func walk(_ el: AXUIElement, _ path: String, _ depth: Int) throws {
    let list = items(el)
    guard list.count <= 60 else { return }
    for item in list where uptimeMs() < end && out.count < 400 {
      if out.count % 16 == 0 { try job.sleep(ms: 1) }
      guard let name = cfString(attr(item, kAXTitleAttribute)), !name.isEmpty else { continue }
      let full = path + " > " + clip(name, 80)
      let sub = depth < 2 && !["Open Recent", "Services"].contains(name) ? items(item) : []
      if sub.isEmpty { out.append(["menu", full, -1, 0]) } else { try walk(item, full, depth + 1) }
    }
  }
  for menu in items(bar as! AXUIElement).dropFirst() {
    guard let name = cfString(attr(menu, kAXTitleAttribute)), !["Window", "History", "Bookmarks", ""].contains(name) else { continue }
    try walk(menu, name, 0)
  }
  return out
}

func outline(_ req: [String: Any], job: Job) throws -> [String: Any] {
  try requireAX()
  let ref = try findApp(req["app"] as? String)
  if accessibilityRefused(ref) { return ["refused": true, "rows": [], "app": appInfo(ref)] }
  // A web-built app lists its page only once it was asked to. The normal read does that, and only when needed.
  if !textModeOn(ref) { _ = try readWithTextMode(ref, req: ["app": String(ref.pid), "max_nodes": 60], job: job, remember: false) }
  let start = uptimeMs()
  guard let window = frontWindow(ref) else { throw HelperError("\(ref.name) has no window.") }
  let end = start + max(200, min(5000, num(req["ms"]) ?? 2500)), limit = max(1, min(20_000, Int(num(req["limit"]) ?? 20_000)))
  var o = Outliner(job: job, end: end, limit: limit)
  try o.read(window)
  // A page that was asked for its text a moment ago is still empty: most fill within a second.
  while o.emptyPage || o.rows.isEmpty, uptimeMs() < end - 100 {
    try job.sleep(ms: 60)
    o = Outliner(job: job, end: end, limit: limit)
    try o.read(window)
  }
  outlineStamp += 1
  outlines[ref.pid] = (outlineStamp, o.items, o.places, o.search)
  let menus = req["menus"] as? Bool == true ? try menuRows(ref.pid, end: uptimeMs() + 400, job: job) : []
  var out: [String: Any] = ["app": appInfo(ref), "window": title(of: window), "stamp": outlineStamp, "rows": o.rows + menus, "elements": o.elements,
    "cut": o.cut, "ms": msValue(uptimeMs() - start),
    "places": o.places.map { ["label": $0.label, "kind": $0.kind, "selected": $0.selected] as [String: Any] }]
  if o.typed { out["typed"] = true }
  if o.secret { out["secret"] = true }
  if o.search != nil { out["search"] = true }
  if let url = ref.bundleURL, let v = Bundle(url: url)?.infoDictionary?["CFBundleShortVersionString"] as? String { out["version"] = v }
  return out
}

// MARK: - Other parts of the app

/// What the front window says right now, in short, and which section it calls open.
private func glimpse(_ ref: AppRef, job: Job) throws -> (text: String, open: String) {
  guard let window = frontWindow(ref) else { return ("", "") }
  let o = Outliner(job: job, end: uptimeMs() + 120, limit: 300)
  try o.read(window)
  return (o.emptyPage ? "" : o.rows.map { "\n\($0[0]) \($0[1])" }.joined(), title(of: window) + (o.places.first { $0.selected }?.label ?? ""))
}

/// Do something that shows another part, then wait until that part is there and stands still. A sidebar marks the new
/// section before its content comes, so it is the content that counts. A section that looks the same gets less time.
private func turn(_ ref: AppRef, job: Job, wait: Double = 900, _ act: () throws -> Bool) throws -> Bool {
  let before = try glimpse(ref, job: job)
  guard try act() else { return false }
  var last = before, marked: Double?
  let came = try pollUntil(uptimeMs() + wait, sleep: job.sleep) {
    last = try glimpse(ref, job: job)
    if last.open != before.open, marked == nil { marked = uptimeMs() }
    return last.text != before.text && !last.text.isEmpty || marked.map { uptimeMs() - $0 > 450 } == true
  }
  guard came || marked != nil else { return false }
  _ = try pollUntil(uptimeMs() + 900, sleep: job.sleep) {
    let now = try glimpse(ref, job: job)
    defer { last = now }
    return now == last && !now.text.isEmpty
  }
  return true
}

private func asks(_ ref: AppRef, _ before: AXUIElement?) -> Bool {
  guard let window = frontWindow(ref) else { return false }
  if (cfElements(attr(window, kAXChildrenAttribute)) ?? []).contains(where: { cfString(attr($0, kAXRoleAttribute)) == "AXSheet" }) { return true }
  return before.map { !CFEqual($0, window) } == true && (cfString(attr(window, kAXSubroleAttribute)) ?? "").hasSuffix("Dialog")
}

/// Open a place of the last outline. Only what that outline called a place can be opened here.
func go(_ req: [String: Any], job: Job) throws -> [String: Any] {
  try requireAX()
  let ref = try findApp(req["app"] as? String)
  guard let last = outlines[ref.pid], last.stamp == Int(num(req["stamp"]) ?? -1), let n = num(req["place"]).map({ Int($0) }), last.places.indices.contains(n)
  else { throw HelperError("The window was read again since. Find it again.") }
  let start = uptimeMs(), place = last.places[n], window = frontWindow(ref)
  let moved = try turn(ref, job: job) { switchOn(place.el, kAXSelectedAttribute) || clickByAX(place.el, what: "click") }
  return ["moved": moved, "asks": asks(ref, window), "ms": msValue(uptimeMs() - start)]
}

private var settingsWindow: [pid_t: AXUIElement] = [:]

/// The app's own settings, through the command in its menu. `close` takes away only a window that was opened here.
func appSettings(_ req: [String: Any], job: Job) throws -> [String: Any] {
  try requireAX()
  let ref = try findApp(req["app"] as? String)
  if req["close"] as? Bool == true {
    guard let window = settingsWindow.removeValue(forKey: ref.pid), let b = attr(window, kAXCloseButtonAttribute), CFGetTypeID(b) == AXUIElementGetTypeID() else { return ["closed": false] }
    return ["closed": AXUIElementPerformAction(b as! AXUIElement, kAXPressAction as CFString) == .success]
  }
  guard let bar = attr(appElement(ref.pid), kAXMenuBarAttribute), CFGetTypeID(bar) == AXUIElementGetTypeID(),
    let menu = (cfElements(attr(bar as! AXUIElement, kAXChildrenAttribute)) ?? []).dropFirst().first,
    let list = cfElements(attr(menu, kAXChildrenAttribute))?.first,
    let item = (cfElements(attr(list, kAXChildrenAttribute)) ?? []).first(where: {
      cfString(attr($0, "AXMenuItemCmdChar")) == "," || ["settings…", "preferences…", "settings...", "preferences..."].contains((cfString(attr($0, kAXTitleAttribute)) ?? "").lowercased())
    }), cfBool(attr(item, kAXEnabledAttribute)) != false else { return ["opened": false] }
  let before = windows(of: ref.pid)
  let opened = try turn(ref, job: job, wait: 1500) { AXUIElementPerformAction(item, kAXPressAction as CFString) == .success }
  if opened, let now = frontWindow(ref), !before.contains(where: { CFEqual($0, now) }) { settingsWindow[ref.pid] = now }
  return ["opened": opened]
}

/// Words into the app's own search field, the one the last outline had.
func appSearch(_ req: [String: Any], job: Job) throws -> [String: Any] {
  try requireAX()
  let ref = try findApp(req["app"] as? String)
  let text = req["text"] as? String ?? ""
  guard let field = text.isEmpty ? searched.removeValue(forKey: ref.pid) : outlines[ref.pid]?.search,
    cfString(attr(field, kAXSubroleAttribute)) == kAXSearchFieldSubrole else { throw HelperError("The search field is gone.") }
  if !text.isEmpty { searched[ref.pid] = field }
  return ["changed": try turn(ref, job: job, wait: 1200) {
    AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    guard AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, text as CFString) == .success else { return false }
    if actions(field).contains(kAXConfirmAction) { AXUIElementPerformAction(field, kAXConfirmAction as CFString) }
    return true
  }]
}
private var searched: [pid_t: AXUIElement] = [:]

// MARK: - System Settings

let panelScheme = "x-apple.systempreferences:"

/// Every part of System Settings with the names macOS itself searches by, read from its own files. Nothing is opened.
func panels() -> [[String: Any]] {
  let dir = "/System/Library/ExtensionKit/Extensions"
  return ((try? FileManager.default.contentsOfDirectory(atPath: dir)) ?? []).compactMap { name in
    guard name.hasSuffix(".appex"), let b = Bundle(path: dir + "/" + name), let id = b.bundleIdentifier,
      let ext = b.infoDictionary?["EXAppExtensionAttributes"] as? [String: Any],
      (ext["EXExtensionPointIdentifier"] as? String)?.hasPrefix("com.apple.Settings.extension.ui") == true,
      let title = (b.localizedInfoDictionary?["CFBundleDisplayName"] ?? b.localizedInfoDictionary?["CFBundleName"] ?? b.infoDictionary?["CFBundleDisplayName"]) as? String else { return nil }
    var rows: [[String]] = [], seen = Set<String>()
    for url in b.urls(forResourcesWithExtension: "searchTerms", subdirectory: nil) ?? [] {
      guard let data = try? Data(contentsOf: url), let terms = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any] else { continue }
      for (anchor, v) in terms.sorted(by: { $0.key < $1.key }) {
        for s in (v as? [String: Any])?["localizableStrings"] as? [[String: Any]] ?? [] {
          if let t = s["title"] as? String, !t.isEmpty, seen.insert(t).inserted { rows.append([clip(t, 80), anchor]) }
        }
      }
    }
    return ["id": id, "name": title, "rows": rows]
  }
}

func openPanel(_ req: [String: Any], job: Job) throws -> [String: Any] {
  try requireAX()
  let ref = try findApp("com.apple.systempreferences")
  guard let link = req["link"] as? String, link.hasPrefix(panelScheme), let url = URL(string: link) else { throw HelperError("That is no part of System Settings.") }
  let front = isInFront(ref.pid)
  return ["moved": try turn(ref, job: job, wait: 1500) {
    let cfg = NSWorkspace.OpenConfiguration()
    cfg.activates = front
    NSWorkspace.shared.open(url, configuration: cfg) { _, _ in }
    return true
  }]
}

private func parentOf(_ el: AXUIElement) -> AXUIElement? {
  guard let p = attr(el, kAXParentAttribute), CFGetTypeID(p) == AXUIElementGetTypeID() else { return nil }
  return (p as! AXUIElement)
}

/// The scroll areas and the window around an element, nearest first.
private func around(_ el: AXUIElement) -> (areas: [AXUIElement], window: CGRect?) {
  var areas: [AXUIElement] = []
  var at = el
  for _ in 0..<80 {
    guard let p = parentOf(at) else { break }
    at = p
    let role = cfString(attr(at, kAXRoleAttribute))
    if role == "AXScrollArea" { areas.append(at) }
    if role == "AXWindow" || role == "AXSheet" || role == "AXApplication" { return (areas, frameOf(at)) }
  }
  return (areas, nil)
}

private func bounds(_ el: AXUIElement, _ range: CFRange?) -> CGRect? {
  guard var range else { return frameOf(el) }
  range.length = max(1, range.length)
  guard let v = AXValueCreate(.cfRange, &range) else { return nil }
  var out: CFTypeRef?
  var r = CGRect.zero
  guard AXUIElementCopyParameterizedAttributeValue(el, kAXBoundsForRangeParameterizedAttribute as CFString, v, &out) == .success,
    let out, CFGetTypeID(out) == AXValueGetTypeID(), AXValueGetValue(out as! AXValue, .cgRect, &r), r.height > 0 else { return nil }
  return r
}

private func inView(_ el: AXUIElement, _ range: CFRange?, _ near: (areas: [AXUIElement], window: CGRect?)) -> Bool {
  guard let f = bounds(el, range) else { return false }
  let middle = CGPoint(x: f.midX, y: f.midY)
  for area in near.areas { if let a = frameOf(area), !a.contains(middle), !(f.contains(a) && f.height > a.height) { return false } }
  return near.window.map { $0.contains(middle) || f.contains($0) } ?? true
}

/// The scroll bar of the nearest area, set to where the element is. For apps without a scroll action. How long the
/// content is comes from how far the element moved, so nothing depends on how the app describes its content.
private func setBar(_ area: AXUIElement, _ el: AXUIElement, _ range: CFRange?, vertical: Bool, job: Job) throws {
  guard let view = frameOf(area),
    let b = attr(area, vertical ? kAXVerticalScrollBarAttribute : kAXHorizontalScrollBarAttribute), CFGetTypeID(b) == AXUIElementGetTypeID() else { return }
  let bar = b as! AXUIElement
  func off() -> Double? { bounds(el, range).map { vertical ? $0.midY - view.midY : $0.midX - view.midX } }
  func at() -> Double? { (attr(bar, kAXValueAttribute) as? NSNumber)?.doubleValue }
  let half = (vertical ? view.height : view.width) / 2
  var room: Double?
  for _ in 0..<4 {
    guard let away = off(), abs(away) > half * 0.8, let now = at() else { return }
    let to = max(0, min(1, now + (room.map { away / $0 } ?? (away > 0 ? 0.1 : -0.1))))
    guard abs(to - now) > 0.0001, AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, NSNumber(value: to)) == .success else { return }
    _ = try pollUntil(uptimeMs() + 120, sleep: job.sleep) { off() != away }
    guard let left = off(), let moved = at(), abs(moved - now) > 0.0001, abs(away - left) > 0.5 else { return }
    room = (away - left) / (moved - now)
  }
}

/// Bring an element into view. Returns how, or nil when it would not come.
func bringIntoView(_ el: AXUIElement, range: CFRange? = nil, job: Job) throws -> String? {
  let near = around(el)
  func there(_ ms: Double) throws -> Bool {
    try pollUntil(uptimeMs() + ms, sleep: job.sleep) { inView(el, range, near) }
  }
  if inView(el, range, near) { return "there" }
  if var r = range, let v = AXValueCreate(.cfRange, &r),
    AXUIElementSetAttributeValue(el, kAXVisibleCharacterRangeAttribute as CFString, v) == .success, try there(150) { return "text" }
  if range == nil {
    // A cell's text often has no scroll action of its own, its row has.
    var at: AXUIElement? = el
    for _ in 0..<5 {
      guard let e = at, cfString(attr(e, kAXRoleAttribute)) != "AXScrollArea" else { break }
      if actions(e).contains("AXScrollToVisible"), AXUIElementPerformAction(e, "AXScrollToVisible" as CFString) == .success, try there(250) { return "action" }
      at = parentOf(e)
    }
  }
  for area in near.areas {
    try setBar(area, el, range, vertical: true, job: job)
    try setBar(area, el, range, vertical: false, job: job)
    if try there(60) { return "bar" }
  }
  return nil
}

func reveal(_ req: [String: Any], job: Job) throws -> [String: Any] {
  try requireAX()
  let ref = try findApp(req["app"] as? String)
  guard let last = outlines[ref.pid], last.stamp == Int(num(req["stamp"]) ?? -1), let n = num(req["n"]).map({ Int($0) }), last.items.indices.contains(n)
  else { throw HelperError("The window was read again since. Find it again.") }
  let item = last.items[n]
  guard cfString(attr(item.el, kAXRoleAttribute)) != nil else { throw HelperError("It is gone from the window. Find it again.") }
  let start = uptimeMs()
  let how = try bringIntoView(item.el, range: item.range, job: job)
  var out: [String: Any] = ["shown": how != nil, "id": idFor(item.el, pid: ref.pid), "ms": msValue(uptimeMs() - start)]
  if let how { out["how"] = how }
  if let f = bounds(item.el, item.range) { out["frame"] = [f.minX, f.minY, f.width, f.height] }
  return out
}
