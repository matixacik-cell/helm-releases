// Helm Dictation: the on-device speech helper behind the composer's mic (macOS).
//
// JSON lines over stdio. Requests: {"id": 1, "cmd": "perms", ...} ->
// {"id": 1, "ok": true, "result": {...}, "ms": 12.3} or {"id": 1, "ok": false, "error": "code"}.
// Commands: ping, perms, request, warm, start, stop, cancel, format, smart-warm.
// Events (no id): started, level, partial, first, preparing, fixture-end, final, error.
//
// Audio and speech never leave this Mac: SpeechAnalyzer (macOS 26+) or SFSpeechRecognizer with
// on-device recognition required, and Apple's on-device model for the smart pass. There is no
// network code in this file, and the Private Cloud Compute model is never used.
//
// Permissions: like Helm Computer, this re-launches itself with responsibility disclaimed, so
// macOS asks about and remembers "Helm Dictation" (this bundle, whose signature never changes
// across Helm updates) instead of Helm. HELM_DICTATION_NO_DISCLAIM=1 skips that.
//
// Built by scripts/dictation/build.mjs. Tests feed a recorded file ("file" on start): the mic is
// then never touched.
import AVFoundation
import Foundation
import Speech

let helperVersion = 1
let outLock = NSLock()

func writeLine(_ obj: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: obj, options: [.withoutEscapingSlashes]) else { return }
  outLock.lock()
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data([0x0A]))
  outLock.unlock()
}

func emit(_ name: String, _ fields: [String: Any] = [:]) {
  var o = fields
  o["event"] = name
  writeLine(o)
}

func roundMs(_ ms: Double) -> NSDecimalNumber { NSDecimalNumber(string: String(format: "%.1f", ms)) }

struct HelperError: Error {
  let code: String
  init(_ c: String) { code = c }
}

// MARK: - Disclaim trampoline (the same call Helm Computer and Chromium use)

typealias DisclaimFn = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
typealias ResponsibleFn = @convention(c) (pid_t) -> pid_t
let RTLD_DEFAULT_HANDLE = UnsafeMutableRawPointer(bitPattern: -2)
var trampolineChild: pid_t = 0

func responsiblePid(_ pid: pid_t) -> pid_t? {
  guard let sym = dlsym(RTLD_DEFAULT_HANDLE, "responsibility_get_pid_responsible_for_pid") else { return nil }
  let r = unsafeBitCast(sym, to: ResponsibleFn.self)(pid)
  return r > 0 ? r : nil
}

func runDisclaimed() -> Never {
  guard let sym = dlsym(RTLD_DEFAULT_HANDLE, "responsibility_spawnattrs_setdisclaim") else {
    setenv("HELM_DICTATION_CHILD", "1", 1)
    serve()
  }
  var attr: posix_spawnattr_t?
  posix_spawnattr_init(&attr)
  _ = unsafeBitCast(sym, to: DisclaimFn.self)(&attr, 1)
  setenv("HELM_DICTATION_CHILD", "1", 1)
  let exe = Bundle.main.executablePath ?? CommandLine.arguments[0]
  var argv: [UnsafeMutablePointer<CChar>?] = CommandLine.arguments.map { strdup($0) }
  argv.append(nil)
  var pid: pid_t = 0
  let rc = posix_spawn(&pid, exe, nil, &attr, argv, environ)
  posix_spawnattr_destroy(&attr)
  if rc != 0 {
    emit("error", ["code": "spawn-failed"])
    exit(1)
  }
  trampolineChild = pid
  for sig in [SIGTERM, SIGINT, SIGHUP] {
    signal(sig) { s in if trampolineChild > 0 { kill(trampolineChild, s) } }
  }
  var status: Int32 = 0
  while waitpid(pid, &status, 0) == -1 && errno == EINTR {}
  exit((status & 0x7f) == 0 ? (status >> 8) & 0xff : 128 + (status & 0x7f))
}

// MARK: - Permissions

func micState() -> String {
  switch AVCaptureDevice.authorizationStatus(for: .audio) {
  case .authorized: return "granted"
  case .denied: return "denied"
  case .restricted: return "restricted"
  default: return "undetermined"
  }
}

func speechState() -> String {
  switch SFSpeechRecognizer.authorizationStatus() {
  case .authorized: return "granted"
  case .denied: return "denied"
  case .restricted: return "restricted"
  default: return "undetermined"
  }
}

func engineName() -> String {
  if #available(macOS 26.0, *) { return "speechanalyzer" }
  return "sfspeech"
}

func permissions() -> [String: Any] {
  let engine = engineName()
  var r: [String: Any] = [
    "mic": micState(),
    // SpeechAnalyzer needs no Speech Recognition permission; only the older engine does.
    "speech": engine == "speechanalyzer" ? "not-needed" : speechState(),
    "engine": engine,
    "smart": smartAvailability(),
    "version": helperVersion,
  ]
  if let rp = responsiblePid(getpid()) { r["responsible"] = rp == getpid() ? "self" : "other" }
  return r
}

func requestPermission(_ what: String, done: @escaping (Result<Any, Error>) -> Void) {
  switch what {
  case "mic":
    AVCaptureDevice.requestAccess(for: .audio) { _ in done(.success(permissions())) }
  case "speech":
    if engineName() == "speechanalyzer" { done(.success(permissions())); return }
    SFSpeechRecognizer.requestAuthorization { _ in done(.success(permissions())) }
  default:
    done(.failure(HelperError("unknown-permission")))
  }
}

// MARK: - The session

/// One dictation. Audio comes from the mic, or from a recorded file in tests. Capture starts at once and
/// is buffered until the recognizer is ready, so the first words are never lost.
final class Session {
  let id: String
  private let lock = NSLock()
  private var recognizer: Recognizer?
  private var pending: [AVAudioPCMBuffer] = []
  private var engine: AVAudioEngine?
  private var stopped = false
  private var filePump: DispatchWorkItem?
  private let t0 = Date()
  private var lastLevel = Date.distantPast
  private var fedMs: Double = 0
  private var onsetFedMs: Double?
  private var firstSent = false
  private var finalized: [String] = []
  private var volatile = ""
  private var accurate: [String] = []

  init(id: String) { self.id = id }

  func elapsedMs() -> Double { Date().timeIntervalSince(t0) * 1000 }

  // Capture ------------------------------------------------------------------------------------

  func startMic() throws {
    let e = AVAudioEngine()
    let input = e.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else { throw HelperError("no-microphone") }
    input.installTap(onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate / 20), format: format) { [weak self] buf, _ in
      self?.receive(buf)
    }
    e.prepare()
    do { try e.start() } catch { throw HelperError("mic-failed") }
    engine = e
  }

  /// Feeds a recorded file in 40 ms pieces. Paced = at talking speed, the way a mic delivers it.
  func startFile(path: String, paced: Bool) throws {
    let file: AVAudioFile
    do { file = try AVAudioFile(forReading: URL(fileURLWithPath: path)) } catch { throw HelperError("fixture-unreadable") }
    let fmt = file.processingFormat
    let chunk = AVAudioFrameCount(fmt.sampleRate * 0.04)
    let item = DispatchWorkItem { [weak self] in
      guard let self else { return }
      let start = Date()
      var sent: Double = 0
      while !self.isStopped {
        guard let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: chunk) else { break }
        do { try file.read(into: buf, frameCount: chunk) } catch { break }
        if buf.frameLength == 0 { break }
        self.receive(buf)
        sent += Double(buf.frameLength) / fmt.sampleRate
        if paced {
          let wait = sent - Date().timeIntervalSince(start)
          if wait > 0 { Thread.sleep(forTimeInterval: wait) }
        }
      }
      if !self.isStopped { emit("fixture-end", ["id": self.id, "fedMs": roundMs(self.fedMsNow())]) }
    }
    filePump = item
    DispatchQueue.global(qos: .userInitiated).async(execute: item)
  }

  private var isStopped: Bool {
    lock.lock()
    defer { lock.unlock() }
    return stopped
  }

  private func fedMsNow() -> Double {
    lock.lock()
    defer { lock.unlock() }
    return fedMs
  }

  private func receive(_ buf: AVAudioPCMBuffer) {
    let frames = Double(buf.frameLength)
    let level = rms(buf)
    lock.lock()
    if stopped { lock.unlock(); return }
    fedMs += frames / buf.format.sampleRate * 1000
    // Speech onset (fixture latency): the first buffer clearly above the room.
    if onsetFedMs == nil, level > 0.012 { onsetFedMs = fedMs - frames / buf.format.sampleRate * 1000 }
    let r = recognizer
    if r == nil { pending.append(buf) }
    let now = Date()
    let sendLevel = now.timeIntervalSince(lastLevel) >= 0.05
    if sendLevel { lastLevel = now }
    lock.unlock()
    r?.feed(buf)
    if sendLevel { emit("level", ["id": id, "v": NSDecimalNumber(string: String(format: "%.3f", mapLevel(level)))]) }
  }

  private func rms(_ buf: AVAudioPCMBuffer) -> Float {
    let n = Int(buf.frameLength)
    guard n > 0 else { return 0 }
    var sum: Float = 0
    if let c = buf.floatChannelData?[0] {
      for i in 0..<n { sum += c[i] * c[i] }
    } else if let c = buf.int16ChannelData?[0] {
      for i in 0..<n { let v = Float(c[i]) / 32768; sum += v * v }
    } else { return 0 }
    return (sum / Float(n)).squareRoot()
  }

  /// RMS to 0...1 on a speech-shaped scale (-55 dBFS is quiet room, -12 dBFS is a loud voice).
  private func mapLevel(_ rms: Float) -> Float {
    guard rms > 0 else { return 0 }
    let db = 20 * log10(rms)
    return max(0, min(1, (db + 55) / 43))
  }

  // Recognizer -----------------------------------------------------------------------------------

  func attach(_ r: Recognizer) {
    lock.lock()
    if stopped { lock.unlock(); Task { await r.cancel() }; return }
    let queued = pending
    pending = []
    for b in queued { r.feed(b) }
    recognizer = r
    lock.unlock()
  }

  func onResult(finalized segment: String?, volatile v: String) {
    lock.lock()
    if let s = segment, !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { finalized.append(s) }
    volatile = v
    let segs = finalized
    let vol = v
    let speech = onsetFedMs
    let fed = fedMs
    let first = !firstSent && (!segs.isEmpty || !vol.trimmingCharacters(in: .whitespaces).isEmpty)
    if first { firstSent = true }
    lock.unlock()
    if first {
      var o: [String: Any] = ["id": id, "t": roundMs(elapsedMs()), "fedMs": roundMs(fed)]
      if let s = speech { o["sinceOnsetMs"] = roundMs(fed - s) }
      emit("first", o)
    }
    emit("partial", ["id": id, "finalized": segs, "volatile": vol, "fedMs": roundMs(fed)])
  }

  /// The accurate recognizer finished a stretch of speech: this is what stays when dictation stops.
  func onAccurate(_ s: String) {
    lock.withLock { if !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { accurate.append(s) } }
  }

  /// Stops capture, finalizes, emits `final`.
  func stop() async -> [String: Any] {
    let began = Date()
    let r = shutCapture()
    if let r { await r.finish() }
    let segs = lock.withLock { accurate.isEmpty ? finalized + (volatile.isEmpty ? [] : [volatile]) : accurate }
    let ms = Date().timeIntervalSince(began) * 1000
    emit("final", ["id": id, "segments": segs, "stopMs": roundMs(ms)])
    return ["stopMs": roundMs(ms)]
  }

  func cancel() async {
    let r = shutCapture()
    if let r { await r.cancel() }
  }

  private func shutCapture() -> Recognizer? {
    lock.lock()
    stopped = true
    let r = recognizer
    lock.unlock()
    filePump?.cancel()
    if let e = engine {
      e.inputNode.removeTap(onBus: 0)
      e.stop()
    }
    engine = nil
    return r
  }
}

protocol Recognizer: AnyObject {
  func feed(_ buffer: AVAudioPCMBuffer)
  func finish() async
  func cancel() async
}

// MARK: - Commands

let current = SessionBox()

final class SessionBox {
  private let lock = NSLock()
  private var s: Session?
  func set(_ v: Session?) { lock.lock(); s = v; lock.unlock() }
  func get() -> Session? { lock.lock(); defer { lock.unlock() }; return s }
  func take(id: String) -> Session? {
    lock.lock(); defer { lock.unlock() }
    guard s?.id == id else { return nil }
    let v = s
    s = nil
    return v
  }
}

func respond(_ id: Int, _ began: Date, _ r: Result<Any, Error>) {
  let ms = roundMs(Date().timeIntervalSince(began) * 1000)
  switch r {
  case .success(let v):
    writeLine(["id": id, "ok": true, "result": v, "ms": ms])
  case .failure(let e):
    writeLine(["id": id, "ok": false, "error": (e as? HelperError)?.code ?? "failed", "ms": ms])
  }
}

func startSession(_ req: [String: Any]) async throws -> Any {
  guard let id = req["session"] as? String else { throw HelperError("no-session") }
  if let old = current.get() { await old.cancel() }
  let session = Session(id: id)
  current.set(session)
  let locale = req["locale"] as? String ?? "auto"
  do {
    if let file = req["file"] as? String {
      try session.startFile(path: file, paced: req["paced"] as? Bool ?? true)
    } else {
      guard micState() == "granted" else { throw HelperError("mic-denied") }
      try session.startMic()
    }
    let startedMs = session.elapsedMs()
    emit("started", ["id": id, "t": roundMs(startedMs)])
    let rec = try await makeRecognizer(locale: locale, session: session, hints: req["hints"] as? [String] ?? [])
    session.attach(rec)
    return ["locale": rec is NamedLocale ? (rec as! NamedLocale).localeName : locale, "readyMs": roundMs(session.elapsedMs())] as [String: Any]
  } catch {
    await session.cancel()
    current.set(nil)
    throw error
  }
}

func handle(_ req: [String: Any]) {
  let id = req["id"] as? Int ?? -1
  let began = Date()
  let cmd = req["cmd"] as? String ?? ""
  let finish: (Result<Any, Error>) -> Void = { respond(id, began, $0) }
  switch cmd {
  case "ping":
    finish(.success(["pong": true, "version": helperVersion]))
  case "perms":
    finish(.success(permissions()))
  case "request":
    requestPermission(req["what"] as? String ?? "", done: finish)
  case "start":
    Task { do { finish(.success(try await startSession(req))) } catch { finish(.failure(error)) } }
  case "stop":
    Task {
      guard let s = current.take(id: req["session"] as? String ?? "") else { return finish(.failure(HelperError("no-session"))) }
      finish(.success(await s.stop()))
    }
  case "cancel":
    Task {
      guard let s = current.take(id: req["session"] as? String ?? "") else { return finish(.success([:])) }
      await s.cancel()
      finish(.success([:]))
    }
  case "warm":
    Task {
      await warmRecognizer(locale: req["locale"] as? String ?? "auto")
      finish(.success(["warm": true]))
    }
  case "smart-warm":
    smartWarm(req)
    finish(.success(["warm": true]))
  case "format":
    Task { do { finish(.success(try await smartFormat(req))) } catch { finish(.failure(error)) } }
  default:
    finish(.failure(HelperError("unknown-command")))
  }
}

// A helper with no windows is "background" to macOS unless it says otherwise: dictation is latency-critical work.
var latencyActivity: NSObjectProtocol?

func serve() -> Never {
  setvbuf(stdout, nil, _IONBF, 0)
  latencyActivity = ProcessInfo.processInfo.beginActivity(options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical], reason: "Helm dictation")
  let reader = Thread {
    while let line = readLine(strippingNewline: true) {
      guard let data = line.data(using: .utf8),
        let req = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
      else { continue }
      handle(req)
    }
    exit(0)
  }
  reader.start()
  dispatchMain()
}

let env = ProcessInfo.processInfo.environment
if env["HELM_DICTATION_CHILD"] == nil && env["HELM_DICTATION_NO_DISCLAIM"] != "1" {
  runDisclaimed()
}
serve()
