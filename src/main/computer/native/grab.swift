import AppKit
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

// Pictures he asked for on this call: cut out, held under a short name, put somewhere. They live in this process only.
// No file unless he asks to save one, and no model gets them from here.

private final class Shelf {
  private let lock = NSLock()
  private var items: [(name: String, image: CGImage, scale: CGFloat)] = []
  func put(_ name: String, _ image: CGImage, _ scale: CGFloat) {
    lock.withLock {
      items.removeAll { $0.name == name }
      items.append((name, image, scale))
      if items.count > 8 { items.removeFirst() }
    }
  }
  func get(_ name: String) throws -> (image: CGImage, scale: CGFloat) {
    guard let item = lock.withLock({ items.first { $0.name == name } }) else { throw HelperError("NOT_HELD") }
    return (item.image, item.scale)
  }
  func drop(_ name: String?) -> Int {
    lock.withLock {
      if let name { items.removeAll { $0.name == name } } else { items = [] }
      return items.count
    }
  }
}
private let shelf = Shelf()

func encoded(_ image: CGImage, scale: CGFloat = 1, as type: UTType = .png) throws -> Data {
  let data = NSMutableData()
  guard let out = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil) else { throw HelperError("Could not keep the picture.") }
  // 144 dpi for a Retina picture: pasted into a document it has the size it had on the screen.
  CGImageDestinationAddImage(out, image, [kCGImagePropertyDPIWidth: 72 * scale, kCGImagePropertyDPIHeight: 72 * scale,
    kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
  guard CGImageDestinationFinalize(out) else { throw HelperError("Could not keep the picture.") }
  return data as Data
}

/// A rectangle of the screen, in pixels of a picture of `frame`.
func cut(_ image: CGImage, _ frame: CGRect, _ rect: CGRect?) throws -> CGImage {
  guard let rect else { return image }
  let x = CGFloat(image.width) / frame.width, y = CGFloat(image.height) / frame.height
  let seen = rect.intersection(frame)
  guard !seen.isNull, seen.width >= 8, seen.height >= 8,
    let part = image.cropping(to: CGRect(x: (seen.minX - frame.minX) * x, y: (seen.minY - frame.minY) * y,
      width: seen.width * x, height: seen.height * y).integral) else { throw HelperError("That part is not in view.") }
  return part
}

enum Secrets { case none, shown, unknown }

// Only what the look below needs, in one question: every element of a page is asked, also the ones out of view.
private let LOOK = [kAXRoleAttribute, kAXSubroleAttribute, kAXPositionAttribute, kAXSizeAttribute, kAXChildrenAttribute, "AXVisibleChildren"] as CFArray
private let WORDS: Set = ["AXStaticText", "AXTextField", "AXTextArea", "AXComboBox", "AXCell"]
private let CARD_LIKE = try! NSRegularExpression(pattern: "(?<!\\d)(?:[2-6]\\d{3}[ -]?\\d{4}[ -]?\\d{4}[ -]?\\d{4}|3\\d{3}[ -]?\\d{6}[ -]?\\d{5})(?!\\d)")
/// Written like a card and with the right check digit. Times and order numbers are long too.
func showsCard(_ text: String) -> Bool {
  let ns = text as NSString
  return CARD_LIKE.matches(in: text, range: NSRange(location: 0, length: ns.length)).contains { looksLikeCard(ns.substring(with: $0.range)) }
}
private enum Glance { case seen(Attrs), gone, silent }
private func glance(_ el: AXUIElement) -> Glance {
  var raw: CFArray?
  let err = AXUIElementCopyMultipleAttributeValues(el, LOOK, AXCopyMultipleAttributeOptions(rawValue: 0), &raw)
  if err == .invalidUIElement { return .gone }
  guard err == .success, let arr = raw as? [AnyObject], arr.count == 6 else { return .silent }
  // One answer of the six can be missing on its own. Without a role or the children nobody knows what is in there.
  for i in [0, 1, 4] where CFGetTypeID(arr[i]) == AXValueGetTypeID() {
    var e = AXError.success
    if AXValueGetValue(arr[i] as! AXValue, .axError, &e), e == .cannotComplete || e == .apiDisabled { return .silent }
  }
  var a = Attrs()
  a.role = cfString(arr[0]) ?? ""
  a.subrole = cfString(arr[1]) ?? ""
  if let p = cfPoint(arr[2]), let s = cfSize(arr[3]) { a.frame = CGRect(origin: p, size: s) }
  a.children = cfElements(arr[4]) ?? []
  a.visibleChildren = cfElements(arr[5])
  return .seen(a)
}

// Is there a password field in what the picture would show? Read from the windows themselves, whoever asks for it.
// Only what is in view is walked. A window that could not be read to its end in time stays unknown.
private struct Look {
  var secrets = Secrets.none
  var pages = 0
  var empty: [ElKey] = []
  /// Something in it did not answer. That is never the same as "no password there".
  var silent = false
  mutating func walk(_ window: AXUIElement, until deadline: Double, shown: (CGRect) -> Bool) {
    AXUIElementSetMessagingTimeout(window, 0.25)
    let view = cfPoint(attr(window, kAXPositionAttribute)).flatMap { p in cfSize(attr(window, kAXSizeAttribute)).map { CGRect(origin: p, size: $0) } }
    var next = [window], i = 0
    while i < next.count {
      if i >= 20_000 || uptimeMs() > deadline { secrets = .unknown; return }
      let el = next[i]
      i += 1
      let a: Attrs
      switch glance(el) {
      case .seen(let found): a = found
      case .gone: if i == 1 { silent = true }; continue
      case .silent: silent = true; continue
      }
      if let f = a.frame, f.width > 1, f.height > 1, let view, !f.intersects(view) { continue }
      if isSecure(a) {
        guard let f = a.frame, f.width > 0, f.height > 0, !shown(f) else { secrets = .shown; return }
        continue
      }
      // A whole card number he can read: the picture would carry it along.
      if WORDS.contains(a.role), let f = a.frame, let text = cfString(attr(el, kAXValueAttribute)), showsCard(text), shown(f) { secrets = .shown; return }
      let children = (a.visibleChildren ?? a.children).filter { CFGetTypeID($0) == AXUIElementGetTypeID() }
      if a.role == "AXWebArea" { pages += 1 }
      // A page inside an app is a bare group until it wakes.
      if children.isEmpty, ["AXWebArea", "AXGroup", "AXScrollArea"].contains(a.role), let f = a.frame, f.width >= 100, f.height >= 20 { empty.append(ElKey(el)) }
      for child in children { next.append(child as! AXUIElement) }
    }
  }
}

// Looked at twice and empty both times. It was asked then, so a page in it is awake by now.
private let emptyLock = NSLock()
private var stayedEmpty = Set<ElKey>()

/// One app's windows. A web page nobody read yet sleeps: it answers empty first and fills a moment later, so empty
/// means look again and never "no password here".
private func look(_ ref: AppRef, job: Job, until deadline: Double, only: ((AXUIElement) -> Bool)? = nil, shown: (CGRect) -> Bool) -> Secrets {
  func once() -> Look {
    var l = Look()
    let all = windows(of: ref.pid), named = only.map { all.filter($0) } ?? all
    // It has a window, or there would be nothing to take a picture of.
    if all.isEmpty { l.silent = true }
    for w in named.isEmpty ? all : named where l.secrets == .none { l.walk(w, until: deadline, shown: shown) }
    return l
  }
  let chromium = ref.chromium
  func asleep(_ l: Look) -> Bool { l.secrets == .none && (l.silent || chromium && l.pages == 0 || emptyLock.withLock { l.empty.contains { !stayedEmpty.contains($0) } }) }
  var l = once()
  guard asleep(l) else { return l.secrets }
  if chromium { _ = try? readWithTextMode(ref, req: ["max_nodes": 1500], job: job, remember: false, visible: true) }
  let end = min(deadline, uptimeMs() + (chromium || l.silent ? 700 : 450))
  let awake = (try? pollUntil(end, sleep: job.sleep) { l = once(); return !asleep(l) }) ?? false
  if awake, l.secrets == .none {
    // It fills from the top down.
    try? job.sleep(ms: 150)
    l = once()
  }
  emptyLock.withLock { if stayedEmpty.count > 2000 { stayedEmpty.removeAll() }; stayedEmpty.formUnion(l.empty) }
  if l.secrets == .none, l.silent { return .unknown }
  // A browser without any page to read: nobody can tell. An empty page that stays empty is empty.
  return l.secrets == .none && l.pages == 0 && chromiumBundle(ref.bundleId) ? .unknown : l.secrets
}

func passwordShown(_ req: [String: Any], job: Job) -> Secrets {
  let deadline = uptimeMs() + 1500
  if !(req["screen"] as? Bool ?? false) {
    guard let ref = try? findApp(req["app"] as? String) else { return .unknown }
    let query = (req["window"] as? String)?.lowercased()
    return look(ref, job: job, until: deadline, only: query.map { q in { title(of: $0).lowercased().contains(q) } }) { _ in true }
  }
  // The whole screen: only where that app's window is really the one on top.
  let list = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
  let stack: [(pid: pid_t, frame: CGRect)] = list.compactMap { w in
    guard (w[kCGWindowLayer as String] as? Int) == 0, num(w[kCGWindowAlpha as String]) != 0, let pid = w[kCGWindowOwnerPID as String] as? Int,
      let b = w[kCGWindowBounds as String] as? NSDictionary, let frame = CGRect(dictionaryRepresentation: b) else { return nil }
    return (pid_t(pid), frame)
  }
  // A window that lies all the way under another one is not in the picture.
  let inView = stack.enumerated().filter { i, w in !stack[..<i].contains { $0.frame.contains(w.frame) } }.map(\.element.pid)
  let pids = Array(Set(inView).subtracting([getpid()]))
  let lock = NSLock()
  var found = Secrets.none
  DispatchQueue.concurrentPerform(iterations: pids.count) { i in
    guard let ref = try? findApp(String(pids[i])) else { lock.withLock { if found == .none { found = .unknown } }; return }
    let hit = look(ref, job: job, until: deadline) { f in stack.first { $0.frame.contains(CGPoint(x: f.midX, y: f.midY)) }?.pid == pids[i] }
    if hit != .none { lock.withLock { if found != .shown { found = hit } } }
  }
  return found
}

func grab(_ req: [String: Any], job: Job) throws -> [String: Any] {
  guard let name = req["name"] as? String, !name.isEmpty else { throw HelperError("grab needs a name.") }
  let start = uptimeMs()
  var rect: CGRect?
  if let box = (req["rect"] as? [Any])?.compactMap({ num($0) }) {
    guard box.count == 4, box[2] > 0, box[3] > 0 else { throw HelperError("rect needs x, y, width and height.") }
    rect = CGRect(x: box[0], y: box[1], width: box[2], height: box[3])
  }
  // While the picture is being taken, so it costs no time of its own.
  let looked = DispatchGroup()
  var secrets = Secrets.unknown
  DispatchQueue.global(qos: .userInitiated).async(group: looked) { secrets = passwordShown(req, job: job) }
  defer { looked.wait() }
  var held: CGImage?, size = CGSize.zero, scale: CGFloat = 1
  _ = try takeShot(req, job: job, sample: { image, frame in
    // Its own copy: a crop keeps the whole screen in memory otherwise.
    let part = try cut(image, frame, rect)
    guard let ctx = CGContext(data: nil, width: part.width, height: part.height, bitsPerComponent: 8, bytesPerRow: 0,
      space: part.colorSpace ?? CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      ?? CGContext(data: nil, width: part.width, height: part.height, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { throw HelperError("Could not keep the picture.") }
    ctx.draw(part, in: CGRect(x: 0, y: 0, width: part.width, height: part.height))
    held = ctx.makeImage()
    scale = CGFloat(image.width) / frame.width
    size = CGSize(width: CGFloat(part.width) / scale, height: CGFloat(part.height) / scale)
  }, sharp: true)
  guard let held else { throw HelperError("The screenshot came back empty.") }
  looked.wait()
  if secrets != .none { throw HelperError(secrets == .shown ? "SECURE_IN_VIEW" : "SECURE_UNKNOWN") }
  try job.check()
  shelf.put(name, held, scale)
  return ["name": name, "width": Int(size.width.rounded()), "height": Int(size.height.rounded()), "pixels": [held.width, held.height], "ms": msValue(uptimeMs() - start)]
}

/// What is around an element, from itself out to its window: the card "the weather" belongs to is one of these.
func around(_ req: [String: Any]) throws -> [String: Any] {
  var cur: AXUIElement? = try element(req["element"] as? String ?? "").el
  var chain: [[String: Any]] = []
  while let c = cur, chain.count < 24 {
    let role = cfString(attr(c, kAXRoleAttribute)) ?? ""
    if role == "AXApplication" { break }
    if let p = cfPoint(attr(c, kAXPositionAttribute)), let s = cfSize(attr(c, kAXSizeAttribute)), s.width > 0, s.height > 0 {
      chain.append(["role": role, "frame": [p.x, p.y, s.width, s.height]])
    }
    if role == "AXWindow" { break }
    if let p = attr(c, kAXParentAttribute), CFGetTypeID(p) == AXUIElementGetTypeID() { cur = (p as! AXUIElement) } else { cur = nil }
  }
  return ["chain": chain]
}

// Hands the picture over only when an app really asks for it. That request is the proof that the paste was taken.
private final class Offer: NSObject, NSPasteboardItemDataProvider {
  private let lock = NSLock()
  private var first: Double?, last = 0.0
  let png: Data, tiff: Data?
  /// When the picture was read for the first and the last time.
  var read: (first: Double, last: Double)? { lock.withLock { first.map { ($0, last) } } }
  init(png: Data, tiff: Data?) { self.png = png; self.tiff = tiff }
  func pasteboard(_ board: NSPasteboard?, item: NSPasteboardItem, provideDataForType type: NSPasteboard.PasteboardType) {
    lock.withLock { last = uptimeMs(); if first == nil { first = last } }
    item.setData(type == .tiff ? tiff ?? png : png, forType: type)
  }
}

private func board() -> NSPasteboard {
  // Tests get their own clipboard, never his.
  if let name = env["HELM_COMPUTER_PASTEBOARD"] { return NSPasteboard(name: NSPasteboard.Name(name)) }
  return .general
}

private func saved(_ b: NSPasteboard) -> [NSPasteboardItem] {
  (b.pasteboardItems ?? []).map { old in
    let item = NSPasteboardItem()
    for type in old.types { if let data = old.data(forType: type) { item.setData(data, forType: type) } }
    return item
  }
}

func held(_ req: [String: Any], job: Job) throws -> [String: Any] {
  let op = req["op"] as? String ?? "", name = req["name"] as? String ?? ""
  if op == "drop" { return ["left": shelf.drop(name.isEmpty ? nil : name)] }
  // Only the look for password fields, without a picture (e2e:pointer proves it on its own private app).
  if op == "private" {
    let start = uptimeMs(), seen = passwordShown(req, job: job)
    return ["secrets": seen == .shown ? "shown" : seen == .none ? "none" : "unknown", "ms": msValue(uptimeMs() - start)]
  }
  // For e2e:pointer only: a made-up picture to paste, so nothing on the screen is captured, and what `paste` would count.
  if env["HELM_COMPUTER_NO_ACTIVATE"] == "1" {
    if op == "sample" { shelf.put(name, madeUp(), 2); return ["name": name] }
    if op == "count" {
      guard let window = windows(of: try findApp(req["app"] as? String).pid).first else { throw HelperError("No window.") }
      let c = Sight(around: window)
      return ["pictures": c.pictures, "height": Double(c.height)]
    }
  }
  let (image, scale) = try shelf.get(name)
  switch op {
  case "show":
    // Small enough for the overlay window, sharp at the size it is shown.
    let most = CGFloat(max(64, min(2560, num(req["max"]) ?? 1600)))
    let k = min(1, most / CGFloat(max(image.width, image.height)))
    let w = max(1, Int(CGFloat(image.width) * k)), h = max(1, Int(CGFloat(image.height) * k))
    guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { throw HelperError("Could not show the picture.") }
    ctx.interpolationQuality = .high
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    guard let small = ctx.makeImage() else { throw HelperError("Could not show the picture.") }
    return ["png": try encoded(small).base64EncodedString(), "width": w, "height": h]
  case "save":
    guard let path = req["path"] as? String, path.hasPrefix("/"), path.lowercased().hasSuffix(".png") else { throw HelperError("save needs a full path ending in .png") }
    // Never over something that is there already.
    let url = URL(fileURLWithPath: path)
    do { try encoded(image, scale: scale).write(to: url, options: .withoutOverwriting) }
    catch { throw HelperError(FileManager.default.fileExists(atPath: path) ? "That file exists already." : "Could not save the picture there.") }
    return ["path": path]
  case "copy":
    let png = try encoded(image, scale: scale)
    let ok = DispatchQueue.main.sync { () -> Bool in
      let b = board()
      b.clearContents()
      return b.setData(png, forType: .png)
    }
    guard ok else { throw HelperError("Could not copy the picture.") }
    return ["copied": true]
  case "paste":
    return try paste(image, scale, req, job: job)
  default: throw HelperError("Unknown use of a held picture.")
  }
}

private func parent(_ el: AXUIElement) -> AXUIElement? {
  attr(el, kAXParentAttribute).flatMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? ($0 as! AXUIElement) : nil }
}

/// The pictures in and next to a field. Chat apps keep a pasted picture in a row above the words, so the box around
/// the field counts too, but never the whole window: a picture somebody else sends must not look like his.
private struct Sight {
  var pictures = 0, height: CGFloat = 0
  init(around field: AXUIElement) {
    func size(_ el: AXUIElement) -> CGSize { cfSize(attr(el, kAXSizeAttribute)) ?? .zero }
    let own = size(field)
    height = own.height
    var top = field, up = parent(field), steps = 0
    while let el = up, steps < 5 {
      let role = cfString(attr(el, kAXRoleAttribute)) ?? "", s = size(el)
      if ["AXWindow", "AXSheet", "AXWebArea", "AXApplication", "AXSplitGroup", ""].contains(role) || s.height > max(own.height * 1.5, own.height + 260) { break }
      top = el
      up = parent(el)
      steps += 1
    }
    let end = uptimeMs() + 250
    var next = [top], i = 0
    while i < next.count, i < 1500, uptimeMs() < end {
      let el = next[i]
      i += 1
      let role = cfString(attr(el, kAXRoleAttribute)) ?? ""
      if role == "AXImage" { pictures += 1 }
      if cfString(attr(el, kAXSubroleAttribute)) == "AXSecureTextField" { continue }
      // A picture between the words of a document is one character of its text. Counted here, never handed on.
      if role == "AXTextArea" || role == "AXTextField", let text = cfString(attr(el, kAXValueAttribute)) {
        pictures += text.unicodeScalars.reduce(0) { $0 + ($1 == "\u{FFFC}" ? 1 : 0) }
      }
      next += cfElements(attr(el, kAXChildrenAttribute)) ?? []
    }
  }
  func more(than before: Sight) -> Bool { pictures > before.pictures || height > before.height + 16 }
}

private func paste(_ image: CGImage, _ scale: CGFloat, _ req: [String: Any], job: Job) throws -> [String: Any] {
  let start = uptimeMs()
  let app = try findApp(req["app"] as? String)
  let fixture = env["HELM_COMPUTER_NO_ACTIVATE"] == "1" ? app.pid : nil
  let wanted = try (req["field"] as? String).map { try element($0).el }
  func focused() -> AXUIElement? {
    guard fixture != nil else { return focusedElement(app.pid)?.0 }
    // A test only ever looks at its own app, never at what he is writing in.
    return cfElements(attr(appElement(app.pid), kAXFocusedUIElementAttribute).map { [$0] as CFArray })?.first
  }
  func within(_ el: AXUIElement, _ outer: AXUIElement) -> Bool {
    var cur: AXUIElement? = el, steps = 0
    while let c = cur, steps < 30 { if CFEqual(c, outer) { return true }; cur = parent(c); steps += 1 }
    return false
  }
  /// Where he is writing: never a password, never a search, and the field that was asked for when one was.
  func place() throws -> AXUIElement {
    guard let el = focused(), let a = readAttrs(el), !isSecure(a), a.subrole != "AXSearchField" else { throw HelperError("SECURE_FIELD") }
    guard let wanted else { return el }
    // The page writes in a box inside the one Helm was given, or Helm was given a line of the text.
    let text = ["AXTextArea", "AXTextField", "AXWebArea", "AXGroup"].contains(a.role)
    guard within(el, wanted) || (text && within(wanted, el)) else { throw HelperError("OTHER_FIELD") }
    return el
  }
  // A click a moment ago may still be moving the cursor.
  let settled = uptimeMs() + 300
  var field: AXUIElement?
  while field == nil {
    do { field = try place() } catch { if uptimeMs() >= settled { throw error }; try job.sleep(ms: 20) }
  }
  if fixture == nil { guard frontPid() == app.pid else { throw HelperError("NOT_IN_FRONT") } }
  try waitForHands(job)
  let before = Sight(around: field!)
  let r = try offer(image, scale, on: board(), job: job, seen: { Sight(around: field!).more(than: before) }) {
    // His hands may have been elsewhere meanwhile.
    _ = try place()
    if fixture == nil { guard frontPid() == app.pid else { throw HelperError("NOT_IN_FRONT") } }
    try pressKey(9, flags: .maskCommand, fixture: fixture, job: job)
  }
  return ["pasted": r.taken, "seen": r.seen, "ms": msValue(uptimeMs() - start)]
}

/// Puts the picture on the clipboard, presses paste, waits until it shows up, and puts his own clipboard back.
/// `taken` only says that somebody read it: a clipboard manager does that too. `seen` is the proof.
private func offer(_ image: CGImage, _ scale: CGFloat, on b: NSPasteboard, job: Job, wait: Double = 2500, show: Double = 2000,
                   seen: () -> Bool, press: () throws -> Void) throws -> (taken: Bool, seen: Bool) {
  func main<T>(_ f: () throws -> T) rethrows -> T { Thread.isMainThread ? try f() : try DispatchQueue.main.sync(execute: f) }
  let rep = NSBitmapImageRep(cgImage: image)
  let offer = Offer(png: try encoded(image, scale: scale), tiff: rep.tiffRepresentation)
  var before: [NSPasteboardItem] = [], mine = 0
  main {
    before = saved(b)
    b.clearContents()
    let item = NSPasteboardItem()
    item.setDataProvider(offer, forTypes: [.png, .tiff])
    // Clipboard managers leave these alone.
    item.setData(Data(), forType: NSPasteboard.PasteboardType("org.nspasteboard.TransientType"))
    item.setData(Data(), forType: NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType"))
    b.writeObjects([item])
    mine = b.changeCount
  }
  // His own clipboard comes back whatever happens, unless he copied something himself meanwhile.
  defer {
    main {
      if b.changeCount == mine {
        b.clearContents()
        if !before.isEmpty { b.writeObjects(before) }
      }
    }
  }
  try press()
  let pressed = uptimeMs()
  while true {
    guard let read = offer.read else {
      if uptimeMs() > pressed + wait { return (false, false) }
      try job.sleep(ms: 10)
      continue
    }
    // An app may read a second format after the first, a web editor a good while later. Until the picture is there,
    // his clipboard has to wait.
    if seen() {
      while let last = offer.read?.last, uptimeMs() < last + 180 { try job.sleep(ms: 10) }
      return (true, true)
    }
    if uptimeMs() > read.first + show { return (true, false) }
    try job.sleep(ms: 30)
  }
}

private func madeUp() -> CGImage {
  let ctx = CGContext(data: nil, width: 400, height: 200, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1)); ctx.fill(CGRect(x: 0, y: 0, width: 400, height: 200))
  ctx.setFillColor(CGColor(red: 1, green: 0, blue: 0, alpha: 1)); ctx.fill(CGRect(x: 200, y: 100, width: 200, height: 100)) // the top right
  return ctx.makeImage()!
}

// Made-up pictures and a clipboard of its own. No window, no capture, no keys, never his clipboard.
func grabFixture() -> Never {
  let job = Job(gen: currentGen())
  func fail(_ e: Error) -> String { (e as? HelperError)?.message ?? String(describing: e) }
  let picture = madeUp(), frame = CGRect(x: 1000, y: 50, width: 200, height: 100)
  var out: [String: Any] = ["ok": true]
  do {
    let part = try cut(picture, frame, CGRect(x: 1100, y: 50, width: 100, height: 50))
    let pixels = try Picture(part)
    out["part"] = [part.width, part.height]
    out["red"] = stride(from: 0, to: pixels.bytes.count, by: 4).allSatisfy { pixels.bytes[$0] > 200 && pixels.bytes[$0 + 1] < 60 }
    out["edge"] = try [cut(picture, frame, CGRect(x: 1180, y: 130, width: 90, height: 90))].map { [$0.width, $0.height] }[0]
    do { _ = try cut(picture, frame, CGRect(x: 0, y: 0, width: 90, height: 90)); out["outside"] = "cut" } catch { out["outside"] = fail(error) }
    for n in 1...9 { shelf.put("p\(n)", part, 2) }
    out["oldest"] = (try? shelf.get("p1")) == nil
    out["newest"] = (try? shelf.get("p9")) != nil
    let dpi = CGImageSourceCreateWithData(try encoded(part, scale: 2) as CFData, nil).flatMap { CGImageSourceCopyPropertiesAtIndex($0, 0, nil) as? [CFString: Any] }
    out["dpi"] = (num(dpi?[kCGImagePropertyDPIWidth]) ?? 0).rounded()
    let b = NSPasteboard.withUniqueName()
    defer { b.releaseGlobally() }
    b.clearContents(); b.setString("his own words", forType: .string)
    var got = 0
    out["taken"] = try offer(part, 2, on: b, job: job, seen: { true }) { got = b.data(forType: .png)?.count ?? 0 }.taken
    out["bytes"] = got
    out["after"] = b.string(forType: .string)
    out["ignored"] = try offer(part, 2, on: b, job: job, wait: 60, seen: { false }) {}.taken
    out["still"] = b.string(forType: .string)
    _ = try offer(part, 2, on: b, job: job, wait: 60, seen: { false }) { b.clearContents(); b.setString("copied meanwhile", forType: .string) }
    out["newer"] = b.string(forType: .string)
  } catch { out["ok"] = false; out["error"] = fail(error) }
  writeLine(out)
  exit(0)
}
