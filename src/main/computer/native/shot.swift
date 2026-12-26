// Screenshots through ScreenCaptureKit (macOS 14+): one window, or the whole screen,
// scaled to a 1024 px long side by default and saved as a JPEG where Helm asked.
// The answer says where on screen the picture was taken (`frame`, in points, and the window's id): a picture is
// smaller than the window and starts at the window's corner, so Helm needs both to turn a spot in it into a click.
import AppKit
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

@available(macOS 14.0, *)
private func frontCaptureWindow(_ windows: [SCWindow], pid: pid_t) -> SCWindow? {
  let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  let ids = Set(windows.map(\.windowID))
  for entry in list {
    guard entry[kCGWindowOwnerPID as String] as? pid_t == pid,
          let id = entry[kCGWindowNumber as String] as? CGWindowID, ids.contains(id) else { continue }
    return windows.first { $0.windowID == id }
  }
  return nil
}

func takeShot(_ req: [String: Any], job: Job, sample: ((CGImage, CGRect) throws -> Void)? = nil, exactWindow: CGWindowID? = nil, sharp: Bool = false) throws -> [String: Any] {
  guard #available(macOS 14.0, *) else { throw HelperError("Screenshots need macOS 14 or newer.") }
  // Never ask macOS from here: the Settings page's button does that (it shows a system prompt).
  guard CGPreflightScreenCaptureAccess() else { throw HelperError("NO_SCREEN_RECORDING") }
  let out = req["out"] as? String ?? ""
  guard sample != nil || !out.isEmpty else { throw HelperError("shot needs out (a file path)") }
  let maxSide = CGFloat(max(320, min(2560, num(req["max"]) ?? 1024)))
  let quality = max(0.3, min(0.95, num(req["quality"]) ?? 0.68))
  let exclude = Set((req["exclude_windows"] as? [Any] ?? []).compactMap { num($0).map { CGWindowID($0) } })
  let wantScreen = req["screen"] as? Bool ?? false
  let ref: AppRef? = wantScreen ? nil : try findApp(req["app"] as? String)
  let windowQuery = (req["window"] as? String)?.lowercased()

  var image: CGImage?
  var failure: String?
  var label = ""
  var frame = CGRect.null
  var windowId: CGWindowID?
  let done = DispatchSemaphore(value: 0)
  Task {
    defer { done.signal() }
    do {
      let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
      let filter: SCContentFilter
      var size: CGSize
      if let ref {
        let wins = content.windows.filter { $0.owningApplication?.processID == ref.pid && $0.windowLayer == 0 && $0.frame.width > 40 && $0.frame.height > 40 }
        let pick = if let exactWindow {
          wins.first { $0.windowID == exactWindow }
        } else if req["front_window"] as? Bool == true {
          isInFront(ref.pid) ? frontCaptureWindow(wins, pid: ref.pid) : nil
        } else if let windowQuery {
          wins.first { ($0.title ?? "").lowercased().contains(windowQuery) }
        } else {
          wins.first { $0.isActive } ?? wins.max { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }
        }
        guard let w = pick else {
          failure = windowQuery.map { "\(ref.name) has no on-screen window matching \($0)." }
            ?? "\(ref.name) has no window on screen to photograph."
          return
        }
        filter = SCContentFilter(desktopIndependentWindow: w)
        size = w.frame.size
        frame = w.frame
        windowId = w.windowID
        label = "\(ref.name) · \(w.title ?? "")"
      } else {
        guard let display = content.displays.first(where: { $0.displayID == num(req["display"]).map { CGDirectDisplayID($0) } ?? CGMainDisplayID() }) ?? content.displays.first else {
          failure = "No screen found."
          return
        }
        let skip = content.windows.filter { exclude.contains($0.windowID) }
        filter = SCContentFilter(display: display, excludingWindows: skip)
        size = CGSize(width: display.width, height: display.height)
        frame = display.frame
        label = "Screen"
      }
      let longest = max(size.width, size.height)
      let scale = if sharp {
        CGFloat(filter.pointPixelScale)
      } else if ref != nil, req["retina"] as? Bool == true {
        min(CGFloat(filter.pointPixelScale), 4096 / longest)
      } else {
        min(1, maxSide / longest)
      }
      let cfg = SCStreamConfiguration()
      cfg.width = Int((size.width * scale * 2).rounded()) / 2 * 1
      cfg.height = Int((size.height * scale * 2).rounded()) / 2 * 1
      cfg.showsCursor = false
      cfg.capturesAudio = false
      image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
      if let windowId { job.camera = WindowCamera(window: windowId, filter: filter, config: cfg) }
    } catch {
      failure = error.localizedDescription
    }
  }
  while done.wait(timeout: .now() + 0.05) == .timedOut { try job.check() }
  if let failure { throw HelperError(failure) }
  guard let img = image else { throw HelperError("The screenshot came back empty.") }
  if let sample { try sample(img, frame); return [:] }
  let url = URL(fileURLWithPath: out)
  try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
  guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { throw HelperError("Could not save the screenshot.") }
  CGImageDestinationAddImage(dest, img, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
  guard CGImageDestinationFinalize(dest) else { throw HelperError("Could not save the screenshot.") }
  let bytes = (try? FileManager.default.attributesOfItem(atPath: out)[.size] as? Int) ?? 0
  var result: [String: Any] = ["path": out, "width": img.width, "height": img.height, "bytes": bytes, "label": label]
  if !frame.isNull { result["frame"] = [frame.origin.x, frame.origin.y, frame.width, frame.height] }
  if req["paper"] as? Bool == true, let found = Paper(try Picture(img)).find(least: CGSize(width: 160, height: 120)) {
    result["paper"] = [found.minX, found.minY, found.width, found.height]
  }
  if let windowId {
    result["window"] = Int(windowId)
    // A click aimed at this picture is checked against it (pixels.swift).
    result["picture"] = seenPictures.add(img, windowId, job.camera)
  }
  if let ref { result["app"] = appInfo(ref) }
  return result
}
