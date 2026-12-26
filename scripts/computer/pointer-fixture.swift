// A private test app for `npm run e2e:pointer`: real AppKit and WebKit views in borderless windows parked far outside
// every display, so nothing ever shows on the user's screen and it never becomes the front app (its windows are made
// only AFTER it finished launching, see the bottom). It reports what reached it on stdout and samples the system
// pointer about 1,000 times a second, so even an instant jump and back is caught.
import AppKit
import WebKit

func say(_ o: [String: Any]) {
  let d = try! JSONSerialization.data(withJSONObject: o)
  FileHandle.standardOutput.write(d)
  FileHandle.standardOutput.write(Data([10]))
}
/// Screen coordinates with the origin top-left (what the helper and CGEvent use).
func cg(_ r: NSRect) -> [CGFloat] {
  let h = NSScreen.screens.first?.frame.height ?? 0
  return [r.minX, h - r.maxY, r.width, r.height]
}

// A delayed result exposed in the window title. Changing just the backing
// string avoids AppKit posting a notification on its own in the silent cases.
var resultTitle: String?
class FixtureWindow: NSWindow {
  override func accessibilityTitle() -> String? { resultTitle ?? super.accessibilityTitle() }
}

var pendingEffect: (kind: String, delay: Int, notify: Bool, title: String)?
func triggerEffect(_ kind: String, _ event: NSEvent) {
  guard let effect = pendingEffect, effect.kind == kind else { return }
  pendingEffect = nil
  // Measure from the generated event, including its trip through WindowServer.
  let start = DispatchTime(uptimeNanoseconds: UInt64(event.timestamp * 1e9))
  DispatchQueue.main.asyncAfter(deadline: start + .milliseconds(effect.delay)) {
    resultTitle = effect.title
    let elapsed = Double(DispatchTime.now().uptimeNanoseconds - start.uptimeNanoseconds) / 1e6
    if effect.notify {
      for win in windows { NSAccessibility.post(element: win, notification: .titleChanged) }
    }
    say(["event": "effect", "title": effect.title, "elapsed": elapsed])
  }
}

final class TextView: NSTextView {
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with e: NSEvent) {
    super.mouseDown(with: e)
    say(["event": "text", "clicks": e.clickCount, "caret": selectedRange().location])
  }
  override func rightMouseDown(with e: NSEvent) { say(["event": "text-right"]) }
}
final class WebView: WKWebView {
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}
final class Canvas: NSView {
  override var acceptsFirstResponder: Bool { true }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with e: NSEvent) {
    let p = convert(e.locationInWindow, from: nil)
    say(["event": "canvas", "x": p.x, "y": bounds.height - p.y, "clicks": e.clickCount])
  }
  override func scrollWheel(with e: NSEvent) { triggerEffect("scroll", e); say(["event": "canvas-scroll", "dy": e.scrollingDeltaY]) }
}
/// A Chrome tab in small: a window that can have the keyboard, and a view that does not take "first clicks". A click
/// sent to it while the window is not the key one is dropped by AppKit (this is what made Helm's clicks hover in Chrome).
final class KeyableWindow: FixtureWindow {
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { true }
}
final class Refuser: NSView {
  override var acceptsFirstResponder: Bool { true }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { false }
  override func mouseDown(with e: NSEvent) { say(["event": "refuser", "key": window?.isKeyWindow ?? false]) }
}
final class Handler: NSObject, WKScriptMessageHandler, NSTableViewDataSource, NSTableViewDelegate {
  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
    if let o = m.body as? [String: Any] { say(o) }
  }
  func numberOfRows(in t: NSTableView) -> Int { 3 }
  func tableView(_ t: NSTableView, viewFor c: NSTableColumn?, row: Int) -> NSView? {
    let f = NSTextField(labelWithString: "Row \(row)")
    return f
  }
  func tableViewSelectionDidChange(_ n: Notification) { say(["event": "row", "row": (n.object as! NSTableView).selectedRow]) }
  @objc func pressed(_ b: NSButton) { say(["event": "button"]) }
  @objc func slid(_ s: NSSlider) { say(["event": "slider", "value": s.doubleValue]) }
}

/// The app never has the keyboard, so it says itself which field the user would be writing in (`letter <kind>`).
weak var writing: NSView?
var hidesWindows = false
final class FixtureApp: NSApplication {
  override func accessibilityWindows() -> [Any]? { hidesWindows ? [] : super.accessibilityWindows() }
  override var accessibilityFocusedUIElement: Any? { writing.map { ($0 as? NSTextField)?.cell ?? $0 } ?? super.accessibilityFocusedUIElement }
}
/// A clipboard of its own, never the user's (`HELM_COMPUTER_PASTEBOARD`).
let clipboard = NSPasteboard(name: .init(ProcessInfo.processInfo.environment["HELM_COMPUTER_PASTEBOARD"] ?? "helm-e2e-none"))
var letter = "", letterBox: NSView!, letterBody: TextView!, letterPlain: TextView!, letterSubject: NSTextField!, letterSearch: NSSearchField!, letterWeb: WebView!
func showInLetter(_ picture: Data) {
  if letter == "web" {
    letterWeb.evaluateJavaScript("{const i=new Image();i.src='data:image/png;base64,\(picture.base64EncodedString())';document.querySelector('[contenteditable]').append(i)}", completionHandler: nil)
  } else if letter == "tray" {
    let view = NSImageView(frame: NSRect(x: 10, y: 62, width: 60, height: 30))
    view.image = NSImage(data: picture)
    view.identifier = .init("tray")
    letterPlain.superview!.addSubview(view)
  }
}
/// Cmd V, the way different apps take it.
func pasteIntoLetter() {
  switch letter {
  case "body": say(["event": "pasted", "took": letterBody.readSelection(from: clipboard)])
  case "web", "tray":
    if let png = clipboard.data(forType: .png) { showInLetter(png) }
    say(["event": "pasted"])
  case "slow":
    // Looks at one format, thinks, and only then reads the one it wants.
    _ = clipboard.data(forType: .png)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.9) {
      let picture = clipboard.data(forType: .tiff)
      if picture != nil { letterBody.readSelection(from: clipboard, type: .tiff) }
      say(["event": "pasted", "late": picture != nil, "words": clipboard.string(forType: .string) ?? ""])
    }
  case "manager": _ = clipboard.data(forType: .png); say(["event": "pasted"])
  default: say(["event": "pasted"])
  }
}

let app = FixtureApp.shared
app.setActivationPolicy(.accessory)
let handler = Handler()
// No text leaves the fixture. Swallow the directed keys here so AppKit cannot beep.
let monitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .keyUp]) { event in
  if event.type == .keyDown { triggerEffect("key", event); say(["event": "key"]) }
  if event.type == .keyDown, event.keyCode == 9, event.modifierFlags.contains(.command) { pasteIntoLetter() }
  return nil
}
var counter: Timer?
var ticks = 0
// To the left of every display, so no pixel can reach the user's screen.
let left = (NSScreen.screens.map { $0.frame.minX }.min() ?? 0) - 6000
/// The windows stay alive for the whole run.
var windows: [NSWindow] = []
func window(_ title: String, _ y: CGFloat, _ view: NSView, _ w: CGFloat = 400, _ h: CGFloat = 200) -> NSWindow {
  let win = FixtureWindow(contentRect: NSRect(x: left, y: y, width: w, height: h), styleMask: [.borderless], backing: .buffered, defer: false)
  windows.append(win)
  win.isReleasedWhenClosed = false
  win.title = title
  win.contentView = view
  win.setFrameOrigin(NSPoint(x: left, y: y))
  win.orderBack(nil)
  return win
}

/// Every window. Called once the app has finished launching (see the bottom).
func build() -> [String: [CGFloat]] {
  let text = TextView(frame: NSRect(x: 0, y: 0, width: 400, height: 200))
  text.string = String(repeating: "Some words in a text view, wrapped over several lines. ", count: 12)
  let textWin = window("Text", 100, text)

  let canvas = Canvas(frame: NSRect(x: 0, y: 0, width: 400, height: 200))
  let canvasWin = window("Canvas", 400, canvas)

  let config = WKWebViewConfiguration()
  config.websiteDataStore = .nonPersistent()
  config.userContentController.add(handler, name: "report")
  let web = WebView(frame: NSRect(x: 0, y: 0, width: 400, height: 200), configuration: config)
  let webWin = window("Web", 700, web)
  web.loadHTMLString("""
    <body style="margin:0"><div id=t style="height:200px;background:#eee"></div><script>
    const r=(e,x)=>webkit.messageHandlers.report.postMessage(Object.assign({event:e},x));
    addEventListener('mousedown',e=>r('web',{x:e.clientX,y:e.clientY,button:e.button,detail:e.detail}));
    addEventListener('load',()=>r('web-ready',{}));
    </script></body>
    """, baseURL: nil)

  // The paint website, in Safari's engine. The page itself says where its paper is (`paint-ready`).
  let paint = WebView(frame: NSRect(x: 0, y: 0, width: 900, height: 560), configuration: config)
  let paintWin = window("Paint", 1600, paint, 900, 560)
  if let page = CommandLine.arguments.dropFirst().first { paint.loadHTMLString(try! String(contentsOfFile: page, encoding: .utf8), baseURL: nil) }

  let controls = NSView(frame: NSRect(x: 0, y: 0, width: 400, height: 200))
  let button = NSButton(title: "Press me", target: handler, action: #selector(Handler.pressed(_:)))
  button.frame = NSRect(x: 10, y: 160, width: 120, height: 30)
  controls.addSubview(button)
  let slider = NSSlider(value: 50, minValue: 0, maxValue: 100, target: handler, action: #selector(Handler.slid(_:)))
  slider.frame = NSRect(x: 140, y: 160, width: 200, height: 30)
  controls.addSubview(slider)
  let field = NSTextField(string: "A field")
  field.frame = NSRect(x: 10, y: 125, width: 200, height: 26)
  controls.addSubview(field)
  let table = NSTableView(frame: NSRect(x: 0, y: 0, width: 380, height: 110))
  table.addTableColumn(NSTableColumn(identifier: .init("c")))
  table.headerView = nil
  table.dataSource = handler
  table.delegate = handler
  let tableScroll = NSScrollView(frame: NSRect(x: 10, y: 5, width: 380, height: 110))
  tableScroll.documentView = table
  controls.addSubview(tableScroll)
  let controlsWin = window("Controls", 1000, controls)

  // A letter: a subject, a search, a body that takes pictures, one that does not, and a web editor.
  letterBox = NSView(frame: NSRect(x: 0, y: 0, width: 600, height: 500))
  letterSubject = NSTextField(string: "Subject line")
  letterSubject.frame = NSRect(x: 10, y: 465, width: 300, height: 26)
  letterSearch = NSSearchField(frame: NSRect(x: 320, y: 465, width: 200, height: 26))
  letterSearch.stringValue = "Look for"
  letterBody = TextView(frame: NSRect(x: 10, y: 300, width: 580, height: 150))
  letterBody.string = "The body of the letter."
  letterBody.isRichText = true
  letterBody.importsGraphics = true
  letterBody.setAccessibilityLabel("Letter body")
  let chat = NSView(frame: NSRect(x: 10, y: 170, width: 580, height: 110))
  letterPlain = TextView(frame: NSRect(x: 0, y: 0, width: 580, height: 60))
  letterPlain.string = "Chat words"
  letterPlain.setAccessibilityLabel("Chat field")
  chat.addSubview(letterPlain)
  chat.setAccessibilityElement(true)
  chat.setAccessibilityRole(.group)
  letterWeb = WebView(frame: NSRect(x: 10, y: 10, width: 580, height: 140))
  letterWeb.loadHTMLString("<body style='margin:0'><div contenteditable role=textbox aria-multiline=true aria-label='Web editor' style='height:120px'>Web words</div></body>", baseURL: nil)
  for view in [letterSubject, letterSearch, letterBody, chat, letterWeb] as [NSView] { letterBox.addSubview(view) }
  _ = window("Letter", 2300, letterBox, 600, 500)

  let refuserWin = KeyableWindow(contentRect: NSRect(x: left, y: 1300, width: 400, height: 200), styleMask: [.borderless], backing: .buffered, defer: false)
  windows.append(refuserWin)
  refuserWin.isReleasedWhenClosed = false
  refuserWin.title = "Refuser"
  refuserWin.contentView = Refuser(frame: NSRect(x: 0, y: 0, width: 400, height: 200))
  refuserWin.setFrameOrigin(NSPoint(x: left, y: 1300))
  refuserWin.orderBack(nil)
  return ["text": cg(textWin.frame), "canvas": cg(canvasWin.frame), "web": cg(webWin.frame), "controls": cg(controlsWin.frame), "refuser": cg(refuserWin.frame), "paint": cg(paintWin.frame)]
}

// The pointer, sampled as fast as a timer goes.
var moved = 0
var samples = 0
var home = NSEvent.mouseLocation
var last = home
let sampler = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .userInteractive))
sampler.schedule(deadline: .now(), repeating: .milliseconds(1), leeway: .microseconds(200))
sampler.setEventHandler {
  let p = NSEvent.mouseLocation
  samples += 1
  if p != home { moved += 1; last = p }
}
sampler.resume()

// Commands on stdin: "mark" starts a fresh sample, "pointer" answers what it saw.
DispatchQueue.global().async {
  while let l = readLine() {
    DispatchQueue.main.async {
      switch l {
      case "mark":
        home = NSEvent.mouseLocation
        moved = 0
        samples = 0
        say(["event": "marked"])
      case "pointer":
        say(["event": "pointer", "samples": samples, "moved": moved, "home": [home.x, home.y], "last": [last.x, last.y]])
      case let line where line.hasPrefix("password "):
        // "password field|web|blank|away|crowd|card|order|masked|none": what the look before a picture has to find, in the Controls window.
        hidesWindows = line.hasSuffix(" mute")
        let kind = line.dropFirst(9), box = windows.first { $0.title == "Controls" }!.contentView!
        for old in box.subviews where old.identifier?.rawValue == "secret" { old.removeFromSuperview() }
        func put(_ view: NSView) { view.identifier = .init("secret"); box.addSubview(view) }
        if kind == "crowd" {
          let crowd = NSView(frame: NSRect(x: 0, y: -90_000, width: 400, height: 90_100))
          for i in 0..<3000 { let one = NSTextField(labelWithString: "Row \(i)"); one.frame = NSRect(x: 0, y: i * 30, width: 90, height: 20); crowd.addSubview(one) }
          put(crowd)
        }
        if ["field", "away", "crowd", "mute", "frozen"].contains(kind) {
          let secret = NSSecureTextField(frame: NSRect(x: 220, y: kind == "away" ? -300 : 125, width: 120, height: 26))
          secret.stringValue = "made up"
          put(secret)
        }
        // A made-up card (the public test number), the same length without its check digit, and a masked one.
        if let words = ["card": "4242 4242 4242 4242", "order": "Order 4242 4242 4242 4241", "masked": "Visa •••• 4242"][String(kind)] {
          let line = NSTextField(labelWithString: words)
          line.frame = NSRect(x: 220, y: 125, width: 170, height: 20)
          put(line)
        }
        if kind == "web" || kind == "blank" || kind == "page" {
          let page = WebView(frame: NSRect(x: 220, y: 120, width: 170, height: 36))
          put(page)
          page.loadHTMLString(kind == "blank" ? "" : kind == "page" ? "<body>" + (0..<800).map { "<div><h3>Story \($0)</h3><p>Some words <a href=x>and a link</a> in it</p></div>" }.joined() + "</body>" : "<body style='margin:0'><form><input type=password value=madeup style='width:120px'></form></body>", baseURL: nil)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + (kind == "web" || kind == "blank" || kind == "page" ? 1.2 : 0.1)) {
          say(["event": "password", "kind": String(kind)])
          // Busy with something else, as an app is now and then.
          if kind == "frozen" { Thread.sleep(forTimeInterval: 2.5) }
        }
      case let line where line.hasPrefix("letter "):
        // "letter body|slow|manager|deaf|tray|web|subject|search": where the user writes, and how that app takes a paste.
        letter = String(line.dropFirst(7))
        letterBody.string = "The body of the letter."
        for old in letterPlain.superview!.subviews where old.identifier?.rawValue == "tray" { old.removeFromSuperview() }
        writing = ["tray": letterPlain, "web": letterWeb, "subject": letterSubject, "search": letterSearch][letter] ?? letterBody
        clipboard.clearContents()
        clipboard.setString("his own words", forType: .string)
        say(["event": "letter", "kind": letter])
      case "clipboard":
        say(["event": "clipboard", "words": clipboard.string(forType: .string) ?? "", "pictures": letterBody.textStorage!.string.unicodeScalars.filter { $0 == "\u{FFFC}" }.count])
      case "restore":
        resultTitle = nil
        say(["event": "restored"])
      case let line where line.hasPrefix("effect "):
        let args = line.components(separatedBy: " ")
        pendingEffect = (args[1], Int(args[2])!, args[3] == "notify", args[4])
        say(["event": "armed", "title": args[4]])
      case "input":
        // A separate process, no HELM mark. Route to ourselves alone, never the HID stream.
        let source = CGEventSource(stateID: .hidSystemState)
        say(["event": "input", "time_ms": Double(DispatchTime.now().uptimeNanoseconds) / 1e6])
        for down in [true, false] {
          CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)?.postToPid(getpid())
        }
      case "busy":
        counter = Timer.scheduledTimer(withTimeInterval: 0.005, repeats: true) { _ in
          ticks += 1
          for win in windows {
            win.title = "Counter \(ticks)"
            NSAccessibility.post(element: win, notification: .titleChanged)
          }
        }
      case "still":
        counter?.invalidate()
        say(["event": "ticks", "count": ticks])
      case "quit":
        exit(0)
      default:
        break
      }
    }
  }
  exit(0)
}

// The windows are made only once the app has finished launching. An app that already has a window when it finishes
// launching becomes the FRONT app (measured: about 0.3 s after its start, and it stays there), which takes the keyboard
// from whatever the user is typing in; one whose windows come afterwards, ordered in at the back, never does. (Skipping
// finishLaunching altogether also keeps it in the back, but then accessibility lists no windows for it.)
final class Launch: NSObject, NSApplicationDelegate {
  func applicationDidFinishLaunching(_ n: Notification) {
    say(["event": "ready", "pid": Int(getpid()), "frames": build(), "active": NSRunningApplication.current.isActive])
  }
}
let launch = Launch()
app.delegate = launch
app.run()
