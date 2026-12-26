// A private test app for scripts/e2e-find.mjs: one window parked far outside every display, made only after launch, so
// it never shows and never becomes the front app. `find-fixture settings|table|text|web|sidebar|tabs|toolbar|site|app`. Reports on stdout how long its
// own main thread was held up, and every switch or button that was pressed (none ever should be).
import AppKit
import WebKit

func say(_ o: [String: Any]) {
  FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: o) + Data([10]))
}
let mode = CommandLine.arguments.dropFirst().first ?? "settings"

final class Rows: NSObject, NSTableViewDataSource, NSTableViewDelegate {
  let count = CommandLine.arguments.count > 2 ? Int(CommandLine.arguments[2])! : 400
  func numberOfRows(in _: NSTableView) -> Int { count }
  func tableView(_: NSTableView, viewFor column: NSTableColumn?, row: Int) -> NSView? {
    NSTextField(labelWithString: column?.identifier.rawValue == "name" ? (row == count * 3 / 4 ? "Budget_2026.xlsx" : "file-\(row).txt") : "\(row) KB")
  }
  func tableViewSelectionDidChange(_: Notification) { say(["event": "pressed", "what": "row"]) }
}
final class Flipped: NSView { override var isFlipped: Bool { true } }
let rows = Rows()
/// macOS moves a window with a title bar back onto a display. These stay where they are, and are see-through as well.
final class Parked: NSWindow {
  override func constrainFrameRect(_ r: NSRect, to _: NSScreen?) -> NSRect { r }
  override func orderBack(_ s: Any?) { alphaValue = 0; super.orderBack(s) }
}

/// The sections of a made-up settings window. A press on anything in them is reported: none may ever happen.
let sections: [(String, [String])] = [("General", ["Open at login", "Show tips"]), ("Sounds", ["Chime", "Typing sounds"]), ("Hands-free", ["Dictate anywhere", "Keep filler words"]), ("Data", ["Improve the model", "Share reports"])]
func page(_ i: Int, _ target: AnyObject) -> NSView {
  let v = Flipped(frame: NSRect(x: 0, y: 0, width: 480, height: 400))
  for (n, title) in sections[i].1.enumerated() {
    let b = NSButton(checkboxWithTitle: title, target: target, action: #selector(Delegate.pressed))
    b.setAccessibilityLabel(title)
    b.frame = NSRect(x: 20, y: 20 + CGFloat(n) * 40, width: 300, height: 24)
    v.addSubview(b)
  }
  return v
}
final class Sidebar: NSObject, NSOutlineViewDataSource, NSOutlineViewDelegate {
  let shows: (Int) -> Void
  init(_ shows: @escaping (Int) -> Void) { self.shows = shows }
  func outlineView(_: NSOutlineView, numberOfChildrenOfItem item: Any?) -> Int { item == nil ? sections.count : 0 }
  func outlineView(_: NSOutlineView, child i: Int, ofItem _: Any?) -> Any { NSNumber(value: i) }
  func outlineView(_: NSOutlineView, isItemExpandable _: Any) -> Bool { false }
  func outlineView(_: NSOutlineView, viewFor _: NSTableColumn?, item: Any) -> NSView? { NSTextField(labelWithString: sections[(item as! NSNumber).intValue].0) }
  func outlineViewSelectionDidChange(_ n: Notification) { shows((n.object as! NSOutlineView).selectedRow) }
}

final class Delegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, NSToolbarDelegate, NSSearchFieldDelegate {
  var win: NSWindow!
  var sidebar: Sidebar?, prefs: NSWindow?, hits: NSTextField!
  var left: CGFloat { (NSScreen.screens.map(\.frame.minX).min() ?? 0) - 6000 }

  /// Sidebar on the left, the chosen section on the right.
  func settings() -> NSView {
    let split = NSSplitView(frame: NSRect(x: 0, y: 0, width: 700, height: 420))
    split.isVertical = true
    let list = NSOutlineView(), scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 200, height: 420)), right = NSView(frame: NSRect(x: 0, y: 0, width: 490, height: 420))
    let column = NSTableColumn(identifier: .init("name")); column.width = 180
    list.addTableColumn(column); list.outlineTableColumn = column; list.headerView = nil
    sidebar = Sidebar { i in
      // Real sections take a moment to appear.
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { right.subviews.forEach { $0.removeFromSuperview() }; right.addSubview(page(i, self)) }
    }
    list.dataSource = sidebar; list.delegate = sidebar
    scroll.documentView = list
    split.addArrangedSubview(scroll); split.addArrangedSubview(right)
    split.setPosition(200, ofDividerAt: 0)
    list.reloadData(); list.selectRowIndexes([0], byExtendingSelection: false)
    return split
  }
  func toolbarAllowedItemIdentifiers(_: NSToolbar) -> [NSToolbarItem.Identifier] { sections.map { .init($0.0) } }
  func toolbarDefaultItemIdentifiers(_ t: NSToolbar) -> [NSToolbarItem.Identifier] { toolbarAllowedItemIdentifiers(t) }
  func toolbarSelectableItemIdentifiers(_ t: NSToolbar) -> [NSToolbarItem.Identifier] { toolbarAllowedItemIdentifiers(t) }
  func toolbar(_: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier, willBeInsertedIntoToolbar _: Bool) -> NSToolbarItem? {
    let item = NSToolbarItem(itemIdentifier: id)
    item.label = id.rawValue; item.image = NSImage(systemSymbolName: "gear", accessibilityDescription: nil); item.target = self; item.action = #selector(turn)
    return item
  }
  @objc func turn(_ item: NSToolbarItem) {
    win.title = item.label
    win.contentView = page(sections.firstIndex { $0.0 == item.label }!, self)
  }
  @objc func openPrefs() {
    let w = Parked(contentRect: NSRect(x: left, y: 700, width: 700, height: 420), styleMask: [.titled, .closable], backing: .buffered, defer: false)
    w.isReleasedWhenClosed = false
    w.title = "Settings"; w.contentView = settings(); w.orderBack(nil); w.setFrameOrigin(NSPoint(x: left, y: 700))
    prefs = w
    // A window that is never key has to be named as the one in use by hand, as the front app's would be.
    NSApp.setAccessibilityMainWindow(w); NSApp.setAccessibilityFocusedWindow(w)
    NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: w, queue: nil) { _ in say(["event": "closed"]); NSApp.setAccessibilityMainWindow(self.win); NSApp.setAccessibilityFocusedWindow(self.win) }
  }
  func controlTextDidChange(_ n: Notification) { let f = n.object as! NSTextField; hits.stringValue = f.stringValue == "loan" ? "Bank, your loan" : "Everything" }
  @objc func searched(_ f: NSSearchField) { hits.stringValue = f.stringValue == "loan" ? "Bank, your loan" : "Everything" }
  func menus() {
    let bar = NSMenu()
    func add(_ title: String, _ items: [(String, String)]) {
      let item = NSMenuItem(), menu = NSMenu(title: title)
      for (name, key) in items { let i = NSMenuItem(title: name, action: key == "," ? #selector(openPrefs) : #selector(pressed), keyEquivalent: key); i.target = self; menu.addItem(i) }
      item.submenu = menu; bar.addItem(item)
    }
    add("Fixture", [("About Fixture", ""), ("Settings…", ",")]); add("Insert", [("Table of Contents", ""), ("Comment", "")]); add("Window", [("His private letter", "")])
    NSApp.mainMenu = bar
  }
  // Pages of a site that is never asked for over the network.
  static func html(_ path: String) -> String {
    let names = ["overview": "Overview", "payments": "Payments", "safety": "Safety"]
    let links = names.sorted { $0.key < $1.key }.map { "<a href=\"/\($0.key)\"\($0.key == path ? " aria-current=page" : "")>\($0.value)</a> " }.joined()
    let body = ["payments": "<h2>Past invoices</h2><p>December</p>", "safety": "<h2>Two-factor authentication</h2><button onclick=\"document.title='pressed'\">Turn on</button>"][path] ?? "<p>Good morning</p>"
    return "<title>Account</title><nav>\(links)<a href=\"https://elsewhere.test/\">Partner shop</a> <a href=\"/logout\">Log out</a></nav><main>\(body)</main>"
  }
  func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler done: @escaping (WKNavigationActionPolicy) -> Void) {
    guard mode == "site", a.navigationType == .linkActivated, let url = a.request.url else { return done(.allow) }
    done(.cancel)
    let path = url.lastPathComponent
    if !["overview", "payments", "safety"].contains(path) { say(["event": "pressed", "what": url.absoluteString]) }
    w.loadHTMLString(Delegate.html(path), baseURL: url)
  }
  var last = DispatchTime.now().uptimeNanoseconds, worst = 0.0
  @objc func pressed(_ s: NSControl) { say(["event": "pressed", "what": s.accessibilityLabel() ?? ""]) }

  func applicationDidFinishLaunching(_: Notification) {
    let size = NSRect(x: 0, y: 0, width: 700, height: 420)
    let scroll = NSScrollView(frame: size)
    scroll.hasVerticalScroller = true
    var content: NSView = scroll
    if mode == "table" {
      let t = NSTableView()
      for name in ["name", "size"] { let c = NSTableColumn(identifier: .init(name)); c.width = 300; t.addTableColumn(c) }
      t.dataSource = rows; t.delegate = rows
      scroll.documentView = t
    } else if mode == "text" {
      let t = NSTextView(frame: size)
      t.isVerticallyResizable = true
      t.string = (1...400).map { $0 == 333 ? "Chapter 7: The night the lamp room burned" : "Line \($0) of a long and quiet story about an island." }.joined(separator: "\n")
      scroll.documentView = t
    } else if mode == "web" || mode == "signin" {
      let w = WKWebView(frame: size)
      w.navigationDelegate = self
      let body = (1...300).map { $0 == 240 ? "<h2>Withdrawal from the contract</h2><p>You can send goods back.</p>" : "<p>Paragraph \($0) of the terms.</p>" }.joined()
      w.loadHTMLString("<body>\(body)\(mode == "signin" ? "<input type=password aria-label=Password>" : "")</body>", baseURL: nil)
      content = w
    } else if mode == "sidebar" {
      content = settings()
    } else if mode == "tabs" {
      let t = NSTabView(frame: size)
      for (i, s) in sections.enumerated() { let item = NSTabViewItem(identifier: s.0); item.label = s.0; item.view = page(i, self); t.addTabViewItem(item) }
      content = t
    } else if mode == "toolbar" {
      content = page(0, self)
    } else if mode == "site" {
      let w = WKWebView(frame: size)
      w.navigationDelegate = self
      w.loadHTMLString(Delegate.html("overview"), baseURL: URL(string: "https://account.test/overview"))
      content = w
    } else if mode == "app" {
      menus()
      let v = Flipped(frame: size), f = NSSearchField(frame: NSRect(x: 20, y: 20, width: 200, height: 28))
      f.delegate = self; f.target = self; f.action = #selector(searched)
      hits = NSTextField(labelWithString: "Everything"); hits.frame = NSRect(x: 20, y: 80, width: 300, height: 24)
      v.addSubview(f); v.addSubview(hits)
      content = v
    } else {
      let v = Flipped(frame: NSRect(x: 0, y: 0, width: 680, height: 120 * 40))
      for i in 0..<120 {
        let b = NSButton(checkboxWithTitle: i == 93 ? "Dictate anywhere" : "Option \(i)", target: self, action: #selector(pressed))
        b.setAccessibilityLabel(b.title)
        b.frame = NSRect(x: 20, y: CGFloat(i) * 40, width: 400, height: 24)
        v.addSubview(b)
      }
      scroll.documentView = v
    }
    win = Parked(contentRect: size.offsetBy(dx: left, dy: 200), styleMask: mode == "toolbar" ? [.titled] : [.borderless], backing: .buffered, defer: false)
    win.title = mode == "toolbar" ? "General" : "Find fixture"
    win.contentView = content
    if mode == "toolbar" { let t = NSToolbar(identifier: "t"); t.delegate = self; t.displayMode = .iconAndLabel; win.toolbar = t; win.toolbarStyle = .preference; t.selectedItemIdentifier = .init("General") }
    win.orderBack(nil)
    win.setFrameOrigin(NSPoint(x: left, y: 200))
    Timer.scheduledTimer(withTimeInterval: 0.004, repeats: true) { _ in
      let now = DispatchTime.now().uptimeNanoseconds
      self.worst = max(self.worst, Double(now - self.last) / 1e6)
      self.last = now
    }
    if mode != "web" && mode != "signin" && mode != "site" { ready() }
    Thread { while let line = readLine() { DispatchQueue.main.async { if line == "stall" { say(["event": "stall", "ms": self.worst]); self.worst = 0 } } }; exit(0) }.start()
  }
  func webView(_: WKWebView, didFinish _: WKNavigation!) { if !told { told = true; ready() } }
  var told = false
  func ready() { DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { self.worst = 0; say(["event": "ready", "pid": Int(getpid())]) } }
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = Delegate()
app.delegate = delegate
app.run()
