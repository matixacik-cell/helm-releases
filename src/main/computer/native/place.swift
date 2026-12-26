// Never type over the wrong text. A spot picked from a picture is remembered by what stands there, and found again
// before each later click of a batch. Before the first key Helm reads what that key would replace; afterwards it reads
// what it wrote. Nothing here guesses: what cannot be told stops the batch.
import AppKit
import ApplicationServices

// MARK: - Words only (the fixture tests these without any app)

struct TextSpot {
  let index: Int, length: Int, whole: NSString
  let before: String, after: String
  init(_ text: NSString, _ at: Int) {
    index = min(max(0, at), text.length)
    length = text.length
    whole = text
    let from = max(0, index - 80), to = min(text.length, index + 80)
    before = text.substring(with: NSRange(location: from, length: index - from))
    after = text.substring(with: NSRange(location: index, length: to - index))
  }

  /// The same spot in the text as it is now. Nil when its surroundings are gone or fit in two places.
  func find(in text: NSString) -> Int? {
    // All that stood before it, or all that stood after it, is as it was: no need to look.
    if text.length >= index, text.substring(to: index) == whole.substring(to: index) { return index }
    let shifted = index + text.length - length
    if shifted >= 0, text.substring(from: shifted) == whole.substring(from: index) { return shifted }
    let a = Array(before.utf16), b = Array(after.utf16)
    func score(_ at: Int) -> Int {
      var n = 0, m = 0
      while n < a.count, at - n > 0, text.character(at: at - n - 1) == a[a.count - 1 - n] { n += 1 }
      while m < b.count, at + m < text.length, text.character(at: at + m) == b[m] { m += 1 }
      return n + m
    }
    // Typing elsewhere leaves the way to the start or the way to the end as it was.
    var spots = Set([index, index + text.length - length].filter { $0 >= 0 && $0 <= text.length })
    for (key, end) in [(String(before.suffix(16)), true), (String(after.prefix(16)), false)]
      where key.utf16.count >= 8 && !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      var from = 0
      while from < text.length, spots.count < 200 {
        let hit = text.range(of: key, options: .literal, range: NSRange(location: from, length: text.length - from))
        if hit.location == NSNotFound { break }
        spots.insert(end ? NSMaxRange(hit) : hit.location)
        from = hit.location + 1
      }
    }
    let ranked = spots.map { ($0, score($0)) }.sorted { $0.1 > $1.1 }
    guard let best = ranked.first, best.1 >= min(12, a.count + b.count) else { return nil }
    if ranked.count > 1, ranked[1].1 == best.1 { return nil }
    return best.0
  }
}

/// The line the caret stands on, without its end.
func lineAround(_ text: NSString, _ at: Int) -> NSRange {
  var start = 0, end = 0
  text.getLineStart(&start, end: nil, contentsEnd: &end, for: NSRange(location: min(max(0, at), text.length), length: 0))
  return NSRange(location: start, length: end - start)
}
func blank(_ s: String) -> Bool { s.allSatisfy { $0.isWhitespace || $0 == "\u{FFFC}" || $0 == "\u{200B}" || $0 == "\u{FEFF}" } }

/// Curly quotes, long dashes and hard spaces are how an app writes the same words.
func plain(_ s: String) -> String {
  var out = ""
  for c in s.unicodeScalars {
    switch c {
    case "\u{2018}", "\u{2019}", "\u{201A}": out += "'"
    case "\u{201C}", "\u{201D}", "\u{201E}": out += "\""
    case "\u{2013}", "\u{2014}": out += "-"
    case "\u{2026}": out += "..."
    case "\u{200B}", "\u{FEFF}": break
    default: out += c.properties.isWhitespace ? " " : String(c)
    }
  }
  return out.replacingOccurrences(of: "--", with: "-").split(separator: " ").joined(separator: " ")
}

/// What was sent, as an app may rightly write it: other quotes, or a number, a date or a code in its own form.
func asSent(_ sent: String, _ reads: String) -> Bool {
  if plain(sent) == plain(reads) { return true }
  func core(_ s: String) -> String { String(s.unicodeScalars.filter { $0.properties.isAlphabetic || $0.properties.numericType != nil }) }
  let a = core(sent), b = core(reads)
  return !a.isEmpty && (a == b && !sent.contains(where: \.isLetter) || b == a.uppercased() && a != a.uppercased() && a.count > 1)
}

/// Where the words a step names are: at the caret, else on its line, else the only place they stand.
func whereIs(_ words: String, in text: NSString, caret: Int) -> NSRange? {
  guard !words.isEmpty else { return nil }
  var hits: [NSRange] = [], from = 0
  while from < text.length, hits.count < 500 {
    let hit = text.range(of: words, options: .literal, range: NSRange(location: from, length: text.length - from))
    if hit.location == NSNotFound { break }
    hits.append(hit)
    from = NSMaxRange(hit)
  }
  if hits.count == 1 { return hits[0] }
  let line = lineAround(text, caret)
  let near = hits.filter { $0.location <= NSMaxRange(line) && NSMaxRange($0) >= line.location }
  return near.count == 1 ? near[0] : nil
}

/// What stands between the text before and the text after it, which typing left alone.
func written(_ old: NSString, _ replaced: NSRange, _ now: NSString) -> NSRange? {
  let tail = old.length - NSMaxRange(replaced), end = now.length - tail
  guard end >= replaced.location else { return nil }
  let head = min(60, replaced.location), foot = min(60, tail)
  guard now.substring(with: NSRange(location: replaced.location - head, length: head)) == old.substring(with: NSRange(location: replaced.location - head, length: head)),
    now.substring(with: NSRange(location: end, length: foot)) == old.substring(with: NSRange(location: NSMaxRange(replaced), length: foot)) else { return nil }
  return NSRange(location: replaced.location, length: end - replaced.location)
}

/// Did the app change some words of what was typed, rather than do something else with it?
func corrected(_ sent: String, _ reads: String) -> Bool {
  let a = plain(sent).split(separator: " "), b = plain(reads).split(separator: " ")
  guard !a.isEmpty, abs(a.count - b.count) <= max(1, a.count / 3) else { return false }
  if a.count == 1 { return b.count <= 2 && abs(sent.count - reads.count) <= max(3, sent.count / 2) }
  let same = Set(a.map { $0.lowercased() }).intersection(b.map { $0.lowercased() }).count
  return same * 2 >= Set(a).count
}

// MARK: - What an app says about its text

private func range(_ v: AnyObject?) -> NSRange? {
  guard let v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
  var r = CFRange()
  guard AXValueGetValue(v as! AXValue, .cfRange, &r), r.location >= 0, r.length >= 0 else { return nil }
  return NSRange(location: r.location, length: r.length)
}
private func ask(_ el: AXUIElement, _ name: String, _ value: CFTypeRef) -> AnyObject? {
  var out: CFTypeRef?
  return AXUIElementCopyParameterizedAttributeValue(el, name as CFString, value, &out) == .success ? out : nil
}
private func axRange(_ r: NSRange) -> AXValue {
  var c = CFRange(location: r.location, length: r.length)
  return AXValueCreate(.cfRange, &c)!
}
private func letterFrame(_ el: AXUIElement, _ at: Int, _ length: Int) -> CGRect? {
  for r in [NSRange(location: at, length: at < length ? 1 : 0), NSRange(location: max(0, at - 1), length: 1)] where NSMaxRange(r) <= length {
    var f = CGRect.zero
    if let v = ask(el, kAXBoundsForRangeParameterizedAttribute, axRange(r)), CFGetTypeID(v) == AXValueGetTypeID(),
      AXValueGetValue(v as! AXValue, .cgRect, &f), f.height > 0 { return f }
  }
  return nil
}

private let TEXTS: Set<String> = ["AXTextArea", "AXTextField", "AXComboBox", "AXSearchField"]

/// A text as it is right now: never one that hides its letters.
struct Writing {
  let el: AXUIElement, role: String, subrole: String
  let text: NSString, selection: NSRange
  var oneLine: Bool { role != "AXTextArea" }
  var selected: String { text.substring(with: selection) }

  init?(_ el: AXUIElement) {
    guard let a = readAttrs(el), !isSecure(a), TEXTS.contains(a.role), let r = range(attr(el, kAXSelectedTextRangeAttribute)) else { return nil }
    // Some apps give the grey hint of an empty box as its text.
    if let hint = a.placeholder, a.value == hint { (self.el, role, subrole, text, selection) = (el, a.role, a.subrole, "", NSRange(location: 0, length: 0)); return }
    let text = (a.value ?? "") as NSString
    guard NSMaxRange(r) <= text.length else { return nil }
    (self.el, role, subrole, self.text, selection) = (el, a.role, a.subrole, text, r)
  }
  func select(_ r: NSRange) -> Bool {
    AXUIElementSetAttributeValue(el, kAXSelectedTextRangeAttribute as CFString, axRange(r)) == .success &&
      range(attr(el, kAXSelectedTextRangeAttribute)) == r
  }
}

/// Where the keys of this app go. A test asks its own app only, never the system.
private func writingField(_ pid: pid_t?) -> AXUIElement? {
  if env["HELM_COMPUTER_NO_ACTIVATE"] == "1" {
    guard let pid, let v = attr(appElement(pid), kAXFocusedUIElementAttribute), CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
    return inner(v as! AXUIElement)
  }
  return focusedElement(pid).map { inner($0.0) }
}
/// Some apps name the page, and the page names the field.
private func inner(_ el: AXUIElement) -> AXUIElement {
  guard !TEXTS.contains(cfString(attr(el, kAXRoleAttribute)) ?? ""), let v = attr(el, kAXFocusedUIElementAttribute), CFGetTypeID(v) == AXUIElementGetTypeID() else { return el }
  return (v as! AXUIElement)
}

func writingFieldIs(_ el: AXUIElement, _ pid: pid_t) -> Bool { writingField(pid).map { CFEqual($0, el) } ?? false }

/// Keys that take away what is selected.
func erases(_ combo: String) -> Bool {
  ["delete", "backspace", "forwarddelete", "cmd+x", "cmd+v", "cmd+shift+v", "cmd+option+shift+v"].contains(combo.lowercased().replacingOccurrences(of: " ", with: ""))
}

// MARK: - A spot, by what stands there

private let NAMELESS: Set<String> = ["", "AXWindow", "AXApplication", "AXWebArea", "AXScrollArea", "AXCanvas", "AXImage", "AXUnknown", "AXSplitGroup"]

/// What is at a point. Some apps cannot answer that for every point: then the frames of their window say it.
private func thingAt(_ p: CGPoint, _ pid: pid_t) -> AXUIElement? {
  var hit: AXUIElement?
  let error = AXUIElementCopyElementAtPosition(appElement(pid), Float(p.x), Float(p.y), &hit)
  if error == .success { return hit }
  guard error == .notImplemented || error == .cannotComplete, let window = windows(of: pid).first(where: { frameOf($0)?.contains(p) == true }) else { return nil }
  var at = window, left = 300
  while let children = cfElements(attr(at, kAXChildrenAttribute)) {
    // Later ones are drawn on top.
    guard let next = children.suffix(left).reversed().first(where: { left -= 1; return frameOf($0)?.contains(p) == true }) else { break }
    at = next
    if left <= 0 { return nil }
  }
  return at
}

/// A thing and what it is in, a few steps up.
private func line(_ el: AXUIElement) -> [AXUIElement] {
  var out = [el]
  while out.count < 4, let up = attr(out.last!, kAXParentAttribute), CFGetTypeID(up) == AXUIElementGetTypeID() { out.append(up as! AXUIElement) }
  return out
}

struct Standing {
  let at: CGPoint, pid: pid_t
  let el: AXUIElement, role: String, name: String?, frame: CGRect
  let spot: TextSpot?
  let letter: CGRect?
  /// A tall text that cannot say where its letters are: the nearest thing written in it stands for the spot.
  let near: (el: AXUIElement, frame: CGRect)?

  init?(_ p: CGPoint, pid: pid_t) {
    guard let el = thingAt(p, pid), let a = readAttrs(el), let frame = a.frame, !NAMELESS.contains(a.role) else { return nil }
    // A big box without a name says nothing about a spot in it.
    if a.role == "AXGroup", labelOf(a) == nil, frame.height > 80 { return nil }
    (at, self.pid, self.el, role, self.frame) = (p, pid, el, a.role, frame)
    name = TEXTS.contains(a.role) ? nil : labelOf(a)
    var spot: TextSpot?, letter: CGRect?, near: (el: AXUIElement, frame: CGRect)?
    if a.role == "AXTextArea", !isSecure(a) {
      var q = p
      if let r = range(ask(el, kAXRangeForPositionParameterizedAttribute, AXValueCreate(.cgPoint, &q)!)) {
        let text = (a.value ?? "") as NSString
        if r.location <= text.length, let f = letterFrame(el, r.location, text.length) {
          spot = TextSpot(text, r.location)
          letter = f
        }
      }
      if spot == nil, frame.height > 80 {
        near = a.children.prefix(200).compactMap { c -> (el: AXUIElement, frame: CGRect)? in
          guard CFGetTypeID(c) == AXUIElementGetTypeID() else { return nil }
          let c = c as! AXUIElement
          return frameOf(c).map { (c, $0) }
        }.min { abs($0.frame.midY - p.y) < abs($1.frame.midY - p.y) }
        if near == nil { return nil }
      }
    }
    (self.spot, self.letter, self.near) = (spot, letter, near)
  }

  /// The field this spot is in, or nil: a label or a button may hand the keyboard to any field it likes.
  var field: AXUIElement? { line(el).first { TEXTS.contains(cfString(attr($0, kAXRoleAttribute)) ?? "") } }
  /// That field, if it says itself that it has the keyboard. Browsers often do not name it any other way.
  var focused: AXUIElement? { field.flatMap { cfBool(attr($0, kAXFocusedAttribute)) == true ? $0 : nil } }
  /// One of them is in the other: the words of a field, or the inner box of a combo box.
  func holds(_ other: AXUIElement) -> Bool { line(el).contains { CFEqual($0, other) } || line(other).contains { CFEqual($0, el) } }

  /// Where the same thing is now.
  func again() throws -> Standing {
    let gone = HelperError("PLACE_MOVED")
    var to = at
    if let spot, let letter {
      let text = (cfString(attr(el, kAXValueAttribute)) ?? "") as NSString
      guard let i = spot.find(in: text), let f = letterFrame(el, i, text.length) else { throw gone }
      to.x += f.minX - letter.minX
      to.y += f.minY - letter.minY
    } else {
      guard let f = frameOf(near?.el ?? el) else {
        // Drawn anew by the page. The same kind of thing with the same name on the same spot is the same.
        guard let now = Standing(at, pid: pid), now.role == role, now.name == name, now.frame == frame else { throw gone }
        return now
      }
      let was = near?.frame ?? frame
      to.x += f.minX - was.minX
      to.y += f.minY - was.minY
    }
    if abs(to.x - at.x) < 1, abs(to.y - at.y) < 1 {
      // It did not move. What lies on top of it now (a menu, a list) was opened by the step before.
      return Standing(at, pid: pid) ?? self
    }
    if let w = axWindow(of: el), let f = frameOf(w), !f.contains(to) { throw gone }
    guard let now = Standing(to, pid: pid), now.role == role, now.name == name, CFEqual(now.el, el) || now.frame.size == frame.size else { throw gone }
    return now
  }
}

/// The last click on a spot from a picture, until something else decides where the keys go.
struct Picked {
  let p: CGPoint, pid: pid_t
  var place: Standing?
  let seen: Int?
  let click: (CGPoint) throws -> Void
}
var picked: Picked?
/// A select-all since the keys last went somewhere else.
var choseAll = false

/// What stands at every spot of a batch, before its first step changes anything. Helm runs one batch in several calls,
/// so it names the spots first and then the batch with each call.
private var batch = (number: 0, used: true, stood: [String: Standing]())
private func key(_ p: CGPoint) -> String { "\(p.x),\(p.y)" }
func remember(spots: [[String: Any]]) -> Int {
  batch = (batch.number + 1, false, [:])
  for p in spots.prefix(30).compactMap(point) {
    if let pid = processAt(p), let place = Standing(p, pid: pid) { batch.stood[key(p)] = place }
  }
  return batch.number
}
func places(_ list: [[String: Any]], batch number: Int?) -> (stood: [Int: Standing], first: Int?) {
  let aimed = list.enumerated().filter { $0.1["id"] == nil && ["click", "double_click", "right_click"].contains($0.1["do"] as? String ?? "") && point($0.1) != nil }
  guard !aimed.isEmpty else { return ([:], nil) }
  if number == nil || number != batch.number { _ = remember(spots: aimed.map(\.1)) }
  defer { batch.used = true }
  return (Dictionary(uniqueKeysWithValues: aimed.compactMap { i, a in point(a).flatMap { batch.stood[key($0)] }.map { (i, $0) } }), batch.used ? nil : aimed[0].0)
}

// MARK: - Before and after the keys

private func there(_ code: String, _ text: String) -> HelperError {
  // A card number is never repeated, not even to say that it is in the way.
  HelperError(code, there: looksLikeCard(text) ? "a number Helm does not repeat" : clip(text.trimmingCharacters(in: .whitespacesAndNewlines), 120))
}

/// Is there something drawn right at the spot, in an app that says nothing about its text?
func inked(_ picture: Picture, at p: CGPoint, scale: CGFloat) -> Bool {
  let r = CGRect(x: p.x - 60 * scale, y: p.y - 7 * scale, width: 120 * scale, height: 14 * scale)
    .intersection(CGRect(x: 0, y: 0, width: picture.width, height: picture.height)).integral
  guard !r.isEmpty else { return true }
  func light(_ x: Int, _ y: Int) -> Int {
    let i = (y * picture.width + x) * 4
    return Int(picture.bytes[i]) + Int(picture.bytes[i + 1]) + Int(picture.bytes[i + 2])
  }
  let ground = light(Int(p.x), Int(r.minY))
  // The text cursor is one thin line; letters change in many columns.
  var columns = 0
  for x in Int(r.minX)..<Int(r.maxX) where (Int(r.minY)..<Int(r.maxY)).contains(where: { abs(light(x, $0) - ground) > 90 }) { columns += 1 }
  return CGFloat(columns) > 4 * scale
}

/// Asked right before a key that writes or deletes. Returns the text it goes into, when the app shows it.
func beforeWriting(_ pid: pid_t?, replaces: String?, after: String?, typing: Bool, job: Job) throws -> Writing? {
  func landed(_ el: AXUIElement?) -> Bool {
    guard let place = picked?.place, place.field != nil else { return true }
    guard let el, place.holds(el) else { return false }
    guard let spot = place.spot, let now = Writing(el), now.selection.length == 0 else { return true }
    guard let i = spot.find(in: now.text) else { return false }
    return lineAround(now.text, i) == lineAround(now.text, now.selection.location)
  }
  func field() -> AXUIElement? {
    let named = writingField(pid)
    if let named, TEXTS.contains(cfString(attr(named, kAXRoleAttribute)) ?? "") { return named }
    return picked?.place?.focused ?? named
  }
  var el = field()
  if let was = picked, was.place != nil {
    // The app may take a moment to put the keyboard there. A page that moved under the click gets one more.
    for round in 0..<2 {
      let end = uptimeMs() + 120
      while !landed(el), uptimeMs() < end {
        try job.sleep(ms: 10)
        el = field()
      }
      if landed(el) { break }
      if round == 1 { throw HelperError("PLACE_MOVED") }
      let now = try was.place!.again()
      picked?.place = now
      try was.click(now.at)
    }
  }
  guard let el, var now = Writing(el) else {
    if let was = picked, was.place == nil, replaces == nil, after == nil, let seen = seenPictures.get(was.seen), let f = windowFrame(seen.window), f.width > 0 {
      let scale = CGFloat(seen.image.width) / f.width
      if try inked(Picture(seen.image), at: CGPoint(x: (was.p.x - f.minX) * scale, y: (was.p.y - f.minY) * scale), scale: scale) { throw HelperError("TEXT_DRAWN") }
    }
    return nil
  }
  if let after {
    guard let r = whereIs(after, in: now.text, caret: now.selection.location) else { throw there("NOT_THERE", now.text.substring(with: lineAround(now.text, now.selection.location))) }
    // Already behind them on that line (a terminal does not let anyone move its caret).
    let line = lineAround(now.text, r.location)
    if now.selection.length == 0, now.selection.location >= NSMaxRange(r), now.selection.location <= NSMaxRange(line) { return now }
    guard now.select(NSRange(location: NSMaxRange(r), length: 0)), let moved = Writing(el) else { throw HelperError("CANNOT_SELECT") }
    return moved
  }
  if let replaces, !blank(replaces) {
    if plain(now.selected) == plain(replaces) { return now }
    guard let r = whereIs(replaces, in: now.text, caret: now.selection.location) else {
      throw there("NOT_THERE", blank(now.selected) ? now.text.substring(with: lineAround(now.text, now.selection.location)) : now.selected)
    }
    guard now.select(r), let chosen = Writing(el), plain(chosen.selected) == plain(replaces) else { throw HelperError("CANNOT_SELECT") }
    now = chosen
    return now
  }
  if !blank(now.selected) {
    // A field by name that was selected on purpose, or a one-line field that offers its text to be typed over (the name
    // in a Save window, the address of a browser).
    if picked == nil, choseAll || now.oneLine { return now }
    throw there("TEXT_SELECTED", now.selected)
  }
  if typing, picked != nil {
    let line = now.oneLine ? now.text as String : now.text.substring(with: lineAround(now.text, now.selection.location))
    if !blank(line) { throw there("TEXT_ON_LINE", line) }
  }
  return now
}

struct Written { let el: AXUIElement, before: String, text: String }

/// Reads what was typed. The app's own correction is put right once, without keys where the app allows it.
func afterWriting(_ was: Writing, _ sent: String, fixture: pid_t?, expected: pid_t?, job: Job) throws -> (Written?, String?) {
  // Return and Tab in a one-line field do something else than write.
  if was.oneLine, sent.contains(where: { $0.isNewline || $0 == "\t" }) { return (nil, nil) }
  func read() -> (NSString, NSRange)? {
    guard let text = attr(was.el, kAXValueAttribute).map({ (cfString($0) ?? "") as NSString }) else { return nil }
    guard var r = written(was.text, was.selection, text) else { return nil }
    // An address bar completes what was typed and selects its own part.
    if let own = range(attr(was.el, kAXSelectedTextRangeAttribute)), own.length > 0, own.location > r.location, NSMaxRange(own) == NSMaxRange(r) { r.length -= own.length }
    return (text, r)
  }
  func right(_ r: (NSString, NSRange)) -> Bool { asSent(sent, r.0.substring(with: r.1)) }
  let end = uptimeMs() + 150
  var now = read()
  while now.map({ !right($0) }) ?? false, uptimeMs() < end { try job.sleep(ms: 8); now = read() }
  let head = was.text.substring(with: NSRange(location: max(0, was.selection.location - 40), length: min(40, was.selection.location)))
  let done = Written(el: was.el, before: head, text: sent)
  guard let now else { return (nil, nil) }
  if right(now) { return (done, nil) }
  let reads = now.0.substring(with: now.1)
  // Nothing, or something else altogether: the caller looks at that.
  guard corrected(sent, reads) else { return (nil, nil) }
  if putRight(was.el, now.1, reads, sent) { return (done, nil) }
  return (done, reads)
}

private func putRight(_ el: AXUIElement, _ r: NSRange, _ reads: String, _ sent: String) -> Bool {
  guard let field = Writing(el), NSMaxRange(r) <= field.text.length, field.text.substring(with: r) == reads, field.select(r) else { return false }
  let set = AXUIElementSetAttributeValue(el, kAXSelectedTextAttribute as CFString, sent as CFString) == .success
  let end = r.location + (sent as NSString).length
  guard set, let now = Writing(el), end <= now.text.length, plain(now.text.substring(with: NSRange(location: r.location, length: end - r.location))) == plain(sent) else {
    _ = field.select(NSRange(location: NSMaxRange(r), length: 0))
    return false
  }
  _ = now.select(NSRange(location: end, length: 0))
  return true
}

/// The last word of a text is often corrected only when the keyboard leaves: one more look when the batch is over.
func lastLook(_ all: [Written]) -> [String] {
  all.compactMap { w in
    guard let value = cfString(attr(w.el, kAXValueAttribute)) else { return nil }
    let text = value as NSString
    if plain(value).contains(plain(w.text)) { return nil }
    let from = w.before.isEmpty ? 0 : NSMaxRange(text.range(of: w.before, options: .literal))
    guard from != NSNotFound, from <= text.length else { return nil }
    let r = NSRange(location: from, length: min((w.text as NSString).length, text.length - from))
    let line = NSRange(location: from, length: max(0, NSMaxRange(lineAround(text, from)) - from))
    let reads = text.substring(with: w.text.contains(where: \.isNewline) ? r : line)
    guard !asSent(w.text, reads), corrected(w.text, reads) else { return nil }
    return putRight(w.el, w.text.contains(where: \.isNewline) ? r : line, reads, w.text) ? nil : reads
  }
}

// Made-up texts. No app, no events.
func placeFixture() -> Never {
  let doc = "Who is it for?\n\n\nWhat first?\n\n\nWhen is it done?\n\n\n"
  func spot(_ s: String, _ words: String, _ plus: Int) -> TextSpot { TextSpot(s as NSString, NSMaxRange((s as NSString).range(of: words)) + plus) }
  let second = spot(doc, "What first?", 1)
  func seen(_ now: String) -> String {
    guard let i = second.find(in: now as NSString) else { return "gone" }
    let n = now as NSString, line = lineAround(n, i), up = n.substring(to: max(0, line.location - 1)).components(separatedBy: "\n").last ?? ""
    return up + "|" + n.substring(with: line)
  }
  func typed(_ old: String, _ r: NSRange, _ now: String) -> Any { written(old as NSString, r, now as NSString).map { (now as NSString).substring(with: $0) } as Any? ?? NSNull() }
  var white = Picture(bytes: [UInt8](repeating: 255, count: 300 * 60 * 4), width: 300, height: 60)
  let empty = inked(white, at: CGPoint(x: 150, y: 30), scale: 1)
  func stroke(_ x: Int) { for y in 24..<36 { let i = (y * 300 + x) * 4; for c in 0..<3 { white.bytes[i + c] = 0 } } }
  stroke(150); stroke(151)
  let caret = inked(white, at: CGPoint(x: 140, y: 30), scale: 1)
  for x in stride(from: 100, to: 190, by: 5) { stroke(x) }
  writeLine([
    "same": seen(doc),
    "typedAbove": seen(doc.replacingOccurrences(of: "for?\n", with: "for?\nFor two schools, and later for a third one that is not open yet")),
    "typedBelow": seen(doc.replacingOccurrences(of: "done?\n", with: "done?\nIn the spring")),
    "gone": seen("Something else altogether, and nothing of the old page is left in it."),
    "twice": seen("X" + doc + doc + "X"),
    "repeated": (0..<2).map { n -> Any in
      let s = String(repeating: "The same words again. ", count: 30), at = TextSpot(s as NSString, 220)
      return at.find(in: (n == 0 ? s : "New. " + s) as NSString) as Any? ?? NSNull()
    },
    "blank": [blank(" \u{200B}\n"), blank("a")],
    "plain": plain("It’s  “ok” — fine…") == plain("It's \"ok\" -- fine..."),
    "asSent": [asSent("5551234567", "(555) 123-4567"), asSent("ab12", "AB12"), asSent("iphone", "iPhone"), asSent("i am", "I am"), asSent("12", "13")],
    "corrected": [corrected("teh plan for helm", "the plan for helm"), corrected("teh", "the"), corrected("Hello there", ""), corrected("cd /tmp", "Last login on ttys001 and much more")],
    "written": [typed("ab\ncd", NSRange(location: 3, length: 0), "ab\nXcd"), typed("ab cd", NSRange(location: 3, length: 2), "ab new"), typed("ab cd", NSRange(location: 3, length: 0), "zz")],
    "where": [whereIs("Name:", in: "Name: \nAge: ", caret: 0)?.location as Any? ?? NSNull(), whereIs("x", in: "x\nx\nx", caret: 2)?.location as Any? ?? NSNull(), whereIs("x", in: "x x", caret: 0)?.location as Any? ?? NSNull()],
    "ink": [empty, caret, inked(white, at: CGPoint(x: 140, y: 30), scale: 1)]
  ], timed: false)
  exit(0)
}
