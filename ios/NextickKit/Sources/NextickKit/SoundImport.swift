import AVFAudio

/// Turns a piece of any readable audio file into a notification sound (CAF, mono, 16 bit).
public enum SoundImport {
    /// iOS plays the default sound for files of 30 seconds or longer.
    public static let maxSeconds = 29.0
    public enum Failure: Error { case unreadable }

    private static let sampleRate = 44_100.0

    public static func seconds(of url: URL) throws -> Double {
        let file = try AVAudioFile(forReading: url)
        return Double(file.length) / file.processingFormat.sampleRate
    }

    public static func convert(_ source: URL, start: Double, length: Double, to destination: URL) throws {
        let input = try AVAudioFile(forReading: source)
        let inFormat = input.processingFormat
        let first = AVAudioFramePosition(max(0, start) * inFormat.sampleRate)
        let wanted = AVAudioFramePosition(min(length, maxSeconds) * inFormat.sampleRate)
        let frames = min(wanted, input.length - first)
        guard frames > 0,
              let read = AVAudioPCMBuffer(pcmFormat: inFormat, frameCapacity: AVAudioFrameCount(frames)),
              let outFormat = AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: 1),
              let converter = AVAudioConverter(from: inFormat, to: outFormat) else { throw Failure.unreadable }
        input.framePosition = first
        try input.read(into: read, frameCount: AVAudioFrameCount(frames))
        converter.downmix = inFormat.channelCount > 1

        let output = try AVAudioFile(forWriting: destination, settings: [
            AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: sampleRate, AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
        ])
        var given = false
        while true {
            guard let chunk = AVAudioPCMBuffer(pcmFormat: outFormat, frameCapacity: 16_384) else { throw Failure.unreadable }
            var error: NSError?
            let status = converter.convert(to: chunk, error: &error) { _, state in
                state.pointee = given ? .endOfStream : .haveData
                defer { given = true }
                return given ? nil : read
            }
            if let error { throw error }
            if chunk.frameLength > 0 { try output.write(from: chunk) }
            if status != .haveData { break }
        }
    }
}
