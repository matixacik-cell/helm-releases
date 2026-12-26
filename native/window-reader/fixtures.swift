// Test files only. Draw directly to bitmap memory, never a screen or window.
import AppKit

let output = URL(fileURLWithPath: CommandLine.arguments[1])
for (name, scale, dark, small) in [("light", 1, false, false), ("dark", 1, true, false), ("small", 1, false, true), ("retina", 2, true, false)] {
    let w = 1152, h = 720
    let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w * scale, pixelsHigh: h * scale, bitsPerSample: 8,
        samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    bitmap.size = NSSize(width: w, height: h)
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
    func fill(_ x: Int, _ y: Int, _ width: Int, _ height: Int, _ gray: CGFloat) {
        NSColor(white: dark ? 1 - gray : gray, alpha: 1).setFill()
        NSRect(x: x, y: h - y - height, width: width, height: height).fill()
    }
    var truth = [[String: Any]]()
    func label(_ text: String, _ x: Int, _ y: Int, _ size: CGFloat = 15) {
        let font = NSFont.systemFont(ofSize: small ? 10 : size)
        let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: NSColor(white: dark ? 0.94 : 0.09, alpha: 1)]
        let bounds = (text as NSString).size(withAttributes: attrs)
        (text as NSString).draw(at: NSPoint(x: CGFloat(x), y: CGFloat(h - y) - bounds.height), withAttributes: attrs)
        truth.append(["text": text, "x": (CGFloat(x) + bounds.width/2) * CGFloat(scale), "y": (CGFloat(y) + bounds.height/2) * CGFloat(scale)])
    }
    fill(0, 0, w, h, 0.97)
    fill(0, 0, 245, h, 0.91)
    fill(7, 126, 230, 36, 0.79)
    fill(270, 635, 860, 62, 0.88)
    label("Search conversations", 22, 24)
    label("Direct Messages", 22, 80, 18)
    for (i, title) in ["Latest chat", "Design team", "Weekend plans", "Untitled project", "MakerWorld", "Bambu Studio", "Joe Bart", "Weather", "Shared models", "System Settings", "Voice and Video", "Archive"].enumerated() {
        label(title, 24, 136 + i * 42)
    }
    label("Design review", 290, 20, 20)
    label("Files", 920, 24)
    label("Members", 1030, 24)
    for (i, message) in ["Did you see the new version?", "I moved the window to the left.", "Open the newest attachment", "Here is the image from this morning.", "Latest image", "Show all attachments"].enumerated() {
        label(message, 320, 100 + i * 80)
    }
    label("Type a message", 298, 659)
    label("Send", 1050, 659)
    NSGraphicsContext.current = nil
    try bitmap.representation(using: .jpeg, properties: [.compressionFactor: 0.68])!.write(to: output.appendingPathComponent(name + ".jpg"))
    try JSONSerialization.data(withJSONObject: truth).write(to: output.appendingPathComponent(name + ".json"))
}
