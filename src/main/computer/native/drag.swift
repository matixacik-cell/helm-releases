import AppKit
import CoreGraphics

private typealias Aim = (id: CGWindowID, origin: CGPoint)

// Check a local crop without writing a file or exposing the picture to a model.
private func pixels(_ rect: CGRect, _ pid: pid_t, _ id: CGWindowID, _ job: Job) throws -> Picture {
  var picture: Picture?
  _ = try takeShot(["app": String(pid), "max": 2048], job: job, sample: { image, frame in
    let x = CGFloat(image.width) / frame.width, y = CGFloat(image.height) / frame.height
    let crop = CGRect(x: (rect.minX - frame.minX) * x, y: (rect.minY - frame.minY) * y,
                      width: rect.width * x, height: rect.height * y)
    guard let part = image.cropping(to: crop) else { throw HelperError("Cannot see the drawing area.") }
    picture = try Picture(part)
  }, exactWindow: id)
  guard let picture else { throw HelperError("Cannot see the drawing area.") }
  return picture
}

private func strokeArea(_ points: [CGPoint], in frame: CGRect) -> CGRect {
  let x = points.map(\.x), y = points.map(\.y)
  let left = x.min()!, top = y.min()!
  return CGRect(x: left, y: top, width: x.max()! - left, height: y.max()! - top)
    .insetBy(dx: -24, dy: -24).intersection(frame)
}

private func pixelsChanged(_ before: Picture, _ after: Picture) -> Bool? {
  guard before.width == after.width, before.height == after.height else { return nil }
  return zip(before.bytes, after.bytes).contains { abs(Int($0) - Int($1)) > 12 }
}
/// Is this box really the sheet to draw on? If it is a colour field or a tool and a plain sheet lies elsewhere in the
/// same window, that sheet.
func paper(_ req: [String: Any], job: Job) throws -> [String: Any] {
  guard let box = (req["frame"] as? [Any])?.compactMap({ num($0) }), box.count == 4 else { throw HelperError("paper needs a frame.") }
  let pid = try findApp(req["app"] as? String).pid
  let asked = CGRect(x: box[0], y: box[1], width: box[2], height: box[3])
  guard let window = windowOf(pid: pid, at: CGPoint(x: asked.midX, y: asked.midY)) else { throw HelperError("The canvas is outside the target window.") }
  var result = asked
  _ = try takeShot(["app": String(pid), "max": 1152], job: job, sample: { image, frame in
    let x = CGFloat(image.width) / frame.width, y = CGFloat(image.height) / frame.height
    let seen = Paper(try Picture(image))
    if seen.plain(CGRect(x: (asked.minX - frame.minX) * x, y: (asked.minY - frame.minY) * y, width: asked.width * x, height: asked.height * y)) >= 0.3 { return }
    guard let sheet = seen.find(least: CGSize(width: 160 * x, height: 120 * y)) else { return }
    let there = CGRect(x: frame.minX + sheet.minX / x, y: frame.minY + sheet.minY / y, width: sheet.width / x, height: sheet.height / y)
    let shared = there.intersection(asked)
    if there.width * there.height >= 0.8 * asked.width * asked.height,
       shared.isNull || shared.width * shared.height < 0.5 * asked.width * asked.height { result = there }
  }, exactWindow: window.id)
  return ["frame": [result.minX, result.minY, result.width, result.height], "moved": result != asked]
}

// The normal per-app tap still handles pause and resume. During a drag, also
// release for motion or input outside the target. Keep only a stop bit, never
// key codes, locations or other apps' identities. Do not swallow any events.
private final class DragStop {
  private let lock = NSLock()
  private var stop = false
  var stopped: Bool { lock.withLock { stop } }
  func interrupt() { lock.withLock { stop = true } }

  func install() throws -> CFMachPort {
    let events: [CGEventType] = [.mouseMoved, .leftMouseDown, .rightMouseDown, .otherMouseDown,
      .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .scrollWheel, .keyDown, .flagsChanged]
    let mask = events.reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
    guard let port = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .tailAppendEventTap, options: .defaultTap,
      eventsOfInterest: mask, callback: { _, _, event, context in
        if let context, event.getIntegerValueField(.eventSourceUserData) != MARK,
          event.getIntegerValueField(.eventSourceUnixProcessID) != Int64(getpid()) {
          Unmanaged<DragStop>.fromOpaque(context).takeUnretainedValue().interrupt()
        }
        return Unmanaged.passUnretained(event)
      }, userInfo: Unmanaged.passUnretained(self).toOpaque()),
      let source = CFMachPortCreateRunLoopSource(nil, port, 0)
    else { throw HelperError("Cannot check for your input. No drag was started.") }
    CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
    CGEvent.tapEnable(tap: port, enable: true)
    return port
  }
}

private let frameMs = 18.0
private func sharp(_ a: CGPoint, _ b: CGPoint, _ c: CGPoint) -> Bool {
  let u = CGPoint(x: b.x - a.x, y: b.y - a.y), v = CGPoint(x: c.x - b.x, y: c.y - b.y)
  let d = hypot(u.x, u.y) * hypot(v.x, v.y)
  return d > 0 && (u.x * v.x + u.y * v.y) / d < 0.75
}

// Work against absolute deadlines. Per-event sleeps accumulate scheduler
// latency and make a many-stroke drawing take seconds longer than requested.
private func sendStrokes(_ strokes: [[CGPoint]], pid: pid_t, window: Aim, button: CGMouseButton = .left,
                         flags: CGEventFlags = [], hold: Double = 0, duration: Double? = nil,
                         warp: Bool = false, pen: Double? = nil, interrupted: () -> Bool) -> Int {
  let right = button == .right
  func post(_ type: CGEventType, _ p: CGPoint) {
    let flags = flags.union(.maskNonCoalesced)
    let clicks: Int64 = type == .mouseMoved ? 0 : 1
    if warp {
      let event = mouseEvent(type, at: p, button: button, clicks: clicks, number: mouseEventNumber)
      event?.flags = flags
      event?.post(tap: .cghidEventTap)
    } else {
      postToApp(type, at: p, button: button, clicks: clicks, number: mouseEventNumber, pid: pid, window: window, flags: flags)
    }
  }
  func wait(_ deadline: Double) -> Bool {
    while !interrupted() {
      let left = deadline - uptimeMs()
      if left <= 0 { return true }
      Thread.sleep(forTimeInterval: min(left, 2) / 1000)
    }
    return false
  }
  for (i, path) in strokes.enumerated() {
    guard !interrupted() else { return i }
    let edges = zip(path, path.dropFirst())
    let lengths = edges.map { hypot($1.x - $0.x, $1.y - $0.y) }
    let length = lengths.reduce(0, +)
    // A pen needs time for its length: a page reads the pointer once per frame, so a long line squeezed into a few
    // frames arrives with its corners cut off. `pen` squeezes a long drawing as a whole instead.
    let natural = min(1200, max(60, length * 0.4))
    let ms = pen.map { max(60, natural * $0, min(1200, duration ?? 0)) } ?? min(1200, max(60, duration ?? natural))
    mouseEventNumber += 1
    var last = path[0]
    post(.mouseMoved, last)
    guard wait(uptimeMs() + 2) else { return i }
    post(right ? .rightMouseDown : .leftMouseDown, last)
    defer { post(right ? .rightMouseUp : .leftMouseUp, last) }
    let start = uptimeMs() + (pen == nil ? hold : max(hold, frameMs))
    guard wait(start) else { return i }
    var elapsed = 0.0
    for (j, edge) in edges.enumerated() {
      let (a, b) = edge
      let span = length == 0 ? ms / Double(lengths.count) : ms * lengths[j] / length
      let count = max(1, Int(ceil(max(lengths[j] / 6, span * 0.12))))
      for k in 1...count {
        let t = Double(k) / Double(count)
        guard wait(start + elapsed + t * span) else { return i }
        last = CGPoint(x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y))
        post(right ? .rightMouseDragged : .leftMouseDragged, last)
      }
      elapsed += span
      // Rest one frame on a sharp corner and at the end, so the page sees that very point.
      if pen != nil, j == path.count - 2 || sharp(a, b, path[j + 2]) {
        elapsed += frameMs
        guard wait(start + elapsed) else { return i }
      }
    }
  }
  return strokes.count
}

func drag(_ a: [String: Any], app: AppRef, job: Job) throws -> String {
  guard let raw = a["strokes"] as? [[Any]], !raw.isEmpty else { throw HelperError("Drag needs at least one stroke.") }
  guard raw.count <= 400 else { throw HelperError("Use at most 400 strokes.") }
  guard raw.reduce(0, { $0 + $1.count }) <= 20000 else { throw HelperError("Use at most 20,000 points.") }
  let paths: [[CGPoint]] = try raw.map { stroke in
    guard stroke.count >= 2 else { throw HelperError("Each stroke needs at least two points.") }
    return try stroke.map { value in
      if let pair = value as? [Double], pair.count == 2 { return CGPoint(x: pair[0], y: pair[1]) }
      if let obj = value as? [String: Any], let p = point(obj) { return p }
      throw HelperError("Each point needs x and y.")
    }
  }
  let name = a["button"] as? String ?? "left"
  guard ["left", "right"].contains(name) else { throw HelperError("Use the left or right button.") }
  let mods = (a["modifiers"] as? [String])?.joined(separator: "+") ?? a["modifiers"] as? String ?? ""
  let flags = try parseCombo(mods + "+enter").1
  let first = paths[0][0], pid = app.pid
  try activate(pid, job: job)
  _ = try makeKey(axWindow(at: first, pid: pid), job: job)
  try waitForHands(job)
  guard let window = windowOf(pid: pid, at: first), let frame = windowFrame(window.id),
    paths.joined().allSatisfy({ frame.contains($0) }) else { throw HelperError("A point is outside the target window.") }
  var area: CGRect?
  if let box = a["verify"] as? [Double], box.count == 4 {
    let rect = CGRect(x: box[0], y: box[1], width: box[2], height: box[3])
    guard frame.contains(rect), !rect.isEmpty else { throw HelperError("The canvas is outside the target window.") }
    let crop = strokeArea(paths.flatMap { $0 }, in: rect)
    guard !crop.isNull, !crop.isEmpty else { throw HelperError("The strokes are outside the canvas.") }
    area = crop
  }
  // A plain drag between two spots: only look whether anything changed along the way.
  let look = area == nil && a["look"] as? Bool == true
  if look {
    area = strokeArea(paths.flatMap { $0 }, in: frame)
  }
  let stop = DragStop()
  let tap = try DispatchQueue.main.sync { try stop.install() }
  defer { DispatchQueue.main.sync { CFMachPortInvalidate(tap) }; withExtendedLifetime(stop) {} }
  let before = look ? try? pixels(area!, pid, window.id, job) : try area.map { try pixels($0, pid, window.id, job) }
  // Browser canvases may read the global button state even for trusted PID
  // events. Only Helm's retry after a blank crop may move the pointer to draw.
  let usePointer = a["retry"] as? Bool == true || (area == nil || look) && needsRealMouse(pid, asked: false)
  let warp = usePointer && env["HELM_COMPUTER_NO_WARP"] != "1"
  let start = uptimeMs()
  var count = 0, firstInk: Double?, changed: Bool?
  let draws = area != nil && !look
  // The whole drawing stays under about eight seconds, whatever its length.
  let natural = paths.reduce(0.0) { $0 + min(1200, max(60, zip($1, $1.dropFirst()).reduce(0) { $0 + hypot($1.1.x - $1.0.x, $1.1.y - $1.0.y) } * 0.4)) }
  let pen = draws || a["pen"] as? Bool == true ? min(1, 8000 / max(1, natural)) : nil
  func ink(_ strokes: ArraySlice<[CGPoint]>) -> Double? {
    guard let area, let before, let after = try? pixels(area, pid, window.id, job),
      before.width == after.width, before.height == after.height else { return nil }
    let x = CGFloat(before.width) / area.width, y = CGFloat(before.height) / area.height
    changed = changed == true || pixelsChanged(before, after) == true
    let found = strokes.map { path in
      inked(before, after, path.map { CGPoint(x: ($0.x - area.minX) * x, y: ($0.y - area.minY) * y) }, reach: 4 * x)
    }
    return found.reduce(0, +) / Double(max(1, found.count))
  }
  func part(_ strokes: ArraySlice<[CGPoint]>) -> Int {
    sendStrokes(Array(strokes), pid: pid, window: window, button: name == "right" ? .right : .left,
      flags: flags, hold: min(1200, max(0, num(a["hold_ms"]) ?? 0)), duration: num(a["ms"]), warp: warp, pen: pen,
      interrupted: { stop.stopped || job.aborted })
  }
  func send() {
    guard draws else { count = part(paths[...]); return }
    // The first stroke is the test. Without a line on the sheet the rest would be wasted.
    count = part(paths[..<1])
    guard count == 1 else { return }
    for delay in [40, 120] {
      usleep(UInt32(delay * 1000))
      if let coverage = ink(paths[..<1]) { firstInk = max(firstInk ?? 0, coverage) }
      if (firstInk ?? 0) >= 0.5 { break }
    }
    if (firstInk ?? 0) >= 0.5 { count += part(paths[1...]) }
  }
  if warp {
    func uncovered(_ p: CGPoint) -> Bool {
      processAt(p) == pid && windowOf(pid: pid, at: p)?.id == window.id
    }
    for path in paths {
      if stop.stopped || job.aborted { break }
      guard uncovered(path[0]), uncovered(path.last!) else { throw HelperError("Another window covers the drag.") }
    }
    try job.check()
    if !stop.stopped { try withPointerAt(first, send) }
  } else { send() }
  let delivery = warp ? "warp" : "pid"
  let ms = Int(uptimeMs() - start)
  var report: [String: Any] = ["done": count, "delivery": delivery, "ms": ms,
    "interrupted": stop.stopped || job.aborted || count == 0]
  if draws {
    report["changed"] = changed
    report["ink"] = firstInk
    if count == paths.count, paths.count > 1 {
      try job.sleep(ms: 40)
      if let coverage = ink(paths[...]) { report["ink"] = coverage }
    }
  } else if look, count == paths.count, let area, let before {
    try job.sleep(ms: 120)
    if let after = try? pixels(area, pid, window.id, job) {
      report["changed"] = pixelsChanged(before, after)
    }
  }
  job.drags.append(report)
  return "\(count) strokes via \(delivery) in \(ms) ms."
}

// Receiver-side proof only. No AX, activation, screen capture or global events.
private final class DragCanvas: NSView {
  override var isFlipped: Bool { true }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  var events: [[String: Any]] = []
  func record(_ kind: String, _ event: NSEvent) {
    let p = convert(event.locationInWindow, from: nil)
    events.append(["kind": kind, "point": [p.x, p.y], "number": event.eventNumber])
  }
  override func mouseDown(with event: NSEvent) { record("down", event) }
  override func mouseDragged(with event: NSEvent) { record("drag", event) }
  override func mouseUp(with event: NSEvent) { record("up", event) }
}

func dragFixture() -> Never {
  let start = uptimeMs()
  DispatchQueue.global().asyncAfter(deadline: .now() + 1.8) {
    writeLine(["ok": false, "error": "Off-screen receiver timed out."])
    exit(1)
  }
  let app = NSApplication.shared
  app.setActivationPolicy(.prohibited)
  app.finishLaunching()
  NSEvent.isMouseCoalescingEnabled = false
  let left = (NSScreen.screens.map { $0.frame.minX }.min() ?? 0) - 2000
  let rect = CGRect(x: left, y: 0, width: 240, height: 160)
  let win = NSWindow(contentRect: rect, styleMask: [.borderless], backing: .buffered, defer: false)
  let canvas = DragCanvas(frame: CGRect(origin: .zero, size: rect.size))
  win.contentView = canvas
  win.setFrameOrigin(rect.origin)
  guard !NSScreen.screens.contains(where: { $0.frame.intersects(win.frame) }) else { exit(1) }
  win.orderBack(nil)
  let origin = CGPoint(x: win.frame.minX, y: (NSScreen.screens.first?.frame.height ?? 0) - win.frame.maxY)
  let target: Aim = (CGWindowID(win.windowNumber), origin)
  let paths = [[CGPoint(x: 20, y: 30), CGPoint(x: 80, y: 30)], [CGPoint(x: 100, y: 60), CGPoint(x: 100, y: 120)]]
  let strokes = paths.map { $0.map { CGPoint(x: $0.x + origin.x, y: $0.y + origin.y) } }
  // Drain first-show work before measuring the receiver. AppKit can block
  // on first display and coalesce the first several dragged events.
  win.displayIfNeeded()
  let ready = uptimeMs() + 160
  while uptimeMs() < ready {
    if let event = app.nextEvent(matching: .any, until: Date(timeIntervalSinceNow: 0.005), inMode: .default, dequeue: true) {
      app.sendEvent(event)
    }
  }
  let home = CGEvent(source: nil)?.location
  var moved = false
  DispatchQueue.global(qos: .userInteractive).async {
    _ = sendStrokes(strokes, pid: getpid(), window: target, duration: 80, interrupted: { false })
  }
  while uptimeMs() - start < 1450 {
    if let event = app.nextEvent(matching: .any, until: Date(timeIntervalSinceNow: 0.002), inMode: .default, dequeue: true) {
      app.sendEvent(event)
    }
    if CGEvent(source: nil)?.location != home { moved = true }
    if canvas.events.filter({ $0["kind"] as? String == "up" }).count == 2 { break }
  }
  let events = canvas.events
  var ok = events.count == 24 && home != nil && !moved
  for (i, event) in events.enumerated() {
    let j = i % 12
    let d = CGFloat(min(10, j) * 6)
    let expected: [CGFloat] = i < 12 ? [20 + d, 30] : [100, 60 + d]
    ok = ok && event["point"] as? [CGFloat] == expected &&
      event["kind"] as? String == (j == 0 ? "down" : j == 11 ? "up" : "drag") &&
      event["number"] as? Int == i / 12 + 1
  }
  writeLine(["ok": ok, "events": events, "first": events.first?["point"] ?? NSNull(),
    "last": events.last?["point"] ?? NSNull(), "pointerMoved": moved, "ms": msValue(uptimeMs() - start)])
  exit(ok ? 0 : 1)
}

// Live uses only events addressed to the verified process. No pointer
// fallback or retry. A detached tab can leave its window,
// but never land on another app's control.
func liveDrag(_ req: [String: Any], job: Job) throws -> [String: Any] {
  try requireAX()
  guard let name = req["app"] as? String, let pid = pid_t(name), pid > 0,
    let a = req["from"] as? [String: Any], let start = point(a),
    let b = req["to"] as? [String: Any], let end = point(b),
    let source = req["source"] as? String, let destination = req["destination"] as? String
    else { throw HelperError("Missing drag targets.") }
  let ref = try findApp(name)
  try waitForHands(job)
  guard ref.alive, frontPid() == pid, let window = windowOf(pid: pid, at: start),
    let frame = windowFrame(window.id), frame.contains(start) else { throw HelperError("The drag window changed.") }
  func hit(_ p: CGPoint) throws -> AXUIElement {
    var el: AXUIElement?
    guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &el) == .success,
      let el else { throw HelperError("Accessibility couldn’t verify the drop area.") }
    return el
  }
  func confirm(_ p: CGPoint, _ id: String) throws -> AXUIElement {
    let saved = try element(id)
    let actual = try hit(p)
    guard saved.pid == pid, CFEqual(actual, saved.el), let attrs = readAttrs(actual),
      !isSecure(attrs), attrs.enabled else { throw HelperError("A drag target changed.") }
    return actual
  }
  let first = try confirm(start, source)
  if req["detach"] as? Bool == true {
    let dest = try hit(end)
    guard !frame.contains(end), let attrs = readAttrs(first), attrs.role == "AXTab" || attrs.subrole == "AXTabButton",
      let drop = readAttrs(dest), ["AXDesktop", "AXScrollArea", "AXGroup"].contains(drop.role),
      labelOf(drop) == nil else { throw HelperError("There isn’t a clear spot for the tab.") }
  } else {
    guard frame.contains(end), windowOf(pid: pid, at: end)?.id == window.id else { throw HelperError("The drop is outside this window.") }
    _ = try confirm(end, destination)
  }
  let stop = DragStop()
  let tap = try DispatchQueue.main.sync { try stop.install() }
  defer { DispatchQueue.main.sync { CFMachPortInvalidate(tap) }; withExtendedLifetime(stop) {} }
  let area = req["verifyCanvas"] as? Bool == true && req["detach"] as? Bool != true
    ? strokeArea([start, end], in: frame) : nil
  let before = area.flatMap { try? pixels($0, pid, window.id, job) }
  try job.check()
  guard !stop.stopped, frontPid() == pid, windowFrame(window.id) == frame else {
    throw HelperError("The drag window changed.")
  }
  if area != nil {
    _ = try confirm(start, source)
    _ = try confirm(end, destination)
  }
  let count = sendStrokes([[start,end]], pid: pid, window: window, hold: 20, duration: 160,
    interrupted: { stop.stopped || job.aborted })
  try job.sleep(ms: 45)
  var result: [String: Any] = ["done": count, "interrupted": count != 1 || stop.stopped]
  if count == 1, !stop.stopped, let area, let before {
    for delay in [0.0, 100.0] {
      try job.sleep(ms: delay)
      guard !stop.stopped, frontPid() == pid, windowFrame(window.id) == frame else {
        result.removeValue(forKey: "pixelsChanged")
        if stop.stopped { result["interrupted"] = true }
        break
      }
      if let after = try? pixels(area, pid, window.id, job), let changed = pixelsChanged(before, after) {
        result["pixelsChanged"] = changed
        if changed { break }
      }
    }
  }
  return result
}
