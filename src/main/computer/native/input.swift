import AppKit
import CoreGraphics

/// Only events routed to the controlled process. A default tap uses the existing
/// Accessibility grant (Apple WWDC19 session 701, 35:32). Always return the original
/// event immediately. Never extract characters or send coordinates to Helm.
private let kinds: [CGEventType: String] = [
  .leftMouseDown: "click", .rightMouseDown: "click", .otherMouseDown: "click",
  .leftMouseDragged: "drag", .rightMouseDragged: "drag", .otherMouseDragged: "drag",
  .scrollWheel: "scroll", .keyDown: "key"
]

func inputKind(_ type: CGEventType, source: Int64, mark: Int64, escape: Bool) -> String? {
  if mark == MARK || source == Int64(getpid()) || escape { return nil }
  return kinds[type]
}

private var tap: CFMachPort?
private var controlled: AppRef?
private let reports = DispatchQueue(label: "helm.computer.input", qos: .userInteractive)

private let received: CGEventTapCallBack = { _, type, event, _ in
  if (type == .tapDisabledByTimeout || type == .tapDisabledByUserInput), let tap {
    CGEvent.tapEnable(tap: tap, enable: true)
  } else if let app = controlled,
    let kind = inputKind(type, source: event.getIntegerValueField(.eventSourceUnixProcessID),
      mark: event.getIntegerValueField(.eventSourceUserData),
      escape: type == .keyDown && event.getIntegerValueField(.keyboardEventKeycode) == 53) {
    let at = uptimeMs()
    reports.async {
      writeLine(["event": "user_input", "kind": kind, "app": appInfo(app), "input_ms": at])
    }
  }
  return Unmanaged.passUnretained(event)
}

/// Install and remove the callback on the main run loop. No tap at startup,
/// when the grant is missing, or after Helm has let go.
func controlInput(_ app: AppRef?) throws -> [String: Any] {
  try DispatchQueue.main.sync {
    if controlled?.pid == app?.pid, let tap, CGEvent.tapIsEnabled(tap: tap) { return ["on": true] }
    if let tap { CFMachPortInvalidate(tap) }
    tap = nil
    controlled = nil
    guard let app else { return ["on": false] }
    try requireAX()
    let mask = kinds.keys.reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
    guard let port = CGEvent.tapCreateForPid(pid: app.pid, place: .tailAppendEventTap, options: .defaultTap,
      eventsOfInterest: mask, callback: received, userInfo: nil),
      let source = CFMachPortCreateRunLoopSource(nil, port, 0) else {
      throw HelperError("Helm could not check for your input in \(app.name). Read the app again.")
    }
    tap = port
    controlled = app
    CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
    CGEvent.tapEnable(tap: port, enable: true)
    return ["on": true, "app": appInfo(app)]
  }
}

/// An idle counter and button states suffice for activity elsewhere. Do not monitor
/// those apps. A held drag must finish even if the pointer has stopped moving.
func waitForHands(_ job: Job) throws {
  try job.check()
  if env["HELM_COMPUTER_NO_ACTIVATE"] == "1" { return }
  let end = uptimeMs() + 2000
  while CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .keyDown) < 0.12 ||
    [.left, .right, .center].contains(where: { CGEventSource.buttonState(.hidSystemState, button: $0) }) {
    if uptimeMs() >= end { throw HelperError("The user is still typing or dragging. Wait for a pause and read the app again.") }
    try job.sleep(ms: 10)
  }
}
