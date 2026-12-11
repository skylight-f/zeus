import AppKit
import Foundation
import ImageIO
import PDFKit
import Vision

let characterLimit = 500_000
let maxImageSide: CGFloat = 2200

func recognize(_ image: CGImage) throws -> String {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    let supported = try request.supportedRecognitionLanguages()
    let requested = ["zh-Hans", "zh-Hant", "en-US"].filter { supported.contains($0) }
    if !requested.isEmpty { request.recognitionLanguages = requested }
    try VNImageRequestHandler(cgImage: image).perform([request])
    return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
}

func pdfText(_ data: Data) throws -> String {
    guard let document = PDFDocument(data: data), !document.isLocked, document.pageCount <= 300 else { throw CocoaError(.fileReadCorruptFile) }
    var pages: [String] = []
    var count = 0
    for index in 0..<document.pageCount {
        let text = try autoreleasepool { () throws -> String in
            guard let page = document.page(at: index) else { return "" }
            let searchable = (page.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if searchable.count >= 40 { return searchable }
            let bounds = page.bounds(for: .mediaBox)
            guard bounds.width > 0, bounds.height > 0 else { return searchable }
            let scale = maxImageSide / max(bounds.width, bounds.height)
            let thumbnail = page.thumbnail(of: CGSize(width: bounds.width * scale, height: bounds.height * scale), for: .mediaBox)
            guard let image = thumbnail.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return searchable }
            let ocr = try recognize(image)
            return ocr.count > searchable.count ? ocr : searchable
        }
        count += text.utf16.count + 2
        if count > characterLimit { throw CocoaError(.fileReadTooLarge) }
        if !text.isEmpty { pages.append(text) }
    }
    return pages.joined(separator: "\n\n")
}

func imageText(_ data: Data) throws -> String {
    let options = [
        kCGImageSourceCreateThumbnailFromImageAlways as String: true,
        kCGImageSourceCreateThumbnailWithTransform as String: true,
        kCGImageSourceThumbnailMaxPixelSize as String: Int(maxImageSide),
    ] as CFDictionary
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { throw CocoaError(.fileReadCorruptFile) }
    let type = CGImageSourceGetType(source) as String?
    let count = type == "public.tiff" ? CGImageSourceGetCount(source) : 1
    guard count > 0, count <= 50 else { throw CocoaError(.fileReadTooLarge) }
    return try (0..<count).map { index in
        try autoreleasepool {
            guard let image = CGImageSourceCreateThumbnailAtIndex(source, index, options) else { throw CocoaError(.fileReadCorruptFile) }
            return try recognize(image)
        }
    }.filter { !$0.isEmpty }.joined(separator: "\n\n")
}

@main
struct KnowledgeOCR {
    static func main() {
        do {
            let data = FileHandle.standardInput.readDataToEndOfFile()
            let kind = CommandLine.arguments.dropFirst().first
            let result = kind == "pdf" ? try pdfText(data) : try imageText(data)
            FileHandle.standardOutput.write(Data(result.utf8))
        } catch {
            exit(1)
        }
    }
}
