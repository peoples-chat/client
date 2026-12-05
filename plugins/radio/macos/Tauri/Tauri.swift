// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1045). White Noise has no radio. Tauri has a Swift plugin API on iOS only; on a Mac the radio plugin
// builds the iOS sources unchanged (plugins/radio/ios/Sources), and this module stands in for the little of Tauri's iOS API
// they use: `Plugin`, `Invoke` and `Channel`, with the same names, the same JSON, and the same channel arguments
// (tauri/mobile/ios-api/Sources/Tauri/Invoke.swift and Channel.swift). What answers them is macos/Bridge.

import Foundation
import WebKit

let channelPrefix = "__CHANNEL__:"
/// Where `Invoke.parseArgs` puts what a `Channel` sends with, for the channels in the arguments.
let channelDataKey = CodingUserInfoKey(rawValue: "sendChannelData")!

/// A plugin, as Tauri's iOS API has it. The Mac makes it itself: nothing calls `load`.
open class Plugin: NSObject {
  public required override init() {
    super.init()
  }

  open func load(webview: WKWebView) {}
}

/// One call of a command: its arguments as JSON, and one answer, as Tauri's.
@objc public final class Invoke: NSObject {
  public let command: String
  let data: String
  /// `true` and the JSON of what it resolved with (none for nothing), or `false` and the rejection's JSON.
  let sendResponse: (Bool, String?) -> Void
  let sendChannelData: (UInt64, String) -> Void

  public init(
    command: String, data: String, sendResponse: @escaping (Bool, String?) -> Void,
    sendChannelData: @escaping (UInt64, String) -> Void
  ) {
    self.command = command
    self.data = data
    self.sendResponse = sendResponse
    self.sendChannelData = sendChannelData
  }

  public func parseArgs<T: Decodable>(_ type: T.Type) throws -> T {
    let decoder = JSONDecoder()
    decoder.userInfo[channelDataKey] = sendChannelData
    return try decoder.decode(type, from: Data(data.utf8))
  }

  public func resolve() {
    sendResponse(true, nil)
  }

  public func resolve<T: Encodable>(_ data: T) {
    do {
      sendResponse(true, String(decoding: try JSONEncoder().encode(data), as: UTF8.self))
    } catch {
      reject("couldn't write the answer: \(error)")
    }
  }

  /// As Tauri's: `{"message": …, "code": …}`.
  public func reject(_ message: String, code: String? = nil) {
    var payload = ["message": message]
    if let code { payload["code"] = code }
    let json = (try? JSONEncoder().encode(payload)).map { String(decoding: $0, as: UTF8.self) }
    sendResponse(false, json ?? #"{"message":"refused"}"#)
  }
}

/// A channel in a command's arguments, sent as `"__CHANNEL__:<id>"`, as Tauri's.
public final class Channel: Decodable {
  public let id: UInt64
  let handler: (UInt64, String) -> Void

  public required init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    let definition = try container.decode(String.self)
    guard definition.hasPrefix(channelPrefix), let id = UInt64(definition.dropFirst(channelPrefix.count)) else {
      throw DecodingError.dataCorruptedError(in: container, debugDescription: "not a channel: \(definition)")
    }
    guard let handler = decoder.userInfo[channelDataKey] as? (UInt64, String) -> Void else {
      throw DecodingError.dataCorruptedError(in: container, debugDescription: "no handler for the channel")
    }
    self.id = id
    self.handler = handler
  }

  public func send<T: Encodable>(_ data: T) throws {
    handler(id, String(decoding: try JSONEncoder().encode(data), as: UTF8.self))
  }
}
