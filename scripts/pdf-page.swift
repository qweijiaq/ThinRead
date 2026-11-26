import Foundation
import AppKit
import PDFKit
import Vision

enum PageError: Error {
    case ocrFailed(String)
}

func ocr(image: CGImage) throws -> [String] {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "en-US"]
    request.usesLanguageCorrection = true
    let handler = VNImageRequestHandler(cgImage: image, options: [:])
    // 以前这里是 `try?`：OCR 失败也照样输出空 stdout 并以 0 退出，调用方
    // （electron/ai/lab.ts）会把真实故障当成「这一页没有文字，可能是空白页」。
    do {
        try handler.perform([request])
    } catch {
        throw PageError.ocrFailed(error.localizedDescription)
    }
    return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
}

func fail(_ message: String, code: Int32) -> Never {
    FileHandle.standardError.write("pdf-page.swift: \(message)\n".data(using: .utf8)!)
    exit(code)
}

let args = CommandLine.arguments
guard args.count >= 3, let pageNumber = Int(args[2]), pageNumber > 0 else {
    fail("usage: pdf-page.swift <pdf> <page> [output.png]", code: 2)
}
let url = URL(fileURLWithPath: args[1])
// 三种失败必须分开报：调用方（electron/ai/lab.ts）把 stderr 前 120 字直接拼进用户提示，
// 合并成一句「cannot open pdf page」时，「文件损坏/加密」与「页码越界」看起来一模一样。
guard let document = PDFDocument(url: url) else {
    fail("cannot open pdf (文件损坏或不是 PDF): \(args[1])", code: 1)
}
if document.isLocked {
    fail("pdf is encrypted (需要先解锁): \(args[1])", code: 1)
}
guard let page = document.page(at: pageNumber - 1) else {
    fail("page \(pageNumber) out of range (总页数 \(document.pageCount)): \(args[1])", code: 3)
}
let bounds = page.bounds(for: .mediaBox)
let scale: CGFloat = 2
// MediaBox 为 NaN / inf / 超大值时，`Int(...)` 会 trap（进程崩溃），超大页面还会 OOM；
// 先校验有限并截断到安全上限，再走 guard let，和 pdf-ocr.swift 保持一致。
let rawWidth = bounds.width * scale
let rawHeight = bounds.height * scale
guard rawWidth.isFinite, rawHeight.isFinite, rawWidth >= 1, rawHeight >= 1 else {
    fail("invalid page size \(bounds.width)x\(bounds.height)", code: 1)
}
let limit: CGFloat = 6000
let width = Int(min(rawWidth, limit).rounded())
let height = Int(min(rawHeight, limit).rounded())
guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else {
    fail("cannot allocate \(width)x\(height) bitmap", code: 1)
}
// 先确认上下文建起来了再画：`NSGraphicsContext(bitmapImageRep:)` 可失败，
// 上下文为 nil 时后面的 fill/draw 全是静默空操作，只会产出一张空白页。
guard let context = NSGraphicsContext(bitmapImageRep: rep) else {
    fail("cannot create graphics context for \(width)x\(height)", code: 1)
}
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = context
NSColor.white.setFill()
NSRect(x: 0, y: 0, width: width, height: height).fill()
context.cgContext.scaleBy(x: scale, y: scale)
page.draw(with: .mediaBox, to: context.cgContext)
NSGraphicsContext.restoreGraphicsState()
if args.count >= 4 {
    guard let data = rep.representation(using: .png, properties: [:]) else {
        fail("cannot encode png for page \(pageNumber)", code: 5)
    }
    do {
        try data.write(to: URL(fileURLWithPath: args[3]))
    } catch {
        fail("cannot write \(args[3]): \(error.localizedDescription)", code: 5)
    }
}
// 取不到位图同样不能以 0 退出：调用方拿到的空 stdout 会被误读成「空白页」。
guard let cg = rep.cgImage else {
    fail("cannot read back rendered bitmap of page \(pageNumber)", code: 4)
}
do {
    for line in try ocr(image: cg) { print(line) }
} catch {
    fail("ocr failed on page \(pageNumber): \(error)", code: 4)
}
