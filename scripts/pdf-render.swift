import Foundation
import AppKit
import PDFKit

// Render selected PDF pages to JPEG for inline figure previews.
// usage: pdf-render.swift <pdf> <output-dir> <comma-separated-pages> [scale] [quality]
//
// 失败口径：逐页 try/catch，成功的页照常写盘；只有**一页都没成功**时才以非 0 退出
// （调用方 electron/parsers/pdf.ts 见到非 0 会把整批结果丢弃，部分成功不该被连坐）。

func warn(_ message: String) {
    FileHandle.standardError.write("pdf-render.swift: \(message)\n".data(using: .utf8)!)
}

/// 解析数值参数：非数字 / NaN / inf / ≤0 一律回退到默认值，并截断到上限。
/// `Double("nan")` / `Double("inf")` 都能解析成功，直接参与 `Int(bounds.width * scale)`
/// 会在运行时 trap；quality 超出 0...1 时 JPEG 编码行为未定义。
func positiveNumber(_ raw: String?, fallback: Double, limit: Double) -> Double {
    guard let raw = raw, let value = Double(raw), value.isFinite, value > 0 else { return fallback }
    return min(value, limit)
}

func clampedQuality(_ raw: String?) -> Double {
    guard let raw = raw, let value = Double(raw), value.isFinite else { return 0.75 }
    return min(max(value, 0.05), 1)
}

let args = CommandLine.arguments
guard args.count >= 4 else {
    warn("usage: pdf-render.swift <pdf> <output-dir> <pages> [scale] [quality]")
    exit(2)
}
let url = URL(fileURLWithPath: args[1])
guard let document = PDFDocument(url: url) else {
    warn("cannot open pdf \(args[1])")
    exit(1)
}
let outputDir = URL(fileURLWithPath: args[2])
do {
    try FileManager.default.createDirectory(at: outputDir, withIntermediateDirectories: true)
} catch {
    warn("cannot create output dir \(args[2]): \(error.localizedDescription)")
    exit(1)
}
let pages = args[3]
    .split(separator: ",")
    .compactMap { Int($0.trimmingCharacters(in: .whitespaces)) }
    .filter { $0 > 0 }
// scale 上限 4：再大只会让位图尺寸失控（MediaBox 过大时能到几十亿像素）。
let scale = positiveNumber(args.count >= 5 ? args[4] : nil, fallback: 1.25, limit: 4)
let quality = clampedQuality(args.count >= 6 ? args[5] : nil)
let pixelLimit: CGFloat = 6000

var rendered = 0
var failed = 0

for pageNumber in pages {
    guard let page = document.page(at: pageNumber - 1) else {
        warn("page \(pageNumber) 超出范围（共 \(document.pageCount) 页）")
        failed += 1
        continue
    }
    let bounds = page.bounds(for: .mediaBox)
    let rawWidth = bounds.width * CGFloat(scale)
    let rawHeight = bounds.height * CGFloat(scale)
    guard rawWidth.isFinite, rawHeight.isFinite, rawWidth >= 1, rawHeight >= 1 else {
        warn("page \(pageNumber) 尺寸非法：\(bounds.width)x\(bounds.height)")
        failed += 1
        continue
    }
    let width = Int(min(rawWidth, pixelLimit).rounded())
    let height = Int(min(rawHeight, pixelLimit).rounded())
    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: width,
        pixelsHigh: height,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    ) else {
        warn("page \(pageNumber) 无法分配 \(width)x\(height) 位图")
        failed += 1
        continue
    }
    // 上下文建不起来时，下面的 fill/draw 全是静默空操作（旧代码的 `current!` 则会直接崩溃）。
    guard let context = NSGraphicsContext(bitmapImageRep: rep) else {
        warn("page \(pageNumber) 无法创建绘图上下文")
        failed += 1
        continue
    }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context
    NSColor.white.setFill()
    NSRect(x: 0, y: 0, width: width, height: height).fill()
    context.cgContext.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
    page.draw(with: .mediaBox, to: context.cgContext)
    NSGraphicsContext.restoreGraphicsState()
    guard let data = rep.representation(using: .jpeg, properties: [.compressionFactor: quality]) else {
        warn("page \(pageNumber) JPEG 编码失败")
        failed += 1
        continue
    }
    let file = outputDir.appendingPathComponent("page-\(pageNumber).jpg")
    do {
        try data.write(to: file)
    } catch {
        warn("page \(pageNumber) 写盘失败 \(file.path)：\(error.localizedDescription)")
        failed += 1
        continue
    }
    rendered += 1
    print(file.path)
}

if failed > 0 {
    warn("\(failed) 页渲染失败，\(rendered) 页成功")
}
if rendered == 0 && failed > 0 {
    exit(1)
}
