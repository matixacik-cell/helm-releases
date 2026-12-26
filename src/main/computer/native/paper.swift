import CoreGraphics
import Foundation

/// A small RGBA picture that stays in this process.
struct Picture {
  var bytes: [UInt8]
  let width: Int, height: Int

  init(bytes: [UInt8], width: Int, height: Int) { self.bytes = bytes; self.width = width; self.height = height }

  init(_ image: CGImage) throws {
    width = image.width; height = image.height
    bytes = [UInt8](repeating: 0, count: image.width * image.height * 4)
    try bytes.withUnsafeMutableBytes { raw in
      guard let ctx = CGContext(data: raw.baseAddress, width: image.width, height: image.height, bitsPerComponent: 8,
        bytesPerRow: image.width * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      else { throw HelperError("Cannot check the drawing area.") }
      ctx.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    }
  }
}

// Find the paper of a paint page in a picture. Safari leaves an unlabelled
// <canvas> out of the accessibility tree and names the colour field instead,
// so the tree alone can send a drawing into the tools.
struct Paper {
  static let cell = 8
  let cols: Int, rows: Int
  /// Per cell: one plain colour as a number, or -1 for text, lines, gradients and pictures.
  private let colour: [Int]

  init(_ p: Picture) {
    let cols = p.width / Paper.cell, rows = p.height / Paper.cell
    var colour = [Int](repeating: -1, count: cols * rows)
    p.bytes.withUnsafeBufferPointer { b in
      for row in 0..<rows {
        for col in 0..<cols {
          var lo = (255, 255, 255), hi = (0, 0, 0)
          for y in stride(from: row * Paper.cell, to: (row + 1) * Paper.cell, by: 1) {
            for x in stride(from: col * Paper.cell, to: (col + 1) * Paper.cell, by: 1) {
              let i = (y * p.width + x) * 4
              let r = Int(b[i]), g = Int(b[i + 1]), l = Int(b[i + 2])
              lo = (min(lo.0, r), min(lo.1, g), min(lo.2, l)); hi = (max(hi.0, r), max(hi.1, g), max(hi.2, l))
            }
          }
          guard hi.0 - lo.0 <= 4, hi.1 - lo.1 <= 4, hi.2 - lo.2 <= 4 else { continue }
          func step(_ a: Int, _ b: Int) -> Int { ((a + b) / 2 + 2) / 4 }
          colour[row * cols + col] = step(lo.0, hi.0) << 16 | step(lo.1, hi.1) << 8 | step(lo.2, hi.2)
        }
      }
    }
    self.cols = cols; self.rows = rows; self.colour = colour
  }

  private struct Patch { var key: Int, count = 0, left: Int, top: Int, right: Int, bottom: Int
    var area: Int { (right - left + 1) * (bottom - top + 1) }
    func holds(_ p: Patch) -> Bool { left <= p.left && top <= p.top && right >= p.right && bottom >= p.bottom && area > p.area }
  }

  private func patches() -> [Patch] {
    var seen = [Bool](repeating: false, count: colour.count), found: [Patch] = []
    for start in colour.indices where colour[start] >= 0 && !seen[start] {
      var patch = Patch(key: colour[start], left: start % cols, top: start / cols, right: start % cols, bottom: start / cols)
      var queue = [start]
      seen[start] = true
      while let i = queue.popLast() {
        let x = i % cols, y = i / cols
        patch.count += 1
        patch.left = min(patch.left, x); patch.right = max(patch.right, x)
        patch.top = min(patch.top, y); patch.bottom = max(patch.bottom, y)
        for (nx, ny) in [(x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)] where nx >= 0 && ny >= 0 && nx < cols && ny < rows {
          let n = ny * cols + nx
          if !seen[n] && colour[n] == patch.key { seen[n] = true; queue.append(n) }
        }
      }
      found.append(patch)
    }
    return found
  }

  private func white(_ key: Int) -> Bool { min(key >> 16, min(key >> 8 & 255, key & 255)) >= 60 }
  /// The page behind everything reaches both sides of the window. A sheet of paper does not.
  private func behind(_ p: Patch) -> Bool { p.left <= 1 && p.right >= cols - 2 || p.top <= 1 && p.bottom >= rows - 2 }

  /// The sheet to draw on, in pixels of the picture. `least` = the smallest sheet worth drawing on.
  func find(least: CGSize) -> CGRect? {
    let all = patches()
    func big(_ p: Patch) -> Bool {
      CGFloat((p.right - p.left + 1) * Paper.cell) >= least.width && CGFloat((p.bottom - p.top + 1) * Paper.cell) >= least.height
    }
    func score(_ p: Patch) -> Double { Double(p.count) * (white(p.key) ? 3 : 1) * (behind(p) ? 0.3 : 1) }
    guard var best = all.filter(big).max(by: { score($0) < score($1) }) else { return nil }
    // A closed outline cuts the sheet in two: go back out to the whole sheet.
    while let outer = all.filter({ $0.key == best.key && $0.holds(best) && !behind($0) }).min(by: { $0.area < $1.area }) { best = outer }
    var same = 0
    for y in best.top...best.bottom { for x in best.left...best.right where colour[y * cols + x] == best.key { same += 1 } }
    guard Double(same) >= 0.4 * Double(best.area) else { return nil }
    return CGRect(x: best.left * Paper.cell, y: best.top * Paper.cell,
      width: (best.right - best.left + 1) * Paper.cell, height: (best.bottom - best.top + 1) * Paper.cell)
  }

  /// How much of a box is one single colour. A sheet with a drawing on it stays high, a colour field is near zero.
  func plain(_ box: CGRect) -> Double {
    let x0 = max(0, Int(box.minX) / Paper.cell), x1 = min(cols, Int(box.maxX) / Paper.cell)
    let y0 = max(0, Int(box.minY) / Paper.cell), y1 = min(rows, Int(box.maxY) / Paper.cell)
    guard x1 > x0, y1 > y0 else { return 0 }
    var counts: [Int: Int] = [:]
    for y in y0..<y1 { for x in x0..<x1 where colour[y * cols + x] >= 0 { counts[colour[y * cols + x], default: 0] += 1 } }
    return Double(counts.values.max() ?? 0) / Double((x1 - x0) * (y1 - y0))
  }
}

/// How much of a stroke left something new, from 0 to 1. A colour picker that moved its marker, or a page that
/// redrew something elsewhere, is not a line.
func inked(_ before: Picture, _ after: Picture, _ path: [CGPoint], reach: CGFloat) -> Double {
  guard before.width == after.width, before.height == after.height else { return 0 }
  var all = 0, hits = 0
  let r = max(1, Int(reach.rounded()))
  for (a, b) in zip(path, path.dropFirst()) {
    let n = max(1, Int(hypot(b.x - a.x, b.y - a.y) / max(2, reach)))
    for k in 0...n {
      let t = CGFloat(k) / CGFloat(n), cx = Int(a.x + t * (b.x - a.x)), cy = Int(a.y + t * (b.y - a.y))
      all += 1
      search: for y in max(0, cy - r)..<max(max(0, cy - r), min(before.height, cy + r + 1)) {
        for x in max(0, cx - r)..<max(max(0, cx - r), min(before.width, cx + r + 1)) {
          let i = (y * before.width + x) * 4
          if (0..<3).contains(where: { abs(Int(before.bytes[i + $0]) - Int(after.bytes[i + $0])) > 12 }) { hits += 1; break search }
        }
      }
    }
  }
  return all == 0 ? 0 : Double(hits) / Double(all)
}

// Made-up pictures only: no window, no capture, no events.
func paperFixture() -> Never {
  func page(_ w: Int, _ h: Int, _ desk: UInt8) -> Picture {
    Picture(bytes: (0..<(w * h)).flatMap { _ in [desk, desk, desk, 255] }, width: w, height: h)
  }
  func fill(_ p: inout Picture, _ r: CGRect, _ rgb: (Int, Int) -> (UInt8, UInt8, UInt8)) {
    for y in Int(r.minY)..<Int(r.maxY) { for x in Int(r.minX)..<Int(r.maxX) {
      let c = rgb(x - Int(r.minX), y - Int(r.minY)), i = (y * p.width + x) * 4
      p.bytes[i] = c.0; p.bytes[i + 1] = c.1; p.bytes[i + 2] = c.2
    } }
  }
  func line(_ p: inout Picture, _ path: [CGPoint]) {
    for (a, b) in zip(path, path.dropFirst()) {
      let n = max(1, Int(hypot(b.x - a.x, b.y - a.y)))
      for k in 0...n {
        let t = CGFloat(k) / CGFloat(n)
        fill(&p, CGRect(x: (a.x + t * (b.x - a.x)).rounded() - 1, y: (a.y + t * (b.y - a.y)).rounded() - 1, width: 3, height: 3)) { _, _ in (20, 20, 20) }
      }
    }
  }
  let field = CGRect(x: 10, y: 72, width: 230, height: 230), sheet = CGRect(x: 272, y: 24, width: 600, height: 496)
  func paint(_ desk: UInt8, border: Bool = false) -> Picture {
    var p = page(904, 560, desk)
    fill(&p, field) { x, y in
      let v = 1 - Double(y) / 230, s = Double(x) / 230
      return (UInt8(v * (255 - s * 17)), UInt8(v * 255 * (1 - s)), UInt8(v * 255 * (1 - s)))
    }
    if border { fill(&p, sheet.insetBy(dx: -8, dy: -8)) { _, _ in (90, 90, 90) } }
    fill(&p, sheet) { _, _ in (255, 255, 255) }
    return p
  }
  let least = CGSize(width: 160, height: 120)
  func found(_ p: Picture) -> [Int] { Paper(p).find(least: least).map { [$0.minX, $0.minY, $0.width, $0.height].map { Int($0) } } ?? [] }
  let grey = paint(216), box = [CGPoint(x: 360, y: 60), CGPoint(x: 780, y: 60), CGPoint(x: 780, y: 480), CGPoint(x: 360, y: 480), CGPoint(x: 360, y: 60)]
  var drawn = grey; line(&drawn, box)
  var marker = grey; fill(&marker, CGRect(x: 772, y: 472, width: 16, height: 16)) { _, _ in (0, 0, 0) }
  var stuck = grey; line(&stuck, [box[0], CGPoint(x: 400, y: 60)])
  var text = page(904, 560, 255)
  for y in stride(from: 10, to: 550, by: 18) { fill(&text, CGRect(x: 20, y: y, width: 860, height: 9)) { x, _ in x % 5 < 2 ? (40, 40, 40) : (255, 255, 255) } }
  let start = uptimeMs()
  _ = found(grey)
  writeLine(["ok": true, "grey": found(grey), "white": found(paint(255, border: true)), "dark": found(paint(40)), "drawn": found(drawn),
    "text": found(text), "field": Paper(grey).plain(field), "sheet": Paper(drawn).plain(sheet), "ms": msValue(uptimeMs() - start),
    "line": inked(grey, drawn, box, reach: 4), "marker": inked(grey, marker, box, reach: 4), "part": inked(grey, stuck, box, reach: 4),
    "nothing": inked(grey, grey, box, reach: 4)])
  exit(0)
}
