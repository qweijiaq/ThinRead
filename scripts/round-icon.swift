import AppKit
import Foundation

// usage: round-icon.swift <src.png> <dst.png>
//
// 参数缺失时旧代码直接 `CommandLine.arguments[1]`，会以
// 「Swift runtime failure: Index out of range」崩溃、没有任何用法提示。
let args = CommandLine.arguments
guard args.count >= 3 else {
    FileHandle.standardError.write("usage: round-icon.swift <src.png> <dst.png>\n".data(using: .utf8)!)
    exit(2)
}
let src = args[1]
let dst = args[2]

func fail(_ message: String, code: Int32) -> Never {
    FileHandle.standardError.write("round-icon.swift: \(message)\n".data(using: .utf8)!)
    exit(code)
}

guard let image = NSImage(contentsOfFile: src) else { fail("cannot read \(src)", code: 1) }
var proposed = NSRect(x: 0, y: 0, width: 1024, height: 1024)
guard let cg = image.cgImage(forProposedRect: &proposed, context: nil, hints: nil) else {
    fail("cannot decode image \(src)", code: 1)
}

// 原图的金色圆角边框在 72..952 之间（以 1024×1024 像素为基准）；裁掉外面的深色方形底。
// cgImage(forProposedRect:) 返回的是像素尺寸，与 point 尺寸在 DPI≠72 时并不一致，
// 所以按实际像素尺寸换算裁剪框；比例不符就报错，避免产出一个尺寸错误却「成功」的图标。
let baseSide: CGFloat = 1024
guard cg.width == cg.height else {
    fail("source is not square: \(cg.width)x\(cg.height)", code: 1)
}
let ratio = CGFloat(cg.width) / baseSide
if cg.width != Int(baseSide) {
    FileHandle.standardError.write("warning: source is \(cg.width)x\(cg.height), scaling crop rect by \(ratio)\n".data(using: .utf8)!)
}
let cropRect = CGRect(x: 72 * ratio, y: 72 * ratio, width: 880 * ratio, height: 880 * ratio).integral
guard let crop = cg.cropping(to: cropRect) else {
    fail("crop failed: \(cropRect) outside \(cg.width)x\(cg.height)", code: 1)
}

let side = 1024
let inset: CGFloat = 100
let content: CGFloat = 824
let radius: CGFloat = 170

guard let rep = NSBitmapImageRep(
  bitmapDataPlanes: nil,
  pixelsWide: side,
  pixelsHigh: side,
  bitsPerSample: 8,
  samplesPerPixel: 4,
  hasAlpha: true,
  isPlanar: false,
  colorSpaceName: .deviceRGB,
  bytesPerRow: 0,
  bitsPerPixel: 0
) else { fail("cannot allocate \(side)x\(side) bitmap", code: 1) }

// 上下文建不起来时，下面的 clear fill / addClip / draw 在 AppKit 里全是静默空操作，
// 旧代码会照样写出全透明的 build/icon.png 并打印成功（图标在 Dock 里看不见）。
guard let context = NSGraphicsContext(bitmapImageRep: rep) else {
    fail("cannot create graphics context", code: 1)
}
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = context
NSColor.clear.setFill()
NSRect(x: 0, y: 0, width: side, height: side).fill()
let path = NSBezierPath(roundedRect: NSRect(x: inset, y: inset, width: content, height: content), xRadius: radius, yRadius: radius)
path.addClip()
let cropped = NSImage(cgImage: crop, size: NSSize(width: 880, height: 880))
context.imageInterpolation = .high
cropped.draw(in: NSRect(x: inset, y: inset, width: content, height: content), from: .zero, operation: .sourceOver, fraction: 1)
NSGraphicsContext.restoreGraphicsState()

/// 抽样 alpha：任何一步静默失败都会留下一张全透明 PNG，这里在写盘前拦住。
func hasVisiblePixels(_ rep: NSBitmapImageRep) -> Bool {
    guard let data = rep.bitmapData, rep.samplesPerPixel >= 4 else { return false }
    let bytesPerRow = rep.bytesPerRow
    let samples = rep.samplesPerPixel
    var y = 0
    while y < rep.pixelsHigh {
        var x = 0
        while x < rep.pixelsWide {
            if data[y * bytesPerRow + x * samples + 3] > 0 { return true }
            x += 4
        }
        y += 4
    }
    return false
}

guard hasVisiblePixels(rep) else {
    fail("rendered icon is fully transparent, refusing to write \(dst)", code: 1)
}

guard let png = rep.representation(using: .png, properties: [:]) else {
    fail("cannot encode png", code: 1)
}
do {
    // .atomic：先写临时文件再 rename，打包中途被打断也不会留下半截 PNG（图标是
    // electron-builder 直接读 build/icon.png 的，半截文件会让打包失败且看不出原因）。
    try png.write(to: URL(fileURLWithPath: dst), options: .atomic)
} catch {
    fail("cannot write \(dst): \(error.localizedDescription)", code: 1)
}
print("wrote \(dst)")
