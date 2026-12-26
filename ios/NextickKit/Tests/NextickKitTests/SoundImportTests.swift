import AVFAudio
import XCTest
@testable import NextickKit

final class SoundImportTests: XCTestCase {
    private var folder: URL!

    override func setUpWithError() throws {
        folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    override func tearDown() { try? FileManager.default.removeItem(at: folder) }

    /// Silent for `quiet` seconds, then a tone on the right channel only.
    private func source(seconds: Double, quiet: Double, rate: Double = 48_000) throws -> URL {
        let url = folder.appendingPathComponent("in.wav")
        let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2)!
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(seconds * rate))!
        buffer.frameLength = buffer.frameCapacity
        for i in 0..<Int(buffer.frameLength) {
            buffer.floatChannelData![0][i] = 0
            buffer.floatChannelData![1][i] = Double(i) / rate < quiet ? 0 : Float(sin(Double(i) * 2 * .pi * 440 / rate)) * 0.8
        }
        try AVAudioFile(forWriting: url, settings: format.settings).write(from: buffer)
        return url
    }

    private func peak(_ url: URL) throws -> Float {
        let file = try AVAudioFile(forReading: url)
        let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length))!
        try file.read(into: buffer)
        return (0..<Int(buffer.frameLength)).map { abs(buffer.floatChannelData![0][$0]) }.max() ?? 0
    }

    func testCutsConvertsAndDownmixes() throws {
        let input = try source(seconds: 4, quiet: 2)
        XCTAssertEqual(try SoundImport.seconds(of: input), 4, accuracy: 0.01)
        let out = folder.appendingPathComponent("out.caf")
        try SoundImport.convert(input, start: 2, length: 1.5, to: out)
        let file = try AVAudioFile(forReading: out)
        XCTAssertEqual(file.fileFormat.channelCount, 1)
        XCTAssertEqual(file.fileFormat.sampleRate, 44_100)
        XCTAssertEqual(file.fileFormat.settings[AVLinearPCMBitDepthKey] as? Int, 16)
        XCTAssertEqual(try SoundImport.seconds(of: out), 1.5, accuracy: 0.02)
        XCTAssertGreaterThan(try peak(out), 0.2) // the right channel is not dropped

        let silent = folder.appendingPathComponent("silent.caf")
        try SoundImport.convert(input, start: 0, length: 1.5, to: silent)
        XCTAssertLessThan(try peak(silent), 0.01)
    }

    func testStaysUnderTheSystemLimitAndTheEndOfTheFile() throws {
        let out = folder.appendingPathComponent("out.caf")
        let long = try source(seconds: 40, quiet: 0, rate: 8_000)
        try SoundImport.convert(long, start: 0, length: 60, to: out)
        XCTAssertLessThan(try SoundImport.seconds(of: out), 30)
        try SoundImport.convert(long, start: 38, length: 10, to: out)
        XCTAssertEqual(try SoundImport.seconds(of: out), 2, accuracy: 0.02)
        XCTAssertThrowsError(try SoundImport.convert(long, start: 41, length: 1, to: out))
    }

    func testRejectsFilesThatAreNotAudio() throws {
        let text = folder.appendingPathComponent("a.mp3")
        try Data("hello".utf8).write(to: text)
        XCTAssertThrowsError(try SoundImport.seconds(of: text))
    }
}
