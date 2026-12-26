// Fixed in-memory test buffers. No screen APIs, GUI or files.
import CoreGraphics
import Foundation
import ImageIO

for i in 0..<20 {
  let width = [1280, 960, 800, 640][i % 4]
  let height = [720, 640, 800, 480][i % 4]
  let x = 70 + (i * 193 + 271) % (width - 110)
  let y = 55 + (i * 137 + 109) % (height - 90)
  let radius = [13, 19, 24, 16, 20][i % 5]
  func paint(_ hit: Bool) -> String {
    let c = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    c.translateBy(x: 0, y: CGFloat(height))
    c.scaleBy(x: 1, y: -1)
    c.setFillColor(gray: i % 3 == 1 ? 0.12 : 0.94, alpha: 1)
    c.fill(CGRect(x: 0, y: 0, width: width, height: height))
    c.setFillColor(gray: 0.35, alpha: 1)
    c.fill(CGRect(x: 0, y: 0, width: width, height: 24))
    c.fill(CGRect(x: 0, y: 0, width: 40, height: height))
    for j in 0..<16 {
      c.setFillColor(red: 0.1, green: 0.44, blue: 0.9, alpha: 1)
      c.fillEllipse(in: CGRect(x: 50 + (j*119+i*53) % (width-100), y: 40 + (j*83+i*67) % (height-90), width: 30, height: 30))
    }
    c.setFillColor(red: hit ? 0 : 1, green: hit ? 0.8 : 0, blue: 0, alpha: 1)
    c.fillEllipse(in: CGRect(x: x-radius, y: y-radius, width: radius*2, height: radius*2))
    let data = NSMutableData()
    let destination = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil)!
    CGImageDestinationAddImage(destination, c.makeImage()!, [kCGImageDestinationLossyCompressionQuality: 0.7] as CFDictionary)
    precondition(CGImageDestinationFinalize(destination))
    return data.base64EncodedString()
  }
  print([width, height, x, y, radius].map(String.init).joined(separator: " "), paint(false), paint(true))
}
