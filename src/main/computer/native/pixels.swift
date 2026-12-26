// Did a click do anything, in a window that has no text to read? The window is compared with itself, before and after,
// in memory. Only a word comes out: no picture, no file, no model. A change is a change on the screen and nothing more:
// it never says that something was sent, paid or deleted.
import AppKit
import CoreGraphics
import ScreenCaptureKit

/// The same window again, taken exactly as it was the first time, so that equal means equal.
struct WindowCamera {
  let window: CGWindowID, filter: SCContentFilter, config: SCStreamConfiguration

  func take(_ job: Job) throws -> CGImage {
    guard #available(macOS 14.0, *) else { throw HelperError("Screenshots need macOS 14 or newer.") }
    var image: CGImage?
    let done = DispatchSemaphore(value: 0)
    Task {
      defer { done.signal() }
      image = try? await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    }
    while done.wait(timeout: .now() + 0.02) == .timedOut { try job.check() }
    guard let image else { throw HelperError("The window cannot be seen.") }
    return image
  }
}

/// The last pictures a model was shown, by number. Two of them, for a minute, in memory only.
final class SeenPictures {
  struct Entry { let number: Int, camera: WindowCamera?, window: CGWindowID, image: CGImage, at: Double }
  private let lock = NSLock()
  private var entries: [Entry] = []
  private var count = 0
  let keep: Double
  init(keep: Double = 60_000) { self.keep = keep }

  func add(_ image: CGImage, _ window: CGWindowID, _ camera: WindowCamera?) -> Int {
    let number = lock.withLock {
      count += 1
      entries = entries.suffix(1) + [Entry(number: count, camera: camera, window: window, image: image, at: uptimeMs())]
      return count
    }
    DispatchQueue.global().asyncAfter(deadline: .now() + keep / 1000 + 0.05) { [weak self] in self?.drop() }
    return number
  }
  func get(_ number: Int?) -> Entry? { drop(); return lock.withLock { entries.first { $0.number == number } } }
  var held: Int { lock.withLock { entries.count } }
  private func drop() { lock.withLock { entries.removeAll { uptimeMs() - $0.at >= keep } } }
}
let seenPictures = SeenPictures()

/// What differs between two pictures of one window, as separate patches.
struct Differences {
  static let cell = 8
  private(set) var patches: [CGRect] = []
  /// A thin upright line came or went: the text cursor, which blinks by itself.
  private(set) var caret: CGRect?
  private(set) var cells: Set<Int> = []

  /// `scale`: pixels per point. `busy`: cells that were moving before the click already (a video, a spinner).
  init(_ a: Picture, _ b: Picture, scale: CGFloat, busy: Set<Int> = []) {
    guard a.width == b.width, a.height == b.height else {
      patches = [CGRect(x: 0, y: 0, width: b.width, height: b.height)]
      return
    }
    let cell = Differences.cell, w = a.width, cols = (w + cell - 1) / cell
    var box: [Int: (Int, Int, Int, Int)] = [:]
    a.bytes.withUnsafeBufferPointer { p in
      b.bytes.withUnsafeBufferPointer { q in
        for y in 0..<a.height {
          let row = y * w * 4
          // Most rows are equal, and comparing them whole is quick.
          if memcmp(p.baseAddress! + row, q.baseAddress! + row, w * 4) == 0 { continue }
          for x in 0..<w {
            let i = row + x * 4
            if abs(Int(p[i]) - Int(q[i])) <= 12 && abs(Int(p[i + 1]) - Int(q[i + 1])) <= 12 && abs(Int(p[i + 2]) - Int(q[i + 2])) <= 12 { continue }
            let c = y / cell * cols + x / cell
            if let o = box[c] { box[c] = (min(o.0, x), min(o.1, y), max(o.2, x), max(o.3, y)) } else { box[c] = (x, y, x, y) }
          }
        }
      }
    }
    cells = Set(box.keys)
    var left = cells.subtracting(busy)
    while let first = left.first {
      left.remove(first)
      var todo = [first], r = box[first]!
      while let c = todo.popLast() {
        let o = box[c]!
        r = (min(r.0, o.0), min(r.1, o.1), max(r.2, o.2), max(r.3, o.3))
        for dy in -1...1 { for dx in -1...1 {
          let x = c % cols + dx, n = c + dy * cols + dx
          if x >= 0, x < cols, left.remove(n) != nil { todo.append(n) }
        } }
      }
      let patch = CGRect(x: r.0, y: r.1, width: r.2 - r.0 + 1, height: r.3 - r.1 + 1)
      if patch.width <= max(2, 3 * scale), patch.height >= 8 * scale, patch.height <= 48 * scale { caret = patch } else { patches.append(patch) }
    }
  }
}

/// The small area around a spot that belongs to it: about the size of a button.
private func around(_ p: CGPoint, _ scale: CGFloat) -> CGRect {
  CGRect(x: p.x, y: p.y, width: 0, height: 0).insetBy(dx: -44 * scale, dy: -22 * scale)
}

/// Is the spot still what it was in the picture the model aimed at? `again`: the window a moment later, so that what
/// moves by itself there does not count.
func moved(_ seen: Picture, _ now: Picture, again: () throws -> Picture, at p: CGPoint, scale: CGFloat) rethrows -> Bool {
  let spot = around(p, scale)
  func differs(_ d: Differences) -> Bool { d.patches.contains { $0.intersects(spot) } }
  guard differs(Differences(seen, now, scale: scale)) else { return false }
  let later = try again()
  return differs(Differences(seen, later, scale: scale, busy: Differences(now, later, scale: scale).cells))
}

/// changed: at the spot. elsewhere: only away from it. nothing. unsure: the spot itself was moving before the click.
func judge(_ before: Picture, _ after: Picture, busy: Set<Int>, at p: CGPoint, scale: CGFloat) -> (answer: String, caret: Bool) {
  let spot = around(p, scale), d = Differences(before, after, scale: scale, busy: busy)
  let caret = d.caret?.intersects(spot) == true
  if d.patches.contains(where: { $0.intersects(spot) }) { return ("changed", caret) }
  let cell = CGFloat(Differences.cell), cols = (before.width + Differences.cell - 1) / Differences.cell
  let moving = busy.contains { CGRect(x: CGFloat($0 % cols) * cell, y: CGFloat($0 / cols) * cell, width: cell, height: cell).contains(p) }
  if moving { return ("unsure", caret) }
  return (d.patches.isEmpty ? "nothing" : "elsewhere", caret)
}

/// The windows of an app: a menu, a sheet or a dialog is a window of its own and not in the picture of this one.
private func windowIds(_ pid: pid_t) -> Set<CGWindowID> {
  let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  return Set(list.filter { $0[kCGWindowOwnerPID as String] as? pid_t == pid }.compactMap { $0[kCGWindowNumber as String] as? CGWindowID })
}

private func cameraFor(_ window: CGWindowID, _ pid: pid_t, _ job: Job) throws -> WindowCamera? {
  job.camera = nil
  _ = try takeShot(["app": String(pid), "max": 1024], job: job, sample: { _, _ in }, exactWindow: window)
  return job.camera
}

/// Before a click by x,y: is the spot still what the model saw? Asked before the app comes forward, which repaints it.
/// A picture that is gone, or a window that cannot be seen, stops nothing.
func checkSpot(_ p: CGPoint, pid: pid_t, seen: Int?, job: Job) throws {
  guard let seen = seenPictures.get(seen), let camera = seen.camera, let w = windowOf(pid: pid, at: p), w.id == seen.window,
    let frame = windowFrame(w.id), frame.width > 0 else { return }
  let scale = CGFloat(seen.image.width) / frame.width
  let at = CGPoint(x: (p.x - frame.minX) * scale, y: (p.y - frame.minY) * scale)
  let changed: Bool
  do {
    changed = try moved(Picture(seen.image), Picture(camera.take(job)), again: {
      try job.sleep(ms: 60)
      return try Picture(camera.take(job))
    }, at: at, scale: scale)
  } catch is HelperError { return }
  if changed { throw HelperError("PICTURE_CHANGED") }
}

/// A click whose effect is read from the pixels. What the mere pointer changes (a hover) is in the picture before.
func watchedClick(_ p: CGPoint, pid: pid_t, real: Bool, seen: Int?, button: CGMouseButton, job: Job, _ click: () throws -> Void) throws {
  let start = uptimeMs()
  var before: (Picture, Set<Int>, WindowCamera, CGRect, Set<CGWindowID>)?
  if let w = windowOf(pid: pid, at: p), let frame = windowFrame(w.id), frame.width > 0 {
    _ = try makeKey(axWindow(at: p, pid: pid), job: job)
    if !real {
      postToApp(.mouseMoved, at: p, button: button, clicks: 0, number: 0, pid: pid, window: w)
      try job.sleep(ms: 30)
    }
    do {
      let known = seenPictures.get(seen).flatMap { $0.window == w.id ? $0.camera : nil }
      if let camera = try known ?? cameraFor(w.id, pid, job) {
        let first = try Picture(camera.take(job))
        try job.sleep(ms: 35)
        let second = try Picture(camera.take(job))
        before = (second, Differences(first, second, scale: CGFloat(second.width) / frame.width).cells, camera, frame, windowIds(pid))
      }
    } catch is HelperError {}
  }
  let ready = uptimeMs()
  try click()
  guard !clickRecords.isEmpty, let (old, busy, camera, frame, windows) = before else { return }
  let scale = CGFloat(old.width) / frame.width
  let at = CGPoint(x: (p.x - frame.minX) * scale, y: (p.y - frame.minY) * scale)
  let clicked = uptimeMs()
  var result: (answer: String, caret: Bool) = ("unsure", false)
  repeat {
    try job.sleep(ms: 20)
    // A menu or a dialog opened, or this window closed.
    if windowIds(pid) != windows { result = ("changed", false); break }
    guard let now = try? Picture(camera.take(job)) else { try job.check(); break }
    result = judge(old, now, busy: busy, at: at, scale: scale)
  } while result.answer != "changed" && uptimeMs() - clicked < 150
  clickRecords[clickRecords.count - 1]["pixels"] = ["answer": result.answer, "caret": result.caret,
    "before_ms": Int(ready - start), "after_ms": Int(uptimeMs() - clicked)] as [String: Any]
}

// Made-up windows, drawn in memory. No display, no capture, no events.
func pixelsFixture() -> Never {
  let scale: CGFloat = 1, button = CGRect(x: 200, y: 200, width: 120, height: 36), at = CGPoint(x: 250, y: 218)
  func fill(_ p: inout Picture, _ r: CGRect, _ v: UInt8) {
    for y in Int(r.minY)..<Int(r.maxY) { for x in Int(r.minX)..<Int(r.maxX) {
      let i = (y * p.width + x) * 4
      p.bytes[i] = v; p.bytes[i + 1] = v; p.bytes[i + 2] = v
    } }
  }
  func window(_ draw: (inout Picture) -> Void = { _ in }) -> Picture {
    var p = Picture(bytes: [UInt8](repeating: 250, count: 1024 * 700 * 4), width: 1024, height: 700)
    fill(&p, button, 210)
    for x in stride(from: 216, to: 300, by: 6) { fill(&p, CGRect(x: x, y: 212, width: 3, height: 12), 40) }
    draw(&p)
    return p
  }
  let film = CGRect(x: 600, y: 80, width: 320, height: 180)
  func video(_ p: inout Picture, _ t: Int) {
    for y in stride(from: 0, to: 180, by: 12) { fill(&p, CGRect(x: 600, y: 80 + y, width: 320, height: 12), UInt8((y * 3 + t * 40) % 200 + 20)) }
  }
  let caret = CGRect(x: 244, y: 208, width: 2, height: 18)
  let still = window()
  func say(_ a: Picture, _ b: Picture, busy: Set<Int> = []) -> String {
    let r = judge(a, b, busy: busy, at: at, scale: scale)
    return r.answer + (r.caret ? " caret" : "")
  }
  let playing = Differences(window { video(&$0, 1) }, window { video(&$0, 2) }, scale: scale).cells
  let spinner = Differences(window { fill(&$0, button, 100) }, window { fill(&$0, button, 160) }, scale: scale).cells
  let start = uptimeMs()
  _ = say(still, window { fill(&$0, film, 0) })
  let ms = uptimeMs() - start
  var answers: [String: Any] = [
    "same": say(still, still),
    "pressed": say(still, window { fill(&$0, button, 150) }),
    "tick": say(still, window { fill(&$0, CGRect(x: 236, y: 214, width: 9, height: 9), 0) }),
    "caret": say(still, window { fill(&$0, caret, 0) }),
    "caretGone": say(window { fill(&$0, caret, 0) }, still),
    "caretAndPressed": say(still, window { fill(&$0, button, 150); fill(&$0, caret, 0) }),
    "noise": say(still, window { fill(&$0, CGRect(x: 200, y: 200, width: 120, height: 8), 216) }),
    "panel": say(still, window { fill(&$0, CGRect(x: 700, y: 400, width: 200, height: 200), 90) }),
    "page": say(still, window { fill(&$0, CGRect(x: 0, y: 0, width: 1024, height: 700), 30) }),
    "video": say(window { video(&$0, 2) }, window { video(&$0, 3) }, busy: playing),
    "videoAndPressed": say(window { video(&$0, 2) }, window { video(&$0, 3); fill(&$0, button, 150) }, busy: playing),
    "spinner": say(window { fill(&$0, button, 160) }, window { fill(&$0, button, 90) }, busy: spinner),
    "resized": say(still, Picture(bytes: [UInt8](repeating: 0, count: 400 * 300 * 4), width: 400, height: 300))
  ]
  func stale(_ seen: Picture, _ now: Picture, _ later: Picture? = nil) -> Bool { moved(seen, now, again: { later ?? now }, at: at, scale: scale) }
  answers["stale"] = [
    "same": stale(still, still),
    "listMoved": stale(still, window { fill(&$0, button, 250); fill(&$0, button.offsetBy(dx: 0, dy: 40), 210) }),
    "otherText": stale(still, window { fill(&$0, CGRect(x: 240, y: 212, width: 12, height: 12), 210) }),
    "caret": stale(still, window { fill(&$0, caret, 0) }),
    "video": stale(window { video(&$0, 1) }, window { video(&$0, 2) }, window { video(&$0, 3) }),
    "moving": stale(window { fill(&$0, button, 60) }, window { fill(&$0, button, 100) }, window { fill(&$0, button, 160) })
  ]
  let memory = SeenPictures(keep: 120)
  let image = CGContext(data: nil, width: 8, height: 8, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!.makeImage()!
  let numbers = (0..<3).map { _ in memory.add(image, 1, nil) }
  answers["kept"] = numbers.map { memory.get($0) != nil }
  Thread.sleep(forTimeInterval: 0.4)
  answers["later"] = memory.held
  answers["ms"] = ms
  writeLine(answers, timed: false)
  exit(0)
}
