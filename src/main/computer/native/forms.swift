import AppKit
import ApplicationServices

private let wrongPlace = HelperError("WRONG_PLACE: I couldn’t verify the password field and its destination.")
private let fieldRoles: Set<String> = ["AXTextField", "AXDateField", "AXTextArea", "AXComboBox", "AXSecureTextField"]

// Retain only the scheme, host, port and path. In particular, never put userinfo,
// URL queries or fragments into a tree or a change notification.
func pageAddress(_ raw: String?) -> String? {
  guard let raw, var parts = URLComponents(string: raw),
        let scheme = parts.scheme?.lowercased(), ["https", "http"].contains(scheme),
        let host = parts.host, !host.isEmpty else { return nil }
  parts.user = nil
  parts.password = nil
  parts.query = nil
  parts.fragment = nil
  return parts.string
}

private func addressOf(_ el: AXUIElement) -> String? {
  let value = attr(el, "AXURL")
  return pageAddress((value as? URL)?.absoluteString ?? cfString(value))
}

func formFacts(_ el: AXUIElement, _ a: inout Attrs) {
  // The pilot distinguishes uploads from shorts, ads and navigation links.
  // Keep the video ID and all query parameters out of the tree.
  if a.role == "AXLink", let address = addressOf(el),
     let parts = URLComponents(string: address), parts.scheme == "https",
     ["www.youtube.com", "youtube.com"].contains(parts.host ?? ""),
     parts.path == "/watch" || parts.path.hasPrefix("/@") || parts.path.hasPrefix("/channel/") {
    a.address = address
  }
  if a.role == "AXWebArea" {
    a.address = addressOf(el)
    for key in [\Attrs.title, \Attrs.desc] {
      if let safe = pageAddress(a[keyPath: key]) { a[keyPath: key] = safe }
    }
  }
  guard fieldRoles.contains(a.role) else { return }
  // The address bar may repeat the page address, including its private query.
  if let safe = pageAddress(a.value) { a.value = safe }
  a.fieldName = cfString(attr(el, "AXDOMIdentifier")) ?? cfString(attr(el, "AXIdentifier"))
  if let attributes = attr(el, "AXDOMAttributes") as? [String: String] {
    a.fieldName = attributes["name"] ?? attributes["id"] ?? a.fieldName
  }
  if a.title == nil && a.desc == nil, let label = attr(el, kAXTitleUIElementAttribute),
    CFGetTypeID(label) == AXUIElementGetTypeID() {
    let source = label as! AXUIElement
    a.title = cfString(attr(source, kAXTitleAttribute))
    if a.title == nil && cfString(attr(source, kAXRoleAttribute)) == "AXStaticText" {
      a.title = cfString(attr(source, kAXValueAttribute))
    }
  }
}

struct LoginPlace: Equatable {
  let web: Bool
  let address: String?
  let bundle: String?
  let password: Bool

  func verify(_ expect: Any?) throws {
    guard password, let expected = expect as? [String: String], expected.count == 1 else { throw wrongPlace }
    if web {
      guard let host = expected["host"]?.lowercased(), !host.isEmpty,
        let address, let url = URLComponents(string: address), url.scheme?.lowercased() == "https",
        url.port == nil || url.port == 443, let actual = url.host?.lowercased(), actual == host || actual.hasSuffix("." + host)
      else { throw wrongPlace }
    } else {
      guard let bundle, !bundle.isEmpty, expected["bundle"] == bundle else { throw wrongPlace }
    }
  }
}

// Stop at the nearest web area (an embedded frame may have a different
// origin). Missing ancestry is not proof that this is a native sign-in.
private func loginPlace(_ field: AXUIElement, pid: pid_t) throws -> LoginPlace {
  let password = cfString(attr(field, kAXRoleAttribute)) == "AXSecureTextField" ||
    cfString(attr(field, kAXSubroleAttribute)) == "AXSecureTextField"
  var current = field
  for _ in 0..<80 {
    guard let p = attr(current, kAXParentAttribute), CFGetTypeID(p) == AXUIElementGetTypeID() else { break }
    current = p as! AXUIElement
    guard let role = cfString(attr(current, kAXRoleAttribute)) else { break }
    if role == "AXWebArea" {
      return LoginPlace(web: true, address: addressOf(current), bundle: nil, password: password)
    }
    if role == "AXWindow" || role == "AXApplication" {
      return LoginPlace(web: false, address: nil, bundle: metadata(pid)?.bundle, password: password)
    }
  }
  throw wrongPlace
}

// A private batch produces no diff, snapshots, click logs or echoed values.
// Wait for the app to consume each readable value before changing focus.
func fillFields(_ list: [[String: Any]], form: [String: String], app: String?, job: Job) throws -> [String: Any] {
  guard let app, let pid = pid_t(app), pid > 0 else { throw wrongPlace }
  try activate(pid, job: job)
  for action in list {
    try job.check()
    guard action["do"] as? String == "type", let id = action["id"] as? String,
      let target = try? element(id), target.pid == pid,
      let text = action["text"] as? String, !text.isEmpty, !looksLikeCard(text),
      text.rangeOfCharacter(from: .controlCharacters) == nil else { throw wrongPlace }
    func verify() throws {
      guard let a = readAttrs(target.el), a.enabled, !isSecure(a), fieldRoles.contains(a.role),
        a.value?.isEmpty != false, [labelOf(a), a.placeholder, a.fieldName].compactMap({ $0 }).filter({ !$0.isEmpty }) == action["words"] as? [String]
        else { throw HelperError("FIELD_CHANGED") }
      let place = try loginPlace(target.el, pid: pid)
      guard !place.password, place.web ? (place.address != nil && place.address == form["address"]) :
        (place.bundle != nil && place.bundle == form["bundle"]) else { throw wrongPlace }
    }
    try verify()
    try waitForHands(job)
    _ = AXUIElementSetAttributeValue(target.el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    _ = try keyboardField(pid, target.el, job: job)
    try verify()
    try typeText(text, fixture: pid, expected: pid, job: job)
    let end = uptimeMs() + 750
    while cfString(attr(target.el, kAXValueAttribute)) != text {
      guard uptimeMs() < end else { throw HelperError("VALUE_PENDING") }
      try job.sleep(ms: 8)
    }
  }
  return ["done": list.count]
}

// Return follows the last character on the same PID's keyboard queue.
// The fixture exercises the same ordering and per-character authorization.
private func verifiedType(_ action: [String: Any], original: LoginPlace,
                          now: () -> Double = uptimeMs, sleep: (Double) throws -> Void,
                          focus: () throws -> Bool?, place: () throws -> LoginPlace,
                          send: (String) throws -> Void, submit: () throws -> Void) throws -> [String: Any] {
  guard action["do"] as? String == "type", action["secure"] as? Bool == true,
        let text = action["text"] as? String, !text.isEmpty,
        text.rangeOfCharacter(from: .controlCharacters) == nil else { throw wrongPlace }
  if looksLikeCard(text) { throw HelperError("CARD_NUMBER") }
  try original.verify(action["expect"])
  func confirm() throws {
    // Only a missing answer is transient. A different field, process or URL
    // invalidates this submission, including a move within the saved host.
    let end = now() + 250
    let ready = try pollUntil(end, now: now, sleep: sleep) {
      let match = try focus()
      if match == false { throw HelperError("NO_FIELD_FOCUS") }
      guard try place() == original else { throw wrongPlace }
      return match == true
    }
    guard ready, now() <= end else { throw HelperError("NO_FIELD_FOCUS") }
  }
  for ch in text {
    try confirm()
    try send(String(ch))
  }
  var result: [String: Any] = ["typed": true, "characters": text.count]
  if action["submit"] as? Bool == true {
    try confirm()
    try submit()
    result["submitted"] = true
  }
  return result
}

func secureBatch(_ list: [[String: Any]], app: String?, job: Job) throws -> [String: Any] {
  guard list.count == 1, let a = list.first, let id = a["id"] as? String,
        let field = try? element(id), let app, String(field.pid) == app else { throw wrongPlace }
  let pid = field.pid
  let original = try loginPlace(field.el, pid: pid)
  try original.verify(a["expect"])
  try activate(pid, job: job)
  try waitForHands(job)
  _ = AXUIElementSetAttributeValue(field.el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
  _ = try keyboardField(pid, field.el, job: job)
  return try verifiedType(a, original: original, sleep: job.sleep, focus: {
    try job.check()
    guard let (now, owner) = focusedElement(pid) else {
      try checkKeyboard(pid)
      return nil
    }
    return owner == pid && CFEqual(now, field.el)
  }, place: { try loginPlace(field.el, pid: pid) }, send: { try typeText($0, fixture: pid, expected: pid, job: job) },
     submit: {
       try checkKeyboard(pid)
       try pressKey(36, flags: [], fixture: pid, job: job)
     })
}

func loginFixture() -> Never {
  var sent = 0, appReads = 0, elapsed = 0.0
  let data = FileHandle.standardInput.readDataToEndOfFile()
  do {
    guard let input = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          let app = input["root"] as? [String: Any], let action = input["action"] as? [String: Any]
    else { throw wrongPlace }
    func find(_ el: FakeEl, _ web: FakeEl? = nil) -> LoginPlace? {
      if el.attrs.focused {
        return LoginPlace(web: web != nil, address: web?.attrs.address, bundle: app["bundle"] as? String, password: isSecure(el.attrs))
      }
      for case let child as FakeEl in el.attrs.children {
        if let place = find(child, el.attrs.role == "AXWebArea" ? el : web) { return place }
      }
      return nil
    }
    let root = FakeEl(app)
    func faultActive() -> Bool { sent == (input["faultAt"] as? Int) }
    func focused() -> Bool? {
      return lookupFocus(system: {
        if input["wrongSystem"] as? Bool == true || (faultActive() && input["fault"] as? String == "otherApp") { return false }
        return input["systemMissing"] as? Bool == true ? nil : true
      }, application: {
        appReads += 1
        if faultActive() {
          if input["fault"] as? String == "otherField" { return false }
          if elapsed < (num(input["missingMs"]) ?? 0) { return nil }
        }
        return appReads > (input["appDelay"] as? Int ?? 0) ? true : nil
      })
    }
    if action["do"] as? String == "type", action["secure"] == nil, let text = action["text"] as? String {
      try ordinaryType(focusedPassword: { focused() == true ? find(root)?.password : nil },
                       send: { sent += text.count })
      writeLine(["sent": sent, "appReads": appReads])
      exit(0)
    }
    guard try waitForFocus(sleep: { _ in }, read: focused), let original = find(root) else { throw wrongPlace }
    let result = try verifiedType(action, original: original, now: { elapsed }, sleep: { elapsed += $0 },
                                  focus: focused, place: {
      if faultActive() && input["fault"] as? String == "changedAddress" {
        return LoginPlace(web: true, address: "https://example.test/other", bundle: original.bundle, password: true)
      }
      return original
    }, send: { sent += $0.count }, submit: {
      guard sent == (action["text"] as? String)?.count else { throw wrongPlace }
    })
    writeLine(["result": result, "sent": sent, "appReads": appReads, "elapsed": elapsed])
  } catch {
    writeLine(["error": (error as? HelperError)?.message ?? wrongPlace.message, "sent": sent, "elapsed": elapsed])
  }
  exit(0)
}
