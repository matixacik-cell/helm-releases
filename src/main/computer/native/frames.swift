import CoreGraphics
import CoreImage
import CoreMedia
import Foundation
import ScreenCaptureKit

// One queue owns the filter, sample callbacks and encoder. No work on the AX
// or command queues, no retained pixel buffers and no unbounded encode jobs.
final class FrameWatch: NSObject, SCStreamOutput, SCStreamDelegate {
  private let queue = DispatchQueue(label: "helm.computer.frames", qos: .userInitiated)
  private let app: AppRef?
  private let token: String
  private let exclude: Set<CGWindowID>
  private let context = CIContext(options: [.cacheIntermediates: false])
  private var timer: DispatchSourceTimer?
  private var capture: SCStream?
  private var generation = 0
  private var target: CGWindowID?
  private var bounds = CGRect.zero
  private var last = Data()
  private var lastTime = -Double.infinity

  init(_ app: AppRef?, _ token: String, _ exclude: [CGWindowID]) {
    self.app = app
    self.token = token
    self.exclude = Set(exclude)
    super.init()
    let timer = DispatchSource.makeTimerSource(queue: queue)
    self.timer = timer
    timer.setEventHandler { [weak self] in self?.refresh() }
    timer.schedule(deadline: .now(), repeating: .milliseconds(250), leeway: .milliseconds(20))
    timer.resume()
  }

  func close() {
    queue.sync { stop() }
  }

  private func stop() {
    timer?.cancel()
    timer = nil
    reset()
  }

  private func reset() {
    generation += 1
    capture?.stopCapture { _ in }
    capture = nil
    last.removeAll()
    target = nil
    writeLine(["event": "frame_reset", "watch": token])
  }

  // Follow the front window of the permitted process even if it supplies
  // no accessibility events. Never broaden a missing window to the display.
  private func refresh() {
    guard timer != nil else { return }
    guard CGPreflightScreenCaptureAccess(), app?.alive != false else { stop(); return }
    var id = CGMainDisplayID()
    var rect = CGDisplayBounds(id)
    if let app {
      let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
      guard let w = list?.first(where: {
        guard $0[kCGWindowOwnerPID as String] as? pid_t == app.pid, $0[kCGWindowLayer as String] as? Int == 0,
          let b = $0[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b) else { return false }
        return r.width > 40 && r.height > 40
      }), let n = w[kCGWindowNumber as String] as? CGWindowID,
        let b = w[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b)
      else { if target != nil { reset() }; return }
      id = n
      rect = r
    }
    let changed = id != target || rect.size != bounds.size
    bounds = rect
    guard changed else { return }
    if target != nil { reset() }
    target = id
    let version = generation
    SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: true) { [weak self] content, _ in
      self?.queue.async { [weak self] in
        guard let self, version == self.generation else { return }
        guard let content else { self.stop(); return }
        self.start(content)
      }
    }
  }

  private func start(_ content: SCShareableContent) {
    let filter: SCContentFilter
    if let app {
      guard let w = content.windows.first(where: { $0.windowID == target && $0.owningApplication?.processID == app.pid })
      else { reset(); return }
      filter = SCContentFilter(desktopIndependentWindow: w)
    } else {
      guard let d = content.displays.first(where: { $0.displayID == target }) else { stop(); return }
      filter = SCContentFilter(display: d, excludingWindows: content.windows.filter { exclude.contains($0.windowID) })
    }
    let cfg = SCStreamConfiguration()
    let scale = min(2, 1280 / max(bounds.width, bounds.height))
    cfg.width = max(2, Int((bounds.width * scale).rounded()))
    cfg.height = max(2, Int((bounds.height * scale).rounded()))
    cfg.minimumFrameInterval = CMTime(value: 1, timescale: 4)
    cfg.queueDepth = 3
    cfg.pixelFormat = kCVPixelFormatType_32BGRA
    cfg.showsCursor = false
    cfg.capturesAudio = false
    cfg.scalesToFit = true
    if #available(macOS 14, *) {
      cfg.ignoreShadowsSingleWindow = true
      cfg.preservesAspectRatio = false
      cfg.shouldBeOpaque = true
    }
    let stream = SCStream(filter: filter, configuration: cfg, delegate: self)
    do { try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue) }
    catch { stop(); return }
    capture = stream
    stream.startCapture { [weak self, weak stream] error in
      if let error, let stream { self?.stream(stream, didStopWithError: error) }
    }
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    queue.async { [weak self] in
      if self?.capture === stream { self?.stop() }
    }
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    guard stream === capture, type == .screen, sample.isValid,
      let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
      let raw = attachments.first?[.status] as? Int, let status = SCFrameStatus(rawValue: raw) else { return }
    if status == .blank || status == .suspended || status == .stopped {
      if !last.isEmpty { last.removeAll(); writeLine(["event": "frame_reset", "watch": token]) }
      return
    }
    guard status == .complete, let buffer = sample.imageBuffer, let target else { return }
    let now = uptimeMs()
    let pts = sample.presentationTimeStamp.seconds * 1000
    let captured = pts.isFinite && pts > 0 && pts <= now ? pts : now
    guard captured > lastTime, let pixels = changedPixels(buffer, last) else { return }
    let image = CIImage(cvPixelBuffer: buffer)
    let quality = CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String)
    guard let jpeg = context.jpegRepresentation(of: image, colorSpace: CGColorSpaceCreateDeviceRGB(), options: [quality: 0.7]) else { return }
    last = pixels
    lastTime = captured
    var event: [String: Any] = ["event": "frame", "watch": token, "captured_ms": captured,
      "width": CVPixelBufferGetWidth(buffer), "height": CVPixelBufferGetHeight(buffer),
      "frame": [bounds.minX, bounds.minY, bounds.width, bounds.height], "jpeg": jpeg.base64EncodedString()]
    if let app { event["app"] = appInfo(app); event["window"] = Int(target) }
    else { event["display"] = Int(target) }
    writeLine(event)
  }
}

// Compare to the last emitted frame, so small changes accumulate. A dozen
// samples on a 3px grid changing by 24 levels in one channel can be a button.
private func changedPixels(_ buffer: CVPixelBuffer, _ prior: Data) -> Data? {
  guard CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { return nil }
  defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
  guard let base = CVPixelBufferGetBaseAddress(buffer) else { return nil }
  let w = CVPixelBufferGetWidth(buffer), h = CVPixelBufferGetHeight(buffer)
  let strideBytes = CVPixelBufferGetBytesPerRow(buffer)
  let count = ((w + 2) / 3) * ((h + 2) / 3) * 3
  var result = Data(count: count)
  var changed = prior.count == count ? 0 : 12
  result.withUnsafeMutableBytes { (out: UnsafeMutableRawBufferPointer) in
    prior.withUnsafeBytes { (old: UnsafeRawBufferPointer) in
      var i = 0
      for y in stride(from: 0, to: h, by: 3) {
        let row = base.advanced(by: y * strideBytes).assumingMemoryBound(to: UInt8.self)
        for x in stride(from: 0, to: w * 4, by: 12) {
          var different = false
          for channel in 0..<3 {
            let b = row[x + channel]
            out[i] = b
            if changed < 12 && abs(Int(old[i]) - Int(b)) >= 24 { different = true }
            i += 1
          }
          if different { changed += 1 }
        }
      }
    }
  }
  return changed >= 12 ? result : nil
}

// Exercise the actual change filter without touching ScreenCaptureKit or a display.
func frameFixture() -> Never {
  var pixel: CVPixelBuffer?
  guard CVPixelBufferCreate(nil, 65, 38, kCVPixelFormatType_32BGRA, nil, &pixel) == kCVReturnSuccess,
    let buffer = pixel else { exit(1) }
  var prior = Data()
  func send(_ level: UInt8, _ samples: Int) -> Bool {
    CVPixelBufferLockBaseAddress(buffer, [])
    let base = CVPixelBufferGetBaseAddress(buffer)!
    memset(base, 0, CVPixelBufferGetBytesPerRow(buffer) * CVPixelBufferGetHeight(buffer))
    for i in 0..<samples { base.storeBytes(of: level, toByteOffset: i * 12, as: UInt8.self) }
    CVPixelBufferUnlockBaseAddress(buffer, [])
    guard let changed = changedPixels(buffer, prior) else { return false }
    prior = changed
    return true
  }
  writeLine(["emitted": [send(0, 0), send(0, 0), send(255, 1), send(15, 12), send(24, 12), send(24, 12)]], timed: false)
  exit(0)
}
