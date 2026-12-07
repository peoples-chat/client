// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1084), after whitenoise-ios/whitenoise-iosTests/MediaVideoMetadataStrippingTests.swift
// (synthesizeTaggedVideoWithAudio, allMetadataStrings): films made and looked at for the back end's tests, on a Mac only. The
// app never calls them.

import AVFoundation
import CoreMedia
import CoreVideo
import Foundation

/// Where an answer goes: Rust's context and the JSON.
public typealias SampleReply = @convention(c) (UnsafeMutableRawPointer?, UnsafePointer<CChar>?) -> Void

private struct SampleRequest: Decodable {
  let path: String
  let width: Int
  let height: Int
  let seconds: Double
  let frameRate: Int
  let bitRate: Int
  /// `hevc` or `h264`.
  let codec: String
  /// A place written into the file's metadata, as a phone writes where it was filmed.
  let location: String?
  /// A quarter turn, as a phone held upright records.
  let upright: Bool
}

/// Writes a film of moving colour and grain with stereo sound to `path`, as a phone's camera would (`{"ok": true}`), for
/// `seconds` at `frameRate` and about `bitRate`.
@_cdecl("peoples_chat_share_write_sample_video")
public func peoplesChatShareWriteSampleVideo(
  _ request: UnsafePointer<CChar>?, _ reply: @escaping SampleReply, _ context: UnsafeMutableRawPointer?
) {
  let data = request.map { Data(String(cString: $0).utf8) } ?? Data()
  guard let request = try? JSONDecoder().decode(SampleRequest.self, from: data) else {
    "{\"ok\":false}".withCString { reply(context, $0) }
    return
  }
  DispatchQueue.global(qos: .userInitiated).async {
    let ok = (try? writeSample(request)) ?? false
    (ok ? "{\"ok\":true}" : "{\"ok\":false}").withCString { reply(context, $0) }
  }
}

private func writeSample(_ request: SampleRequest) throws -> Bool {
  let url = URL(fileURLWithPath: request.path)
  let writer = try AVAssetWriter(outputURL: url, fileType: url.pathExtension.lowercased() == "mov" ? .mov : .mp4)
  if let location = request.location {
    let item = AVMutableMetadataItem()
    item.keySpace = .quickTimeMetadata
    item.key = AVMetadataKey.quickTimeMetadataKeyLocationISO6709 as NSString
    item.value = location as NSString
    writer.metadata = [item]
  }
  let video = AVAssetWriterInput(
    mediaType: .video,
    outputSettings: [
      AVVideoCodecKey: request.codec == "hevc" ? AVVideoCodecType.hevc : AVVideoCodecType.h264,
      AVVideoWidthKey: request.width,
      AVVideoHeightKey: request.height,
      AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: request.bitRate],
    ])
  video.expectsMediaDataInRealTime = false
  if request.upright { video.transform = CGAffineTransform(rotationAngle: .pi / 2) }
  let adaptor = AVAssetWriterInputPixelBufferAdaptor(
    assetWriterInput: video,
    sourcePixelBufferAttributes: [
      kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
      kCVPixelBufferWidthKey as String: request.width,
      kCVPixelBufferHeightKey as String: request.height,
    ])
  let audio = AVAssetWriterInput(
    mediaType: .audio,
    outputSettings: [
      AVFormatIDKey: kAudioFormatMPEG4AAC, AVNumberOfChannelsKey: 2, AVSampleRateKey: 44_100, AVEncoderBitRateKey: 128_000,
    ])
  audio.expectsMediaDataInRealTime = false
  writer.add(video)
  writer.add(audio)
  guard writer.startWriting() else { return false }
  writer.startSession(atSourceTime: .zero)

  let (width, height) = (request.width, request.height)
  let frames = Int(request.seconds * Double(request.frameRate))
  // A cheap generator: grain needs no quality.
  var seed: UInt64 = 0x9E37_79B9_7F4A_7C15
  func next() -> UInt32 {
    seed ^= seed << 13
    seed ^= seed >> 7
    seed ^= seed << 17
    return UInt32(truncatingIfNeeded: seed)
  }
  // One picture of colour and grain, twice as wide, that moves across the frame; an eighth of the rows get fresh grain in
  // each frame, so that the encoder has something it cannot predict.
  var scene = [UInt32](repeating: 0, count: width * 2 * height)
  for y in 0..<height {
    for x in 0..<(width * 2) {
      let red = UInt32((x / 4) & 0xFF)
      let green = UInt32((y / 3) & 0xFF)
      scene[y * width * 2 + x] = 0xFF00_0000 | (red << 16) | (green << 8) | 0x60 | (next() & 0x3F3F3F)
    }
  }
  func picture(_ index: Int) -> CVPixelBuffer? {
    guard let pool = adaptor.pixelBufferPool else { return nil }
    var made: CVPixelBuffer?
    CVPixelBufferPoolCreatePixelBuffer(nil, pool, &made)
    guard let buffer = made else { return nil }
    CVPixelBufferLockBaseAddress(buffer, [])
    if let base = CVPixelBufferGetBaseAddress(buffer) {
      let row = CVPixelBufferGetBytesPerRow(buffer)
      let shift = (index * 6) % width
      scene.withUnsafeBufferPointer { scene in
        for y in 0..<height {
          let line = (base + y * row).assumingMemoryBound(to: UInt32.self)
          line.update(from: scene.baseAddress! + y * width * 2 + shift, count: width)
          if (y + index) % 8 == 0 {
            for x in 0..<width { line[x] = (line[x] & 0xFFC0_C0C0) | (next() & 0x3F3F3F) }
          }
        }
      }
    }
    CVPixelBufferUnlockBaseAddress(buffer, [])
    return buffer
  }
  // The tone, in blocks of 1024 frames. Both go in as the writer asks for them, on one queue, as it interleaves them.
  let blocks = Int(request.seconds * 44_100 / 1024)
  let queue = DispatchQueue(label: "chat.peoples.share.sample")
  let group = DispatchGroup()
  var failed = false
  var index = 0
  var block = 0
  group.enter()
  video.requestMediaDataWhenReady(on: queue) {
    while video.isReadyForMoreMediaData, index < frames, !failed {
      guard let buffer = picture(index) else {
        failed = true
        break
      }
      let time = CMTime(value: CMTimeValue(index), timescale: CMTimeScale(request.frameRate))
      if !adaptor.append(buffer, withPresentationTime: time) { failed = true }
      index += 1
    }
    if index >= frames || failed {
      video.markAsFinished()
      group.leave()
    }
  }
  group.enter()
  audio.requestMediaDataWhenReady(on: queue) {
    while audio.isReadyForMoreMediaData, block < blocks, !failed {
      guard let sample = toneSample(block), audio.append(sample) else {
        failed = true
        break
      }
      block += 1
    }
    if block >= blocks || failed {
      audio.markAsFinished()
      group.leave()
    }
  }
  // A writer that asks for nothing for a minute is stuck: the test fails rather than waits.
  guard group.wait(timeout: .now() + 60) == .success, !queue.sync(execute: { failed }) else {
    writer.cancelWriting()
    return false
  }
  let done = DispatchSemaphore(value: 0)
  writer.finishWriting { done.signal() }
  done.wait()
  return writer.status == .completed
}

private func toneSample(_ block: Int) -> CMSampleBuffer? {
  let frames = 1024
  var format = AudioStreamBasicDescription(
    mSampleRate: 44_100, mFormatID: kAudioFormatLinearPCM,
    mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked, mBytesPerPacket: 4, mFramesPerPacket: 1,
    mBytesPerFrame: 4, mChannelsPerFrame: 2, mBitsPerChannel: 16, mReserved: 0)
  var description: CMAudioFormatDescription?
  guard
    CMAudioFormatDescriptionCreate(
      allocator: nil, asbd: &format, layoutSize: 0, layout: nil, magicCookieSize: 0, magicCookie: nil, extensions: nil,
      formatDescriptionOut: &description) == noErr, let description
  else { return nil }
  var samples = [Int16](repeating: 0, count: frames * 2)
  for frame in 0..<frames {
    let time = Double(block * frames + frame) / 44_100
    let value = Int16(sin(2 * .pi * 440 * time) * 8000)
    samples[frame * 2] = value
    samples[frame * 2 + 1] = value
  }
  let length = samples.count * 2
  var block_: CMBlockBuffer?
  guard
    CMBlockBufferCreateWithMemoryBlock(
      allocator: nil, memoryBlock: nil, blockLength: length, blockAllocator: nil, customBlockSource: nil,
      offsetToData: 0, dataLength: length, flags: 0, blockBufferOut: &block_) == kCMBlockBufferNoErr, let block_
  else { return nil }
  _ = samples.withUnsafeBytes { bytes in
    CMBlockBufferReplaceDataBytes(with: bytes.baseAddress!, blockBuffer: block_, offsetIntoDestination: 0, dataLength: length)
  }
  var sample: CMSampleBuffer?
  CMAudioSampleBufferCreateReadyWithPacketDescriptions(
    allocator: nil, dataBuffer: block_, formatDescription: description, sampleCount: frames,
    presentationTimeStamp: CMTime(value: CMTimeValue(block * frames), timescale: 44_100), packetDescriptions: nil,
    sampleBufferOut: &sample)
  return sample
}

/// What a film is, as a player finds it: `{playable, width, height (as shown), seconds, videoBitRate, videoCodec,
/// audioCodec, trackKinds, frames (each decoded), metadata (every string in it)}`, or `{playable: false}`.
@_cdecl("peoples_chat_share_probe_video")
public func peoplesChatShareProbeVideo(
  _ path: UnsafePointer<CChar>?, _ reply: @escaping SampleReply, _ context: UnsafeMutableRawPointer?
) {
  let url = URL(fileURLWithPath: path.map { String(cString: $0) } ?? "")
  DispatchQueue.global(qos: .userInitiated).async {
    let object = (try? probe(url)) ?? ["playable": false]
    let data = (try? JSONSerialization.data(withJSONObject: object)) ?? Data("{\"playable\":false}".utf8)
    String(decoding: data, as: UTF8.self).withCString { reply(context, $0) }
  }
}

/// Loads `keys` of `object`, waiting on this background thread.
private func loaded(_ object: AVAsynchronousKeyValueLoading, _ keys: [String]) -> Bool {
  let done = DispatchSemaphore(value: 0)
  object.loadValuesAsynchronously(forKeys: keys) { done.signal() }
  done.wait()
  return keys.allSatisfy { object.statusOfValue(forKey: $0, error: nil) == .loaded }
}

private func probe(_ url: URL) throws -> [String: Any] {
  let asset = AVURLAsset(url: url)
  let keys = ["tracks", "duration", "playable", "metadata", "commonMetadata", "availableMetadataFormats"]
  guard loaded(asset, keys), let video = asset.tracks(withMediaType: .video).first,
    loaded(video, ["naturalSize", "preferredTransform", "estimatedDataRate", "formatDescriptions"])
  else { return ["playable": false] }
  let audio = asset.tracks(withMediaType: .audio).first
  let shown = video.naturalSize.applying(video.preferredTransform)
  let fourcc = { (format: Any?) -> String in
    guard let format else { return "" }
    let code = CMFormatDescriptionGetMediaSubType(format as! CMFormatDescription)
    return String(bytes: [24, 16, 8, 0].map { UInt8((code >> $0) & 0xFF) }, encoding: .ascii) ?? ""
  }
  var items = asset.metadata + asset.commonMetadata
  for format in asset.availableMetadataFormats { items += asset.metadata(forFormat: format) }
  for track in asset.tracks {
    _ = loaded(track, ["metadata"])
    items += track.metadata
  }
  let strings = items.compactMap(\.stringValue).filter { !$0.isEmpty }
  // Played: every frame decoded.
  let reader = try AVAssetReader(asset: asset)
  let output = AVAssetReaderTrackOutput(
    track: video, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange])
  reader.add(output)
  guard reader.startReading() else { return ["playable": false] }
  var frames = 0
  while let sample = output.copyNextSampleBuffer() {
    if CMSampleBufferGetImageBuffer(sample) != nil { frames += 1 }
  }
  return [
    "playable": asset.isPlayable && reader.status == .completed,
    "width": Int(abs(shown.width).rounded()),
    "height": Int(abs(shown.height).rounded()),
    "seconds": asset.duration.seconds,
    "videoBitRate": Double(video.estimatedDataRate),
    "videoCodec": fourcc(video.formatDescriptions.first),
    "audioCodec": fourcc(audio?.formatDescriptions.first),
    "trackKinds": asset.tracks.map(\.mediaType.rawValue),
    "frames": frames,
    "metadata": strings,
  ]
}
