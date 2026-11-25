import Foundation
import AppKit
import PDFKit
import Vision

func ocr(image: CGImage) -> [String] {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "en-US"]
    request.usesLanguageCorrection = true
    let handler = VNImageRequestHandler(cgImage: image, options: [:])
    try? handler.perform([request])
    return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
}

let args = CommandLine.arguments
guard args.count >= 3, let pageNumber = Int(args[2]), pageNumber > 0 else {
    FileHandle.standardError.write("usage: pdf-page.swift <pdf> <page> [output.png]\n".data(using: .utf8)!)
    exit(2)
}
let url = URL(fileURLWithPath: args[1])
guard let document = PDFDocument(url: url), let page = document.page(at: pageNumber - 1) else {
    FileHandle.standardError.write("cannot open pdf page\n".data(using: .utf8)!)
    exit(1)
}
let bounds = page.bounds(for: .mediaBox)
let scale: CGFloat = 2
// MediaBox 为 NaN / inf / 超大值时，`Int(...)` 会 trap（进程崩溃），超大页面还会 OOM；
// 先校验有限并截断到安全上限，再走 guard let，和 pdf-ocr.swift 保持一致。
let rawWidth = bounds.width * scale
let rawHeight = bounds.height * scale
guard rawWidth.isFinite, rawHeight.isFinite, rawWidth >= 1, rawHeight >= 1 else {
    FileHandle.standardError.write("invalid page size \(bounds.width)x\(bounds.height)\n".data(using: .utf8)!)
    exit(1)
}
let limit: CGFloat = 6000
let width = Int(min(rawWidth, limit).rounded())
let height = Int(min(rawHeight, limit).rounded())
guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else {
    FileHandle.standardError.write("cannot allocate \(width)x\(height) bitmap\n".data(using: .utf8)!)
    exit(1)
}
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
NSColor.white.setFill()
NSRect(x: 0, y: 0, width: width, height: height).fill()
guard let ctx = NSGraphicsContext.current?.cgContext else {
    FileHandle.standardError.write("cannot create graphics context\n".data(using: .utf8)!)
    exit(1)
}
ctx.scaleBy(x: scale, y: scale)
page.draw(with: .mediaBox, to: ctx)
NSGraphicsContext.restoreGraphicsState()
if args.count >= 4, let data = rep.representation(using: .png, properties: [:]) {
    try? data.write(to: URL(fileURLWithPath: args[3]))
}
if let cg = rep.cgImage {
    for line in ocr(image: cg) { print(line) }
}
