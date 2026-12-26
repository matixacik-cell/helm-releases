import ApplicationServices
import Foundation

// The list of a window cuts a label at 80 characters and a value at 120. That stays, for everyone. Who wants to read
// what is written there asks for `whole` and gets the words of the cut texts beside the list, by ID.

/// One text, in UTF-16 units: about two screens of an article in one piece.
let wholeText = 4000
/// All of them together.
let wholeAll = 16000

struct WholeText {
  let id: String
  let text: String
  /// There is more of it before or after this part.
  let before: Bool
  let after: Bool

  var json: [String: Any] {
    var out: [String: Any] = ["id": id, "text": text]
    if before { out["before"] = true }
    if after { out["after"] = true }
    return out
  }
}

/// Only what is there to be read. A button, link, row or one-line field stays short, a password field is never asked.
private let READING: Set<String> = ["AXStaticText", "AXHeading", "AXTextArea", "AXGroup"]

/// The part of a long document that is on screen starts here.
private func visibleStart(_ el: AnyObject) -> Int {
  if let f = el as? FakeEl { return f.visibleFrom }
  guard let v = attr(el as! AXUIElement, kAXVisibleCharacterRangeAttribute), CFGetTypeID(v) == AXValueGetTypeID() else { return 0 }
  var range = CFRange()
  return AXValueGetValue(v as! AXValue, .cfRange, &range) ? max(0, range.location) : 0
}

/// Nil when the list says all of it already.
func wholeText(_ el: AnyObject, _ a: Attrs, id: String, label: String?, left: Int) -> WholeText? {
  guard left > 0, READING.contains(a.role), !isSecure(a) else { return nil }
  let area = a.role == "AXTextArea"
  guard let source = area ? a.value : label else { return nil }
  let all = source as NSString
  guard all.length > (area ? 120 : 80) else { return nil }
  let most = min(wholeText, left)
  var from = 0
  if all.length > most, area {
    // A little before it as well: who masks this must see where a word or a number began.
    from = min(max(0, visibleStart(el) - 200), all.length - most)
  }
  let range = all.rangeOfComposedCharacterSequences(for: NSRange(location: from, length: min(most, all.length - from)))
  return WholeText(id: id, text: all.substring(with: range), before: range.location > 0, after: NSMaxRange(range) < all.length)
}
