import Foundation
import AppKit
import PDFKit
import Vision

func ocr(image: CGImage) -> String {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "en-US"]
    request.usesLanguageCorrection = true
    let handler = VNImageRequestHandler(cgImage: image, options: [:])
    do {
        try handler.perform([request])
    } catch {
        return ""
    }
    return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
}

let args = CommandLine.arguments

// 封面模式：只渲染第一页，供书架的 PDF 封面使用。
if args.count >= 4 && args[1] == "cover" {
    let source = URL(fileURLWithPath: args[2])
    let destination = URL(fileURLWithPath: args[3])
    guard let document = PDFDocument(url: source), let page = document.page(at: 0) else {
        FileHandle.standardError.write("cannot open pdf cover\n".data(using: .utf8)!)
        exit(1)
    }
    // 只用宽度算缩放是不够的：高度按纵横比等比放大，畸形的窄长 mediaBox（1×10000pt）
    // 会得到 600×6,000,000 的请求尺寸，thumbnail 直接吃掉几 GB 内存（extractPdfCover 的
    // 60s 超时也只能兜住进程，兜不住内存）。这里对最终尺寸的长边设绝对上限，超限时按同一
    // 比例再缩一次——保持纵横比，而不是把单轴硬截断成变形的封面。
    let bounds = page.bounds(for: .mediaBox)
    let coverSize = fittedSize(bounds, targetWidth: 600, limit: 4096)
    guard coverSize.width > 0, coverSize.height > 0 else {
        FileHandle.standardError.write("invalid pdf cover size\n".data(using: .utf8)!)
        exit(1)
    }
    let size = NSSize(width: coverSize.width, height: coverSize.height)
    let image = page.thumbnail(of: size, for: .mediaBox)
    guard let tiff = image.tiffRepresentation,
          let rep = NSBitmapImageRep(data: tiff),
          let png = rep.representation(using: .png, properties: [:]) else {
        FileHandle.standardError.write("cannot render pdf cover\n".data(using: .utf8)!)
        exit(1)
    }
    do {
        try png.write(to: destination)
        exit(0)
    } catch {
        FileHandle.standardError.write("cannot write pdf cover\n".data(using: .utf8)!)
        exit(1)
    }
}

guard args.count >= 3, let maxPages = Int(args[2]), maxPages > 0 else {
    FileHandle.standardError.write("usage: pdf-ocr.swift <pdf> <max-pages>\n".data(using: .utf8)!)
    exit(2)
}
let url = URL(fileURLWithPath: args[1])
guard let document = PDFDocument(url: url) else {
    FileHandle.standardError.write("cannot open pdf\n".data(using: .utf8)!)
    exit(1)
}
let totalPages = document.pageCount
let attributes = document.documentAttributes ?? [:]
let title = (attributes[PDFDocumentAttribute.titleAttribute] as? String) ?? ""
let author = (attributes[PDFDocumentAttribute.authorAttribute] as? String) ?? ""
let startPage = args.count >= 4 ? max(1, Int(args[3]) ?? 1) : 1
let requestedEnd = args.count >= 5 ? (Int(args[4]) ?? 0) : 0
let endPage = requestedEnd > 0 ? min(requestedEnd, totalPages) : totalPages
let rangePages = startPage <= endPage ? endPage - startPage + 1 : 0

/// 书签树来自外部文件：畸形/恶意 PDF 可以有自引用的父子关系或极深嵌套，无上限递归会栈溢出；
/// 条目数无界还会让 meta 那一行 JSON 大到调用方（`JSON.parse` 整行读）解析不了。
/// 深度与「访问过的节点数」都要封顶：只用深度限不住广而重复的树（每层 N 个子节点就是 N^深度 次调用）。
let outlineMaxDepth = 32
let outlineMaxNodes = 20_000
var outlineVisited = 0

func outlineRows(_ node: PDFOutline?, _ depth: Int) -> [[String: Any]] {
    guard let node, depth <= outlineMaxDepth, outlineVisited < outlineMaxNodes else { return [] }
    outlineVisited += 1
    var rows: [[String: Any]] = []
    let label = (node.label ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if !label.isEmpty {
        var pageNumber = 0
        if let page = node.destination?.page {
            pageNumber = document.index(for: page) + 1
        }
        rows.append(["title": label, "page": pageNumber, "depth": depth])
    }
    for index in 0..<node.numberOfChildren {
        // 达到了节点上限就停：否则子节点全部返回空数组也要把 numberOfChildren 轮询完。
        if outlineVisited >= outlineMaxNodes { break }
        rows.append(contentsOf: outlineRows(node.child(at: index), depth + 1))
    }
    return rows
}

let meta: [String: Any] = [
    "pages": totalPages,
    "title": title,
    "author": author,
    "maxPages": maxPages,
    "startPage": startPage,
    "endPage": endPage,
    "rangePages": rangePages,
    "outline": outlineRows(document.outlineRoot, 0)
]
if let metaData = try? JSONSerialization.data(withJSONObject: ["meta": meta]),
   let metaLine = String(data: metaData, encoding: .utf8) {
    print(metaLine)
    fflush(stdout)
}
if rangePages > maxPages {
    FileHandle.standardError.write("page range exceeds limit\n".data(using: .utf8)!)
    exit(3)
}
if totalPages == 0 || rangePages == 0 || startPage > totalPages {
    FileHandle.standardError.write("invalid page range\n".data(using: .utf8)!)
    exit(1)
}

/// 损坏或恶意 PDF 的 MediaBox 可能是 NaN / inf / 超大值：`Int(...)` 会直接 trap，
/// 超大页面还会分配出几 GB 位图。这里先校验再截断到安全上限。
/// 返回 0 表示该页尺寸不可用，由调用方记为失败页。
func rasterSize(_ bounds: CGRect, scale: CGFloat, limit: CGFloat = 6000) -> (width: Int, height: Int) {
    let width = bounds.width * scale
    let height = bounds.height * scale
    guard width.isFinite, height.isFinite, width >= 1, height >= 1 else { return (0, 0) }
    let clamped = (min(width, limit), min(height, limit))
    return (Int(clamped.0.rounded()), Int(clamped.1.rounded()))
}

/// 封面尺寸：先按目标宽度算缩放，长边超过 `limit` 时按同一比例再缩一次。
/// 与 rasterSize 的「每轴各自截断」不同，这里要保持纵横比（封面变形比糊更明显）。
/// 返回 0 表示 mediaBox 不可用（NaN / inf / 非正数）。
func fittedSize(_ bounds: CGRect, targetWidth: CGFloat, limit: CGFloat) -> (width: Int, height: Int) {
    let pageWidth = bounds.width
    let pageHeight = bounds.height
    guard pageWidth.isFinite, pageHeight.isFinite, pageWidth > 0, pageHeight > 0, targetWidth > 0 else { return (0, 0) }
    var scale = targetWidth / pageWidth
    let longest = max(pageWidth, pageHeight) * scale
    if longest.isFinite, longest > limit { scale *= limit / longest }
    let width = pageWidth * scale
    let height = pageHeight * scale
    guard width.isFinite, height.isFinite, width > 0, height > 0 else { return (0, 0) }
    return (max(1, Int(min(width, limit).rounded())), max(1, Int(min(height, limit).rounded())))
}

// 渲染失败的页码要显式上报：静默丢页会让用户拿到一本「看着完整」但中间缺页的书。
var failedPages: [Int] = []

for pageNumber in startPage...endPage {
    autoreleasepool {
        guard let page = document.page(at: pageNumber - 1) else {
            failedPages.append(pageNumber)
            FileHandle.standardError.write("page \(pageNumber) skipped: page not found\n".data(using: .utf8)!)
            return
        }
        let bounds = page.bounds(for: .mediaBox)
        let scale: CGFloat = 2
        let size = rasterSize(bounds, scale: scale)
        let width = size.width
        let height = size.height
        if width == 0 || height == 0 {
            failedPages.append(pageNumber)
            FileHandle.standardError.write(
                "page \(pageNumber) skipped: invalid page size \(bounds.width)x\(bounds.height)\n".data(using: .utf8)!
            )
            return
        }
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
            failedPages.append(pageNumber)
            FileHandle.standardError.write("page \(pageNumber) skipped: cannot allocate bitmap\n".data(using: .utf8)!)
            return
        }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        NSColor.white.setFill()
        NSRect(x: 0, y: 0, width: width, height: height).fill()
        if let context = NSGraphicsContext.current?.cgContext {
            context.scaleBy(x: scale, y: scale)
            page.draw(with: .mediaBox, to: context)
        }
        NSGraphicsContext.restoreGraphicsState()
        let text = rep.cgImage.map(ocr) ?? ""
        let payload: [String: Any] = ["page": pageNumber, "text": text]
        if let data = try? JSONSerialization.data(withJSONObject: payload),
           let line = String(data: data, encoding: .utf8) {
            print(line)
            fflush(stdout)
        } else {
            // JSON 序列化失败同样是丢页，不能悄悄跳过。
            failedPages.append(pageNumber)
            FileHandle.standardError.write("page \(pageNumber) skipped: cannot serialize result\n".data(using: .utf8)!)
        }
    }
}

if !failedPages.isEmpty {
    let joined = failedPages.map(String.init).joined(separator: ",")
    FileHandle.standardError.write("\(failedPages.count) page(s) failed: \(joined)\n".data(using: .utf8)!)
    exit(4)
}
