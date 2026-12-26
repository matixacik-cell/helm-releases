// A made-up form for `npm run e2e:typing`: headings above answer boxes, in a window parked outside every display that
// never becomes the front app. After the first click the page moves by a few points, like a document that scrolls by
// itself. argv: boxes | doc | web, by how much it moves, and which place outside the displays is its own.
import AppKit
import WebKit

func say(_ o: [String: Any]) {
  FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: o))
  FileHandle.standardOutput.write(Data([10]))
}
let mode = CommandLine.arguments[1], shift = CGFloat(Double(CommandLine.arguments[2])!)
let names = ["Who is the project for?", "What should it do first?", "When is it finished?", "What may it cost?", "Who signs it off?"]
let size = NSRect(x: 0, y: 0, width: 600, height: 620)
// A place of its own per run: a click by position goes to whatever window is on top there.
let left = (NSScreen.screens.map { $0.frame.minX }.min() ?? 0) - 6000 - CGFloat(Double(CommandLine.arguments[3])!) * 700
func cg(_ r: NSRect) -> [CGFloat] { [r.minX, (NSScreen.screens.first?.frame.height ?? 0) - r.maxY, r.width, r.height] }

final class Parked: NSWindow {
  override func constrainFrameRect(_ r: NSRect, to _: NSScreen?) -> NSRect { r }
  override var canBecomeKey: Bool { true }
  // It never really has the keyboard; its views only take keys if they think so.
  override var isKeyWindow: Bool { true }
}
final class Web: WKWebView { override func acceptsFirstMouse(for _: NSEvent?) -> Bool { true } }
final class Page: NSView { override var isFlipped: Bool { true } }
var win: Parked!, page: Page!, web: Web!, document: Text!
var headings: [Text] = [], answers: [Text] = []
var moved = false
/// What arrived, and when.
var log: [[Any]] = []
let began = Int(ProcessInfo.processInfo.systemUptime * 1000)
func move() {
  guard !moved, shift != 0 else { return }
  moved = true
  DispatchQueue.main.async { page.setFrameOrigin(NSPoint(x: 0, y: shift)) }
}
final class Text: NSTextView {
  var selects = false
  var hint: String?
  override func accessibilityValue() -> String? { string.isEmpty ? hint ?? "" : string }
  override func accessibilityPlaceholderValue() -> String? { hint }
  /// The next word typed is "corrected" the way an app does it, right after the space.
  static var corrects: (String, String)?
  override func acceptsFirstMouse(for _: NSEvent?) -> Bool { true }
  override func mouseDown(with e: NSEvent) {
    // Its own, without AppKit's loop that waits for the button to come up: the caret goes where the click was.
    win.makeFirstResponder(self)
    if selects { selectAll(nil) } else { setSelectedRange(NSRange(location: characterIndexForInsertion(at: convert(e.locationInWindow, from: nil)), length: 0)) }
    move()
  }
  override func insertText(_ s: Any, replacementRange r: NSRange) {
    super.insertText(s, replacementRange: r)
    guard let (from, to) = Text.corrects, s as? String == " " else { return }
    let n = string as NSString, end = selectedRange().location, word = (from as NSString).length + 1
    guard end >= word, n.substring(with: NSRange(location: end - word, length: word)) == from + " " else { return }
    super.insertText(to + " ", replacementRange: NSRange(location: end - word, length: word))
  }
}
func text(_ s: String, _ y: CGFloat, _ h: CGFloat, _ label: String) -> Text {
  let t = Text(frame: NSRect(x: 30, y: y, width: 540, height: h))
  t.string = s
  t.isRichText = false
  t.isAutomaticSpellingCorrectionEnabled = false; t.isAutomaticQuoteSubstitutionEnabled = false
  t.setAccessibilityLabel(label)
  page.addSubview(t)
  return t
}
final class App: NSApplication {
  // The front app's would be asked for its focused element: this one is never in front, so it says it by itself.
  override func accessibilityApplicationFocusedUIElement() -> Any? {
    (win?.firstResponder as? Text) ?? (mode == "web" ? (web?.accessibilityChildren()?.first ?? web) : nil)
  }
  override func sendEvent(_ e: NSEvent) {
    if [.keyDown, .leftMouseDown, .leftMouseUp].contains(e.type) { log.append([e.type == .keyDown ? "key" : e.type == .leftMouseDown ? "down" : "up", Int(ProcessInfo.processInfo.systemUptime * 1000) - began]) }
    guard e.type == .keyDown || e.type == .keyUp else { return super.sendEvent(e) }
    // No window here has the keyboard, so keys sent to this process are handed on by hand.
    if mode == "web" {
      // A page in a window that is not active takes no keys: the letter goes in the way the page itself would put it.
      if e.type == .keyDown, e.modifierFlags.contains(.command) || e.keyCode == 51 {
        web.evaluateJavaScript("document.execCommand('\(e.keyCode == 51 ? "delete" : "selectAll")')")
      } else if e.type == .keyDown, let c = e.characters, let j = try? JSONSerialization.data(withJSONObject: [c]) { web.evaluateJavaScript("document.execCommand('insertText',false,\(String(data: j, encoding: .utf8)!)[0])") }
      return
    }
    if e.type == .keyDown { win.firstResponder?.keyDown(with: e) } else { win.firstResponder?.keyUp(with: e) }
  }
}
final class Delegate: NSObject, NSApplicationDelegate, WKNavigationDelegate {
  func applicationDidFinishLaunching(_: Notification) {
    page = Page(frame: size)
    let holder = Page(frame: size)
    holder.addSubview(page)
    if mode == "boxes" {
      for (i, n) in names.enumerated() {
        let y = 30 + CGFloat(i) * 110
        // A heading of a form: one click selects it whole, so the next key replaces it.
        let h = text(n, y, 24, "Heading"); h.selects = true; headings.append(h)
        answers.append(text("", y + 30, 44, "Answer"))
      }
    } else if mode == "doc" {
      document = text(names.map { $0 + "\n\n\n" }.joined(), 20, 580, "Document")
      document.font = .systemFont(ofSize: 18)
    } else {
      web = Web(frame: size)
      web.navigationDelegate = self
      let body = names.enumerated().map { i, n in "<h3 contenteditable style='position:absolute;margin:0;left:30px;top:\(30 + i * 110)px;width:540px;height:24px;font:18px sans-serif'>\(n)</h3><div contenteditable role=textbox aria-label=Answer style='position:absolute;left:30px;top:\(60 + i * 110)px;width:540px;height:44px;border:1px solid #999;font:18px sans-serif'></div>" }.joined()
      web.loadHTMLString("<title>Form</title><body style='margin:0'><div id=p style='position:absolute;top:0'>\(body)</div><script>let m=0;addEventListener('mouseup',e=>{const h=e.target.closest('h3');if(h)getSelection().selectAllChildren(h);if(!m){m=1;setTimeout(()=>p.style.top='\(Int(shift))px')}})</script>", baseURL: nil)
      page.addSubview(web)
    }
    win = Parked(contentRect: size.offsetBy(dx: left, dy: 200), styleMask: [.borderless], backing: .buffered, defer: false)
    win.isReleasedWhenClosed = false
    win.title = "Form"; win.contentView = holder
    win.orderBack(nil); win.setFrameOrigin(NSPoint(x: left, y: 200))
    NSApp.setAccessibilityMainWindow(win); NSApp.setAccessibilityFocusedWindow(win)
    if mode != "web" { ready() }
    Thread { while let l = readLine() { DispatchQueue.main.async { command(l) } }; exit(0) }.start()
  }
  func webView(_: WKWebView, didFinish _: WKNavigation!) {
    win.makeFirstResponder(web)
    // The page only takes keys in a window it thinks has the keyboard.
    NotificationCenter.default.post(name: NSWindow.didBecomeKeyNotification, object: win)
    ready()
  }
  func ready() {
    // Where the middle of each answer is now, as a picture would show it.
    var spots: [[CGFloat]] = []
    let f = cg(win.frame)
    for i in names.indices {
      if mode == "doc" {
        let n = document.string as NSString, at = n.range(of: names[i]).upperBound + 1
        let r = document.firstRect(forCharacterRange: NSRange(location: at, length: 0), actualRange: nil)
        let c = cg(r); spots.append([f[0] + 200, c[1] + c[3] / 2])
      } else { spots.append([f[0] + 200, f[1] + 82 + CGFloat(i) * 110]) }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { say(["event": "ready", "pid": Int(getpid()), "spots": spots]) }
  }
}
func command(_ l: String) {
  if l.hasPrefix("correct ") { let w = l.split(separator: " "); Text.corrects = (String(w[1]), String(w[2])); return }
  if l == "hint" { answers[0].hint = "Write your answer"; return }
  guard l == "state" else { return }
  if mode == "boxes" { say(["event": "state", "headings": headings.map(\.string), "answers": answers.map(\.string), "log": log]) }
  else if mode == "doc" { say(["event": "state", "text": document.string, "log": log]) }
  else {
    web.evaluateJavaScript("[[...document.querySelectorAll('h3')].map(e=>e.innerText),[...document.querySelectorAll('div[role=textbox]')].map(e=>e.innerText),[document.hasFocus()+' '+document.activeElement.tagName+' '+getSelection().anchorNode?.nodeName+' m='+m+' '+document.execCommand('insertText',false,'')]]") { r, _ in
      let a = r as? [[String]] ?? [[], []]
      say(["event": "state", "headings": a[0], "answers": a[1], "page": a.last!, "log": log])
    }
  }
}
let app = App.shared
app.setActivationPolicy(.accessory)
let delegate = Delegate()
app.delegate = delegate
app.run()
