// The two on-device recognizers behind one small protocol, chosen by macOS version.
import AVFoundation
import Foundation
import Speech

protocol NamedLocale { var localeName: String { get } }

/// "auto" = the first of the Mac's preferred languages with an on-device model.
func resolveLocale(_ requested: String) -> Locale {
  if requested != "auto" { return Locale(identifier: requested) }
  return Locale(identifier: Locale.preferredLanguages.first ?? "en-US")
}

@available(macOS 26.0, *)
func candidateLocales(_ requested: String) -> [Locale] {
  if requested != "auto" { return [Locale(identifier: requested)] }
  return Locale.preferredLanguages.map { Locale(identifier: $0) } + [Locale(identifier: "en-US")]
}

/// One or two modules on the same audio. `live` (DictationTranscriber) puts words on screen soonest (first word
/// about 0.56 s into speech, a new update every ~240 ms); `accurate` (SpeechTranscriber) punctuates and hears names
/// better but first reports after about a second, so its text replaces the live text when dictation stops.
/// Languages only one of them has (Slovak) use that one alone.
@available(macOS 26.0, *)
struct Picked {
  let live: any SpeechModule
  let accurate: SpeechTranscriber?
  let locale: Locale
  var modules: [any SpeechModule] { accurate.map { [live, $0] } ?? [live] }
}

@available(macOS 26.0, *)
func pickModules(_ requested: String) async throws -> Picked {
  for loc in candidateLocales(requested) {
    let dict = await DictationTranscriber.supportedLocale(equivalentTo: loc)
    let speech = await SpeechTranscriber.supportedLocale(equivalentTo: loc)
    if let d = dict {
      let live = DictationTranscriber(locale: d, preset: .progressiveLongDictation)
      if let sp = speech {
        return Picked(live: live, accurate: SpeechTranscriber(locale: sp, transcriptionOptions: [], reportingOptions: [.fastResults], attributeOptions: []), locale: d)
      }
      return Picked(live: live, accurate: nil, locale: d)
    }
    if let sp = speech {
      return Picked(live: SpeechTranscriber(locale: sp, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: []), accurate: nil, locale: sp)
    }
  }
  throw HelperError("language-unsupported")
}

@available(macOS 26.0, *)
func allInstalled(_ p: Picked) async -> Bool {
  let id = p.locale.identifier(.bcp47)
  let dict = await DictationTranscriber.installedLocales.contains { $0.identifier(.bcp47) == id }
  let speech = await SpeechTranscriber.installedLocales.contains { $0.identifier(.bcp47) == id }
  if p.live is DictationTranscriber { return dict && (p.accurate == nil || speech) }
  return speech
}

/// A prepared analyzer waiting for the next dictation: the first words then come sooner.
@available(macOS 26.0, *)
final class WarmSlot: @unchecked Sendable {
  var requested = ""
  var picked: Picked?
  var analyzer: SpeechAnalyzer?
  var format: AVAudioFormat?
}
@available(macOS 26.0, *)
let warmSlot = WarmSlot()
let warmLock = NSLock()

func warmRecognizer(locale: String) async {
  guard #available(macOS 26.0, *) else { return }
  do {
    let p = try await pickModules(locale)
    guard await allInstalled(p) else { return } // never download from a warm-up
    let analyzer = SpeechAnalyzer(modules: p.modules)
    let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: p.modules)
    try await analyzer.prepareToAnalyze(in: format)
    warmLock.withLock {
      warmSlot.requested = locale
      warmSlot.picked = p
      warmSlot.analyzer = analyzer
      warmSlot.format = format
    }
  } catch {}
}

func makeRecognizer(locale: String, session: Session, hints: [String] = []) async throws -> Recognizer {
  if #available(macOS 26.0, *) {
    return try await AnalyzerRecognizer.make(locale: locale, session: session, hints: hints)
  }
  return try SFRecognizer(locale: locale, session: session, hints: hints)
}

@available(macOS 26.0, *)
final class AnalyzerRecognizer: Recognizer, NamedLocale, @unchecked Sendable {
  let localeName: String
  private let analyzer: SpeechAnalyzer
  private let input: AsyncStream<AnalyzerInput>.Continuation
  private let target: AVAudioFormat?
  private var converter: AVAudioConverter?
  private var consumers: [Task<Void, Error>] = []
  private let convertLock = NSLock()

  private init(localeName: String, analyzer: SpeechAnalyzer, input: AsyncStream<AnalyzerInput>.Continuation, target: AVAudioFormat?) {
    self.localeName = localeName
    self.analyzer = analyzer
    self.input = input
    self.target = target
  }

  static func make(locale: String, session: Session, hints: [String]) async throws -> AnalyzerRecognizer {
    let slot: (picked: Picked?, analyzer: SpeechAnalyzer?, format: AVAudioFormat?) = warmLock.withLock {
      let s: (picked: Picked?, analyzer: SpeechAnalyzer?, format: AVAudioFormat?) =
        warmSlot.requested == locale ? (warmSlot.picked, warmSlot.analyzer, warmSlot.format) : (nil, nil, nil)
      if s.analyzer != nil { warmSlot.analyzer = nil; warmSlot.picked = nil; warmSlot.requested = "" }
      return s
    }
    let picked: Picked
    var analyzer: SpeechAnalyzer
    var format: AVAudioFormat?
    if let p = slot.picked, let a = slot.analyzer {
      picked = p; analyzer = a; format = slot.format
    } else {
      picked = try await pickModules(locale)
      if !(await allInstalled(picked)) {
        emit("preparing", ["id": session.id, "what": "download", "language": picked.locale.identifier(.bcp47)])
        do {
          if let req = try await AssetInventory.assetInstallationRequest(supporting: picked.modules) { try await req.downloadAndInstall() }
        } catch { throw HelperError("language-download-failed") }
      }
      analyzer = SpeechAnalyzer(modules: picked.modules)
      format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: picked.modules)
    }
    if !hints.isEmpty {
      let context = AnalysisContext()
      context.contextualStrings[.general] = hints
      try? await analyzer.setContext(context)
    }
    let (stream, cont) = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .unbounded)
    let rec = AnalyzerRecognizer(localeName: picked.locale.identifier(.bcp47), analyzer: analyzer, input: cont, target: format)
    if let t = picked.live as? DictationTranscriber {
      rec.consumers.append(Task {
        for try await r in t.results {
          let s = String(r.text.characters)
          if r.isFinal { session.onResult(finalized: s, volatile: "") } else { session.onResult(finalized: nil, volatile: s) }
        }
      })
    } else if let t = picked.live as? SpeechTranscriber {
      rec.consumers.append(Task {
        for try await r in t.results {
          let s = String(r.text.characters)
          if r.isFinal { session.onResult(finalized: s, volatile: "") } else { session.onResult(finalized: nil, volatile: s) }
        }
      })
    }
    if let t = picked.accurate {
      rec.consumers.append(Task {
        for try await r in t.results where r.isFinal { session.onAccurate(String(r.text.characters)) }
      })
    }
    do { try await analyzer.start(inputSequence: stream) } catch { throw HelperError("recognizer-failed") }
    return rec
  }

  func feed(_ buffer: AVAudioPCMBuffer) {
    guard let out = convert(buffer) else { return }
    input.yield(AnalyzerInput(buffer: out))
  }

  private func convert(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
    guard let target else { return buffer }
    if buffer.format == target { return buffer }
    convertLock.lock()
    defer { convertLock.unlock() }
    if converter == nil || converter?.inputFormat != buffer.format {
      converter = AVAudioConverter(from: buffer.format, to: target)
      converter?.primeMethod = .none
    }
    guard let c = converter else { return nil }
    let ratio = target.sampleRate / buffer.format.sampleRate
    let cap = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 32
    guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: cap) else { return nil }
    var given = false
    var err: NSError?
    let status = c.convert(to: out, error: &err) { _, st in
      if given { st.pointee = .noDataNow; return nil }
      given = true
      st.pointee = .haveData
      return buffer
    }
    if status == .error || out.frameLength == 0 { return nil }
    return out
  }

  func finish() async {
    input.finish()
    do { try await analyzer.finalizeAndFinishThroughEndOfInput() } catch { await analyzer.cancelAndFinishNow() }
    for c in consumers { _ = try? await c.value }
  }

  func cancel() async {
    input.finish()
    await analyzer.cancelAndFinishNow()
    for c in consumers { c.cancel() }
  }
}

/// macOS before 26. Rotate Apple's bounded requests inside a single microphone session.
final class SFRecognizer: NSObject, Recognizer, NamedLocale {
  private final class Slice {
    let request = SFSpeechAudioBufferRecognitionRequest()
    var task: SFSpeechRecognitionTask?
    var duration = 0.0
    var words = ""
    var ended = false
  }

  let localeName: String
  private let recognizer: SFSpeechRecognizer
  private weak var session: Session?
  private let hints: [String]
  private let lock = NSLock()
  private let drained = DispatchGroup()
  private let delivery = DispatchQueue(label: "helm.dictation.legacy.results")
  private var slices: [Slice] = []
  private var active: Slice?
  private var stopping = false
  private var cancelled = false

  init(locale: String, session: Session, hints: [String]) throws {
    guard let r = locale == "auto" ? (SFSpeechRecognizer() ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US"))) : SFSpeechRecognizer(locale: Locale(identifier: locale)), r.supportsOnDeviceRecognition else {
      throw HelperError("language-unsupported")
    }
    guard SFSpeechRecognizer.authorizationStatus() == .authorized else { throw HelperError("speech-denied") }
    recognizer = r
    localeName = r.locale.identifier
    self.session = session
    self.hints = hints
    super.init()
    lock.withLock { beginSlice() }
  }

  private func beginSlice() {
    let slice = Slice()
    slice.request.requiresOnDeviceRecognition = true
    slice.request.shouldReportPartialResults = true
    slice.request.addsPunctuation = true
    slice.request.contextualStrings = hints
    active = slice
    slices.append(slice)
    drained.enter()
    slice.task = recognizer.recognitionTask(with: slice.request) { [weak self, weak slice] result, error in
      guard let self, let slice else { return }
      self.receive(slice, words: result?.bestTranscription.formattedString, ended: result?.isFinal == true || error != nil)
    }
  }

  private func receive(_ slice: Slice, words: String?, ended: Bool) {
    lock.withLock {
      guard !cancelled, !slice.ended else { return }
      if let words { slice.words = words }
      slice.ended = ended
      var finalized: [String] = []
      while let first = slices.first, first.ended {
        finalized.append(first.words)
        slices.removeFirst()
      }
      let pending = slices.map(\.words).filter { !$0.isEmpty }.joined(separator: " ")
      // Deliver outside both the capture lock and Session's own lock, in slice order.
      let committed = finalized
      delivery.async { [weak session = self.session] in
        for words in committed { session?.onResult(finalized: words, volatile: pending) }
        if committed.isEmpty { session?.onResult(finalized: nil, volatile: pending) }
      }
      if ended { drained.leave() }
    }
  }

  func feed(_ buffer: AVAudioPCMBuffer) {
    let work: (end: Slice?, next: Slice?) = lock.withLock {
      guard !stopping else { return (nil, nil) }
      let old = active
      let rotate = old == nil || old?.ended == true || (old?.duration ?? 0) >= 50
      if rotate { beginSlice() }
      active?.duration += Double(buffer.frameLength) / buffer.format.sampleRate
      return (rotate && old?.ended == false ? old : nil, active)
    }
    work.end?.request.endAudio()
    work.next?.request.append(buffer)
  }

  func finish() async {
    let tail: Slice? = lock.withLock {
      stopping = true
      return active?.ended == false ? active : nil
    }
    tail?.request.endAudio()
    await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
      DispatchQueue.global().async {
        _ = self.drained.wait(timeout: .now() + 2.5)
        self.delivery.async { c.resume() }
      }
    }
  }

  func cancel() async {
    let tasks = lock.withLock {
      stopping = true
      cancelled = true
      let open = slices.filter { !$0.ended }
      for _ in open { drained.leave() }
      slices = []
      active = nil
      return open.compactMap(\.task)
    }
    for task in tasks { task.cancel() }
  }
}
