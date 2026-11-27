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

/// 渲染单页，成功返回 true。
///
/// 抽成函数是为了能整页套一层 `autoreleasepool`：每页都会创建位图、`NSGraphicsContext`、
/// `CGContext` 和 JPEG 数据，这些都是 autoreleased 对象。原来整段循环没有 pool，对象只能
/// 跟着进程级 pool 走到最后才释放——调用方一次传入整本书的插图页（数百页）时，峰值内存
/// 随页数线性增长，也放大了 `NSBitmapImageRep` 分配失败的概率。
///
/// 注意 pool 闭包里不能 `continue`（闭包不是循环），所以失败分支统一 `return false`，
/// 计数与退出码判定留在循环里，行为与拆分前一致。
func renderPage(
    _ pageNumber: Int,
    scale: CGFloat,
    quality: Double,
    pixelLimit: CGFloat,
    outputDir: URL
) -> Bool {
    guard let page = document.page(at: pageNumber - 1) else {
        warn("page \(pageNumber) 超出范围（共 \(document.pageCount) 页）")
        return false
    }
    let bounds = page.bounds(for: .mediaBox)
    let rawWidth = bounds.width * scale
    let rawHeight = bounds.height * scale
    guard rawWidth.isFinite, rawHeight.isFinite, rawWidth >= 1, rawHeight >= 1 else {
        warn("page \(pageNumber) 尺寸非法：\(bounds.width)x\(bounds.height)")
        return false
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
        return false
    }
    // 上下文建不起来时，下面的 fill/draw 全是静默空操作（旧代码的 `current!` 则会直接崩溃）。
    guard let context = NSGraphicsContext(bitmapImageRep: rep) else {
        warn("page \(pageNumber) 无法创建绘图上下文")
        return false
    }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context
    NSColor.white.setFill()
    NSRect(x: 0, y: 0, width: width, height: height).fill()
    context.cgContext.scaleBy(x: scale, y: scale)
    page.draw(with: .mediaBox, to: context.cgContext)
    NSGraphicsContext.restoreGraphicsState()
    guard let data = rep.representation(using: .jpeg, properties: [.compressionFactor: quality]) else {
        warn("page \(pageNumber) JPEG 编码失败")
        return false
    }
    let file = outputDir.appendingPathComponent("page-\(pageNumber).jpg")
    do {
        try data.write(to: file)
    } catch {
        warn("page \(pageNumber) 写盘失败 \(file.path)：\(error.localizedDescription)")
        return false
    }
    print(file.path)
    return true
}

for pageNumber in pages {
    let ok = autoreleasepool {
        renderPage(
            pageNumber,
            scale: CGFloat(scale),
            quality: quality,
            pixelLimit: pixelLimit,
            outputDir: outputDir
        )
    }
    if ok {
        rendered += 1
    } else {
        failed += 1
    }
}

if failed > 0 {
    warn("\(failed) 页渲染失败，\(rendered) 页成功")
}
if rendered == 0 && failed > 0 {
    exit(1)
}
