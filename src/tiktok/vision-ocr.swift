import AppKit
import Foundation
import Vision

let data = FileHandle.standardInput.readDataToEndOfFile()
guard let image = NSBitmapImageRep(data: data) else {
    FileHandle.standardError.write(Data("Cannot decode screenshot\n".utf8))
    exit(1)
}
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["zh-Hans", "en-US"]
request.usesLanguageCorrection = false
request.minimumTextHeight = 0.008
do {
    try VNImageRequestHandler(data: data).perform([request])
    var words: [[String: Any]] = []
    let tokens = try NSRegularExpression(pattern: "\\S+")
    for observation in request.results ?? [] {
        guard let candidate = observation.topCandidates(1).first else { continue }
        let text = candidate.string
        for match in tokens.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            guard let range = Range(match.range, in: text) else { continue }
            let bounds = try candidate.boundingBox(for: range)?.boundingBox ?? observation.boundingBox
            words.append([
                "text": String(text[range]),
                "x": bounds.minX * Double(image.pixelsWide),
                "y": (1 - bounds.maxY) * Double(image.pixelsHigh),
                "width": bounds.width * Double(image.pixelsWide),
                "height": bounds.height * Double(image.pixelsHigh),
                "confidence": Double(candidate.confidence) * 100,
            ])
        }
    }
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: words))
} catch {
    FileHandle.standardError.write(Data("Screen text recognition failed: \(error)\n".utf8))
    exit(1)
}
