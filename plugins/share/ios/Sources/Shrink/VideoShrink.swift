// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1084), after whitenoise-ios/whitenoise-ios/Conversation/MessageMediaAttachment.swift
// (MediaVideoMetadataStripper: the video and audio tracks only, no metadata, the rotation kept as a flag, the reader and the
// writer on one queue). White Noise only remuxes; a video larger than 720p or about 2.5 Mbit/s is encoded again here, as
// Brian decided, with Android's bounds (#1085). One file for both systems: ios/Package.swift builds it with the iOS plugin,
// Package.swift for a Mac; Rust calls it through one C function (plugins/share/src/shrink.rs).

import AVFoundation
import CoreMedia
import Foundation

/// How far the encode is, 0 to 1. Rust answers false to stop it (the tile was cancelled).
public typealias ShrinkProgress = @convention(c) (UnsafeMutableRawPointer?, Double) -> Bool
/// The one answer: Rust's context and `{"outcome": …}`.
public typealias ShrinkReply = @convention(c) (UnsafeMutableRawPointer?, UnsafePointer<CChar>?) -> Void

/// What Rust asks for: where from, where to (a path that does not exist yet), and the bounds (src/shrink.rs).
struct ShrinkRequest: Decodable {
  let input: String
  let output: String
  let maxEdge: Int
  let videoBitRate: Int
  let audioBitRate: Int
  /// A video no larger than `maxEdge` whose video and sound are at most this many bits a second is not encoded again.
  let keepBitRate: Int
}

/// The answer to one call, given once; progress only before it. A call let go of without an answer fails, so that Rust's
/// side of it is always freed.
final class ShrinkAnswer: @unchecked Sendable {
  private let progress: ShrinkProgress
  private let reply: ShrinkReply
  private let context: UnsafeMutableRawPointer?
  private let lock = NSLock()
  private var answered = false

  init(progress: @escaping ShrinkProgress, reply: @escaping ShrinkReply, context: UnsafeMutableRawPointer?) {
    self.progress = progress
    self.reply = reply
    self.context = context
  }

  /// False when Rust wants it stopped, or it was answered.
  func tell(_ fraction: Double) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    guard !answered else { return false }
    return progress(context, min(max(fraction, 0), 1))
  }

  func finish(_ outcome: String, _ extra: [String: Any] = [:]) {
    var object = extra
    object["outcome"] = outcome
    let data = (try? JSONSerialization.data(withJSONObject: object)) ?? Data("{\"outcome\":\"failed\"}".utf8)
    lock.lock()
    let first = !answered
    answered = true
    lock.unlock()
    guard first else { return }
    String(decoding: data, as: UTF8.self).withCString { reply(context, $0) }
  }

  deinit {
    finish("failed")
  }
}

/// Makes `input` at most `maxEdge` on its long side and about `videoBitRate`, as H.264 with AAC sound, into an MP4 at
/// `output`; or, when it is that small already, copies its video and sound into a new MP4 as they are. Either way nothing
/// of its metadata (place, camera, time) and no other track goes into the new file. Answers once, on another thread:
/// `shrunk` or `remuxed` with `width` and `height` (as stored, before the rotation); `unreadable` when
/// AVFoundation finds no video in it; `failed`; `cancelled`. Nothing is left at `output` unless it answered `shrunk` or
/// `remuxed`. Without Swift's concurrency, which a Mac before macOS 12 does not have.
@_cdecl("peoples_chat_share_shrink_video")
public func peoplesChatShareShrinkVideo(
  _ request: UnsafePointer<CChar>?, _ progress: @escaping ShrinkProgress, _ reply: @escaping ShrinkReply,
  _ context: UnsafeMutableRawPointer?
) {
  let answer = ShrinkAnswer(progress: progress, reply: reply, context: context)
  let data = request.map { Data(String(cString: $0).utf8) } ?? Data()
  guard let request = try? JSONDecoder().decode(ShrinkRequest.self, from: data) else {
    answer.finish("failed")
    return
  }
  DispatchQueue.global(qos: .userInitiated).async {
    VideoShrink.run(request, answer: answer)
  }
}

enum VideoShrink {
  enum Outcome {
    case completed
    case failed
    case cancelled
  }

  /// A size of at most `maxEdge` on the long side, with the same shape, in even numbers as H.264 wants; never larger.
  static func bounded(width: Int, height: Int, maxEdge: Int) -> (Int, Int) {
    let longest = max(width, height)
    guard longest > maxEdge else { return (width, height) }
    let scale = Double(maxEdge) / Double(longest)
    let even = { (side: Int) in max(2, Int((Double(side) * scale / 2).rounded()) * 2) }
    return (even(width), even(height))
  }

  /// Loads `keys` of `object`, waiting on this background thread; false when one could not be loaded.
  static func loaded(_ object: AVAsynchronousKeyValueLoading, _ keys: [String]) -> Bool {
    let done = DispatchSemaphore(value: 0)
    object.loadValuesAsynchronously(forKeys: keys) { done.signal() }
    done.wait()
    return keys.allSatisfy { object.statusOfValue(forKey: $0, error: nil) == .loaded }
  }

  /// On a background thread.
  static func run(_ request: ShrinkRequest, answer: ShrinkAnswer) {
    let output = URL(fileURLWithPath: request.output)
    let asset = AVURLAsset(url: URL(fileURLWithPath: request.input))
    let trackKeys = ["naturalSize", "estimatedDataRate", "nominalFrameRate", "preferredTransform", "timeRange",
      "formatDescriptions"]
    guard loaded(asset, ["tracks", "duration"]), let video = asset.tracks(withMediaType: .video).first,
      loaded(video, trackKeys)
    else {
      answer.finish("unreadable")
      return
    }
    let audio = asset.tracks(withMediaType: .audio).first.flatMap {
      loaded($0, ["formatDescriptions", "estimatedDataRate"]) ? $0 : nil
    }
    let width = Int(abs(video.naturalSize.width).rounded())
    let height = Int(abs(video.naturalSize.height).rounded())
    guard width > 0, height > 0 else {
      answer.finish("unreadable")
      return
    }
    let range = CMTimeRange(start: video.timeRange.start, duration: asset.duration)
    let rate = Double(video.estimatedDataRate) + Double(audio?.estimatedDataRate ?? 0)
    let encode = max(width, height) > request.maxEdge || rate > Double(request.keepBitRate)
    let (outWidth, outHeight) = encode ? bounded(width: width, height: height, maxEdge: request.maxEdge) : (width, height)
    let outcome: Outcome
    do {
      let writer = try AVAssetWriter(outputURL: output, fileType: .mp4)
      let reader = try AVAssetReader(asset: asset)
      writer.metadata = []
      writer.shouldOptimizeForNetworkUse = true
      var pairs: [(output: AVAssetReaderTrackOutput, input: AVAssetWriterInput)] = []
      for track in [video, audio].compactMap({ $0 }) {
        let hint = (track.formatDescriptions.first).map { $0 as! CMFormatDescription }
        let isVideo = track.mediaType == .video
        let readSettings: [String: Any]?
        let writeSettings: [String: Any]?
        if !encode {
          (readSettings, writeSettings) = (nil, nil)
        } else if isVideo {
          readSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange]
          writeSettings = videoSettings(request, width: outWidth, height: outHeight, frameRate: video.nominalFrameRate)
        } else {
          let channels = audioChannels(hint)
          readSettings = [AVFormatIDKey: kAudioFormatLinearPCM, AVNumberOfChannelsKey: channels]
          writeSettings = [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVNumberOfChannelsKey: channels,
            AVSampleRateKey: audioSampleRate(hint), AVEncoderBitRateKey: request.audioBitRate,
          ]
        }
        let readOutput = AVAssetReaderTrackOutput(track: track, outputSettings: readSettings)
        readOutput.alwaysCopiesSampleData = false
        let input = AVAssetWriterInput(
          mediaType: track.mediaType, outputSettings: writeSettings, sourceFormatHint: encode ? nil : hint)
        input.expectsMediaDataInRealTime = false
        input.metadata = []
        if isVideo { input.transform = video.preferredTransform }
        guard reader.canAdd(readOutput), writer.canAdd(input) else {
          // Sound that cannot be read is left out rather than the video refused.
          if isVideo { throw CocoaError(.fileReadCorruptFile) }
          continue
        }
        reader.add(readOutput)
        writer.add(input)
        pairs.append((readOutput, input))
      }
      outcome = copy(reader: reader, writer: writer, pairs: pairs, range: range, answer: answer)
    } catch {
      outcome = .failed
    }
    switch outcome {
    case .completed:
      answer.finish(encode ? "shrunk" : "remuxed", ["width": outWidth, "height": outHeight])
    case .failed:
      removeWritten(output)
      answer.finish("failed")
    case .cancelled:
      removeWritten(output)
      answer.finish("cancelled")
    }
  }

  /// The file and what the writer keeps beside it while it writes (`<name>.sb-…`, for a file optimised for the network).
  static func removeWritten(_ output: URL) {
    let files = FileManager.default
    try? files.removeItem(at: output)
    let folder = output.deletingLastPathComponent()
    let prefix = output.lastPathComponent + ".sb-"
    for name in (try? files.contentsOfDirectory(atPath: folder.path)) ?? [] where name.hasPrefix(prefix) {
      try? files.removeItem(at: folder.appendingPathComponent(name))
    }
  }

  static func videoSettings(_ request: ShrinkRequest, width: Int, height: Int, frameRate: Float) -> [String: Any] {
    var compression: [String: Any] = [
      AVVideoAverageBitRateKey: request.videoBitRate,
      AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
      AVVideoMaxKeyFrameIntervalDurationKey: 2,
      AVVideoAllowFrameReorderingKey: true,
    ]
    if frameRate > 0 { compression[AVVideoExpectedSourceFrameRateKey] = frameRate }
    return [
      AVVideoCodecKey: AVVideoCodecType.h264,
      AVVideoWidthKey: width,
      AVVideoHeightKey: height,
      AVVideoScalingModeKey: AVVideoScalingModeResizeAspectFill,
      // What every phone shows: an HDR film from an iPhone is made SDR.
      AVVideoColorPropertiesKey: [
        AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
        AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
        AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
      ],
      AVVideoCompressionPropertiesKey: compression,
    ]
  }

  /// Mono stays mono; anything more becomes stereo.
  static func audioChannels(_ hint: CMFormatDescription?) -> Int {
    guard let hint, let basic = CMAudioFormatDescriptionGetStreamBasicDescription(hint)?.pointee else { return 2 }
    return basic.mChannelsPerFrame == 1 ? 1 : 2
  }

  /// AAC's usual rates; anything else is made 44.1 kHz.
  static func audioSampleRate(_ hint: CMFormatDescription?) -> Double {
    guard let hint, let basic = CMAudioFormatDescriptionGetStreamBasicDescription(hint)?.pointee else { return 44_100 }
    return [44_100, 48_000].contains(basic.mSampleRate) ? basic.mSampleRate : 44_100
  }

  /// Every sample of each track into the writer, on one queue, as White Noise's `copyRemainingSamples`; the video's time
  /// is the progress, and Rust's no stops it. Waits on this background thread.
  static func copy(
    reader: AVAssetReader, writer: AVAssetWriter, pairs: [(output: AVAssetReaderTrackOutput, input: AVAssetWriterInput)],
    range: CMTimeRange, answer: ShrinkAnswer
  ) -> Outcome {
    guard !pairs.isEmpty, reader.startReading(), writer.startWriting() else { return .failed }
    writer.startSession(atSourceTime: range.start)
    let queue = DispatchQueue(label: "chat.peoples.share.shrink")
    let duration = range.duration.seconds
    let done = DispatchSemaphore(value: 0)
    // On `queue` only.
    var remaining = pairs.count
    var outcome: Outcome?
    var furthest = 0.0
    func end(_ ended: Outcome) {
      guard outcome == nil else { return }
      outcome = ended
      if ended != .completed {
        reader.cancelReading()
        writer.cancelWriting()
      }
      done.signal()
    }
    for pair in pairs {
      let isVideo = pair.input.mediaType == .video
      pair.input.requestMediaDataWhenReady(on: queue) {
        while outcome == nil, pair.input.isReadyForMoreMediaData {
          guard writer.status == .writing else { return end(.failed) }
          guard let sample = pair.output.copyNextSampleBuffer() else {
            if reader.status == .failed { return end(.failed) }
            pair.input.markAsFinished()
            remaining -= 1
            if remaining == 0 { end(.completed) }
            return
          }
          if isVideo, duration > 0 {
            let time = CMTimeSubtract(CMSampleBufferGetPresentationTimeStamp(sample), range.start).seconds
            if time.isFinite { furthest = max(furthest, time / duration) }
            if !answer.tell(furthest) { return end(.cancelled) }
          }
          guard pair.input.append(sample) else { return end(.failed) }
        }
      }
    }
    done.wait()
    let copied = queue.sync { outcome ?? .failed }
    guard copied == .completed else { return copied }
    let finished = DispatchSemaphore(value: 0)
    writer.finishWriting { finished.signal() }
    finished.wait()
    guard writer.status == .completed, reader.status == .completed else { return .failed }
    // The last frame starts before the end: done is the whole way.
    _ = answer.tell(1)
    return .completed
  }
}
