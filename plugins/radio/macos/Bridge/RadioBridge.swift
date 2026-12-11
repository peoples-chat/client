// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1045). White Noise has no radio. The Mac's way in to the radio plugin of iOS (ios/Sources/RadioPlugin.swift,
// built unchanged): one C function that Rust calls with a command, its arguments as JSON, and where the answer goes
// (plugins/radio/src/macos.rs). Tauri does the same on iOS through its own plugin API, which a Mac doesn't have.

import Foundation
import Tauri

/// Where an answer goes: Rust's context, whether the command resolved, and the JSON it resolved or rejected with.
public typealias RadioReply = @convention(c) (UnsafeMutableRawPointer?, Bool, UnsafePointer<CChar>?) -> Void
/// Where a channel's message goes: Rust's context and the message's JSON.
public typealias RadioEvent = @convention(c) (UnsafeMutableRawPointer?, UnsafePointer<CChar>?) -> Void
/// Rust's context of a channel, once nothing sends on it any more.
public typealias RadioRelease = @convention(c) (UnsafeMutableRawPointer?) -> Void

/// The one plugin, made at the first call. Making it touches no Bluetooth: its central is made when a command needs it.
private let plugin = RadioPlugin()

/// The answer to one call, given once. A call the plugin let go of without an answer (a link replaced before it was up)
/// is rejected as it goes, so that Rust's side of it is always freed.
private final class Answer {
  private let reply: RadioReply
  private let context: UnsafeMutableRawPointer?
  private let lock = NSLock()
  private var answered = false

  init(reply: @escaping RadioReply, context: UnsafeMutableRawPointer?) {
    self.reply = reply
    self.context = context
  }

  func send(_ resolved: Bool, _ json: String?) {
    lock.lock()
    let first = !answered
    answered = true
    lock.unlock()
    guard first else { return }
    if let json {
      json.withCString { reply(context, resolved, $0) }
    } else {
      reply(context, resolved, nil)
    }
  }

  deinit {
    send(false, #"{"message":"the call ended without an answer","code":"link"}"#)
  }
}

/// A channel's way to Rust, released once the link that sends on it is gone.
private final class Events {
  private let event: RadioEvent
  private let release: RadioRelease?
  private let context: UnsafeMutableRawPointer?

  init(event: @escaping RadioEvent, release: RadioRelease?, context: UnsafeMutableRawPointer?) {
    self.event = event
    self.release = release
    self.context = context
  }

  func send(_ json: String) {
    json.withCString { event(context, $0) }
  }

  deinit {
    release?(context)
  }
}

/// Runs the plugin's `command` (`scan`, `bonded`, `connect`, `write`, `disconnect`, `keepLinks`) with `args`, a JSON object.
/// `reply` hears the answer once, on any thread. A `connect` gives `event` for its channel, which hears each of the link's
/// messages, and `release` once the channel is done with.
@_cdecl("peoples_chat_radio_invoke")
public func peoplesChatRadioInvoke(
  _ command: UnsafePointer<CChar>,
  _ args: UnsafePointer<CChar>,
  _ reply: @escaping RadioReply,
  _ replyContext: UnsafeMutableRawPointer?,
  _ event: RadioEvent?,
  _ eventContext: UnsafeMutableRawPointer?,
  _ release: RadioRelease?
) {
  let answer = Answer(reply: reply, context: replyContext)
  let events = event.map { Events(event: $0, release: release, context: eventContext) }
  let name = String(cString: command)
  let invoke = Invoke(
    command: name, data: String(cString: args),
    sendResponse: { resolved, json in answer.send(resolved, json) },
    sendChannelData: { _, json in events?.send(json) })
  do {
    switch name {
    case "scan": try plugin.scan(invoke)
    case "bonded": try plugin.bonded(invoke)
    case "connect": try plugin.connect(invoke)
    case "write": try plugin.write(invoke)
    case "disconnect": try plugin.disconnect(invoke)
    case "keepLinks": try plugin.keepLinks(invoke)
    case "log": try plugin.log(invoke)
    default: invoke.reject("no such command: \(name)", code: RadioPolicy.link)
    }
  } catch {
    invoke.reject("couldn't read the arguments: \(error)", code: RadioPolicy.link)
  }
}
