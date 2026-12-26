import Foundation
import CoreText
import ImageIO
import Vision

// One private stdin stream per Helm. No screen APIs, UI, network or file writes.
struct Line: Encodable {
    let text: String
    let x, y, w, h: Int
}
struct Read: Encodable {
    let lines: [Line]
    let ms: Int
}
struct Request: Decodable {
    let path: String?
    let fast: Bool?
    let warm: Bool?
}

func read(_ path: String, accurate: Bool) throws -> Read {
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
        throw CocoaError(.fileReadCorruptFile)
    }
    return try recognize(image, accurate: accurate)
}

func recognize(_ image: CGImage, accurate: Bool) throws -> Read {
    let start = ProcessInfo.processInfo.systemUptime
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = accurate ? .accurate : .fast
    request.usesLanguageCorrection = false
    request.minimumTextHeight = 0.006
    try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
    let lines = (request.results ?? []).prefix(500).compactMap { item -> Line? in
        guard let candidate = item.topCandidates(1).first, candidate.confidence >= 0.25 else { return nil }
        let box = VNImageRectForNormalizedRect(item.boundingBox, image.width, image.height)
        return Line(text: String(candidate.string.prefix(250)), x: Int(box.minX),
                    y: max(0, image.height - Int(ceil(box.maxY))), w: Int(ceil(box.width)), h: Int(ceil(box.height)))
    }
    return Read(lines: lines, ms: Int((ProcessInfo.processInfo.systemUptime - start) * 1000))
}

func warm() throws {
    guard let canvas = CGContext(data: nil, width: 256, height: 64, bitsPerComponent: 8, bytesPerRow: 0,
                                 space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return }
    canvas.setFillColor(CGColor(gray: 1, alpha: 1))
    canvas.fill(CGRect(x: 0, y: 0, width: 256, height: 64))
    let line = NSAttributedString(string: "Window text", attributes: [
        NSAttributedString.Key(kCTFontAttributeName as String): CTFontCreateWithName("Menlo" as CFString, 22, nil),
        NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(gray: 0, alpha: 1)
    ])
    canvas.textPosition = CGPoint(x: 12, y: 20)
    CTLineDraw(CTLineCreateWithAttributedString(line), canvas)
    if let image = canvas.makeImage() { _ = try recognize(image, accurate: false) }
}

while let input = readLine() {
    autoreleasepool {
        let data: Data
        do {
            let bytes = Data(input.utf8)
            let decoder = JSONDecoder()
            if let request = try? decoder.decode(Request.self, from: bytes) {
                if request.warm == true {
                    try warm()
                    data = Data("null".utf8)
                } else if let path = request.path {
                    data = try JSONEncoder().encode(read(path, accurate: request.fast != true))
                } else { data = Data("null".utf8) }
            } else {
                let path = try decoder.decode(String.self, from: bytes)
                data = try JSONEncoder().encode(read(path, accurate: CommandLine.arguments.contains("--accurate")))
            }
        } catch { data = Data("null".utf8) }
        FileHandle.standardOutput.write(data + Data([10]))
    }
}
