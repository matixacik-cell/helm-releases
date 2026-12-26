// The smart pass: Apple's on-device model (macOS 26+, Apple Intelligence on). Runs once, after
// dictation stops. Never the Private Cloud Compute model. The guard that decides whether Helm uses
// the answer lives in src/shared/dictation-smart.ts.
import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

func smartAvailability() -> String {
  #if canImport(FoundationModels)
  if #available(macOS 26.0, *) {
    switch SystemLanguageModel.default.availability {
    case .available: return "available"
    case .unavailable(.appleIntelligenceNotEnabled): return "off"
    case .unavailable(.modelNotReady): return "not-ready"
    default: return "unsupported"
    }
  }
  #endif
  return "unsupported"
}

#if canImport(FoundationModels)
@available(macOS 26.0, *)
func buildTranscript(_ req: [String: Any]) -> Transcript {
  var entries: [Transcript.Entry] = [
    .instructions(Transcript.Instructions(segments: [.text(Transcript.TextSegment(content: req["system"] as? String ?? ""))], toolDefinitions: []))
  ]
  for ex in req["examples"] as? [[String: String]] ?? [] {
    entries.append(.prompt(Transcript.Prompt(segments: [.text(Transcript.TextSegment(content: ex["user"] ?? ""))])))
    entries.append(.response(Transcript.Response(assetIDs: [], segments: [.text(Transcript.TextSegment(content: ex["assistant"] ?? ""))])))
  }
  return Transcript(entries: entries)
}
#endif

#if canImport(FoundationModels)
/// One prepared session per prompt: the model loads the long instructions ahead of time (a session answers only once, so a used one is replaced).
@available(macOS 26.0, *)
final class SmartSlot: @unchecked Sendable {
  let lock = NSLock()
  var key = ""
  var session: LanguageModelSession?
}
@available(macOS 26.0, *)
let smartSlot = SmartSlot()

func prefixKey(_ req: [String: Any]) -> String {
  (req["system"] as? String ?? "") + String(describing: req["examples"] ?? "")
}

@available(macOS 26.0, *)
func prepareSession(_ req: [String: Any], key: String) {
  let session = LanguageModelSession(model: SystemLanguageModel.default, tools: [], transcript: buildTranscript(req))
  session.prewarm()
  smartSlot.lock.withLock {
    smartSlot.key = key
    smartSlot.session = session
  }
}

@available(macOS 26.0, *)
func takeSession(_ req: [String: Any], key: String) -> LanguageModelSession {
  let ready: LanguageModelSession? = smartSlot.lock.withLock {
    defer { smartSlot.session = nil }
    return smartSlot.key == key ? smartSlot.session : nil
  }
  return ready ?? LanguageModelSession(model: SystemLanguageModel.default, tools: [], transcript: buildTranscript(req))
}
#endif

func smartWarm(_ req: [String: Any]) {
  #if canImport(FoundationModels)
  guard #available(macOS 26.0, *), case .available = SystemLanguageModel.default.availability else { return }
  prepareSession(req, key: prefixKey(req))
  #endif
}

func smartFormat(_ req: [String: Any]) async throws -> [String: Any] {
  #if canImport(FoundationModels)
  guard #available(macOS 26.0, *) else { throw HelperError("smart-unavailable") }
  guard case .available = SystemLanguageModel.default.availability else { throw HelperError("smart-unavailable") }
  let key = prefixKey(req)
  let session = takeSession(req, key: key)
  // Ready for the next dictation, once this one is done.
  defer { prepareSession(req, key: key) }
  let began = Date()
  do {
    let options = GenerationOptions(sampling: .greedy, temperature: 0, maximumResponseTokens: req["maxTokens"] as? Int ?? 800)
    let r = try await session.respond(to: req["prompt"] as? String ?? "", options: options)
    return ["text": r.content, "modelMs": roundMs(Date().timeIntervalSince(began) * 1000)]
  } catch let e as LanguageModelSession.GenerationError {
    switch e {
    case .guardrailViolation: throw HelperError("guardrail")
    case .refusal: throw HelperError("refusal")
    case .rateLimited: throw HelperError("rate-limited")
    case .exceededContextWindowSize: throw HelperError("too-long")
    case .unsupportedLanguageOrLocale: throw HelperError("language")
    default: throw HelperError("model-failed")
    }
  } catch { throw HelperError("model-failed") }
  #else
  throw HelperError("smart-unavailable")
  #endif
}
