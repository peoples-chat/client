// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls, and Pika's iOS app carries its calls in its own screens. The system's side of a call as
// Apple's CallKit has it (CXProvider, CXCallController, "Making and receiving VoIP calls with CallKit"). See
// plugins/call/README.md.

import AVFoundation
import CallKit
import Tauri
import UIKit

struct ListenArgs: Decodable {
  let events: Channel
}

struct IncomingArgs: Decodable {
  let callId: String
  let caller: String
  let video: Bool
}

struct OutgoingArgs: Decodable {
  let callId: String
  let callee: String
  let video: Bool
}

struct CallArgs: Decodable {
  let callId: String
}

struct EndedArgs: Decodable {
  let callId: String
  let reason: String
}

struct MutedArgs: Decodable {
  let callId: String
  let muted: Bool
}

struct SpeakerArgs: Decodable {
  let callId: String
  let speaker: Bool
}

/// The calls the system holds, by the app's call id. CallKit names a call by a UUID; the app's ids are UUIDs (Pika makes
/// them so), and another id gets one of its own.
@MainActor
final class CallCenter: NSObject, CXProviderDelegate {
  private let provider: CXProvider
  private let controller = CXCallController()
  let audio = CallAudio()
  /// The back end's channel, once it listens.
  var events: Channel?

  private struct Held {
    let uuid: UUID
    let outgoing: Bool
    var answered = false
    var muted = false
  }
  private var calls: [String: Held] = [:]

  override init() {
    let configuration = CXProviderConfiguration()
    configuration.supportsVideo = true
    configuration.maximumCallGroups = 1
    configuration.maximumCallsPerCallGroup = 1
    configuration.supportedHandleTypes = [.generic]
    // A private messenger: its calls stay out of the Phone app's Recents, and so out of iCloud's call history.
    configuration.includesCallsInRecents = false
    provider = CXProvider(configuration: configuration)
    super.init()
    provider.setDelegate(self, queue: nil)
    audio.onRoute = { [weak self] route in self?.routeChanged(route) }
    // Once per launch: whether the engine's audio session is there to hand CallKit's activation to.
    NSLog(
      "peoples.chat call: CallKit provider ready; libwebrtc audio session \(CallAudio.engineSession == nil ? "absent" : "found")"
    )
  }

  private func send(_ type: String, _ callId: String, _ extra: JSObject = [:]) {
    var event: JSObject = ["type": type, "callId": callId]
    for (key, value) in extra { event[key] = value }
    events?.send(event)
  }

  private func id(of uuid: UUID) -> String? {
    calls.first { $0.value.uuid == uuid }?.key
  }

  private static func update(name: String, video: Bool) -> CXCallUpdate {
    let update = CXCallUpdate()
    update.remoteHandle = CXHandle(type: .generic, value: name)
    update.localizedCallerName = name
    update.hasVideo = video
    update.supportsHolding = false
    update.supportsGrouping = false
    update.supportsUngrouping = false
    update.supportsDTMF = false
    return update
  }

  // MARK: What the back end reports.

  func reportIncoming(_ args: IncomingArgs, done: @escaping (Bool) -> Void) {
    guard calls[args.callId] == nil else { return done(true) }
    let uuid = UUID(uuidString: args.callId) ?? UUID()
    calls[args.callId] = Held(uuid: uuid, outgoing: false)
    audio.configure(video: args.video)
    provider.reportNewIncomingCall(with: uuid, update: Self.update(name: args.caller, video: args.video)) {
      error in
      MainActor.assumeIsolated {
        if let error {
          // Do Not Disturb, a blocked caller, or no CallKit (the simulator): the app's own screen rings alone.
          NSLog("peoples.chat call: the system did not take an incoming call: \(error.localizedDescription)")
          self.calls[args.callId] = nil
          self.audio.handOver(false)
          return done(false)
        }
        self.audio.handOver(true)
        done(true)
      }
    }
  }

  func reportOutgoing(_ args: OutgoingArgs, done: @escaping (Bool) -> Void) {
    guard calls[args.callId] == nil else { return done(true) }
    let uuid = UUID(uuidString: args.callId) ?? UUID()
    calls[args.callId] = Held(uuid: uuid, outgoing: true)
    audio.configure(video: args.video)
    let start = CXStartCallAction(call: uuid, handle: CXHandle(type: .generic, value: args.callee))
    start.isVideo = args.video
    controller.request(CXTransaction(action: start)) { error in
      MainActor.assumeIsolated {
        if let error {
          NSLog("peoples.chat call: the system did not take an outgoing call: \(error.localizedDescription)")
          self.calls[args.callId] = nil
          self.audio.handOver(false)
          return done(false)
        }
        self.provider.reportCall(with: uuid, updated: Self.update(name: args.callee, video: args.video))
        self.audio.handOver(true)
        done(true)
      }
    }
  }

  /// Taken in the app: the system's incoming call screen gives way to the call.
  func reportAnswered(_ callId: String) {
    guard let held = calls[callId], !held.answered else { return }
    calls[callId]?.answered = true
    controller.request(CXTransaction(action: CXAnswerCallAction(call: held.uuid))) { error in
      if let error { NSLog("peoples.chat call: the system did not answer: \(error.localizedDescription)") }
    }
  }

  func reportConnecting(_ callId: String) {
    guard let held = calls[callId], held.outgoing else { return }
    provider.reportOutgoingCall(with: held.uuid, startedConnectingAt: Date())
  }

  func reportConnected(_ callId: String) {
    guard let held = calls[callId], held.outgoing else { return }
    provider.reportOutgoingCall(with: held.uuid, connectedAt: Date())
  }

  func reportEnded(_ callId: String, reason: String) {
    guard let held = calls.removeValue(forKey: callId) else { return }
    let why: CXCallEndedReason =
      switch reason {
      case "unanswered": .unanswered
      case "answeredElsewhere": .answeredElsewhere
      case "declinedElsewhere": .declinedElsewhere
      case "failed": .failed
      default: .remoteEnded
      }
    provider.reportCall(with: held.uuid, endedAt: Date(), reason: why)
    if calls.isEmpty { audio.reset() }
  }

  func setMuted(_ callId: String, _ muted: Bool) {
    guard let held = calls[callId], held.muted != muted else { return }
    calls[callId]?.muted = muted
    controller.request(CXTransaction(action: CXSetMutedCallAction(call: held.uuid, muted: muted))) { error in
      if let error { NSLog("peoples.chat call: the system did not mute: \(error.localizedDescription)") }
    }
  }

  func setSpeaker(_ callId: String, _ speaker: Bool) {
    guard calls[callId] != nil else { return }
    audio.setSpeaker(speaker)
  }

  private func routeChanged(_ route: CallRoute) {
    for callId in calls.keys { send("route", callId, ["route": route.rawValue]) }
  }

  // MARK: What the system's screen does.

  nonisolated func providerDidReset(_ provider: CXProvider) {
    MainActor.assumeIsolated {
      for callId in calls.keys { send("end", callId) }
      calls.removeAll()
      audio.reset()
    }
  }

  nonisolated func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
    // The app asked for it (reportOutgoing): the call is placed already.
    action.fulfill()
  }

  nonisolated func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    MainActor.assumeIsolated {
      guard let callId = id(of: action.callUUID) else { return action.fail() }
      let fromApp = calls[callId]?.answered ?? false
      calls[callId]?.answered = true
      if !fromApp { send("answer", callId) }
      action.fulfill()
    }
  }

  nonisolated func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    MainActor.assumeIsolated {
      if let callId = id(of: action.callUUID) {
        calls[callId] = nil
        send("end", callId)
      }
      if calls.isEmpty { audio.reset() }
      action.fulfill()
    }
  }

  nonisolated func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
    MainActor.assumeIsolated {
      if let callId = id(of: action.callUUID) {
        calls[callId]?.muted = action.isMuted
        send("muted", callId, ["muted": action.isMuted])
      }
      action.fulfill()
    }
  }

  nonisolated func provider(_ provider: CXProvider, perform action: CXSetHeldCallAction) {
    // The app's calls cannot be held: another call taken ends this one (maximumCallGroups is 1).
    action.fail()
  }

  nonisolated func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
    MainActor.assumeIsolated { audio.activated(audioSession) }
  }

  nonisolated func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
    MainActor.assumeIsolated { audio.deactivated(audioSession) }
  }
}

class CallPlugin: Plugin {
  @MainActor private lazy var center = CallCenter()

  @objc func listen(_ invoke: Invoke) throws {
    let events = try invoke.parseArgs(ListenArgs.self).events
    DispatchQueue.main.async {
      self.center.events = events
      invoke.resolve()
    }
  }

  @objc func reportIncoming(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(IncomingArgs.self)
    DispatchQueue.main.async {
      self.center.reportIncoming(args) { taken in invoke.resolve(["taken": taken] as JsonObject) }
    }
  }

  @objc func reportOutgoing(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(OutgoingArgs.self)
    DispatchQueue.main.async {
      self.center.reportOutgoing(args) { taken in invoke.resolve(["taken": taken] as JsonObject) }
    }
  }

  @objc func reportAnswered(_ invoke: Invoke) throws {
    let callId = try invoke.parseArgs(CallArgs.self).callId
    onMain(invoke) { $0.reportAnswered(callId) }
  }

  @objc func reportConnecting(_ invoke: Invoke) throws {
    let callId = try invoke.parseArgs(CallArgs.self).callId
    onMain(invoke) { $0.reportConnecting(callId) }
  }

  @objc func reportConnected(_ invoke: Invoke) throws {
    let callId = try invoke.parseArgs(CallArgs.self).callId
    onMain(invoke) { $0.reportConnected(callId) }
  }

  @objc func reportEnded(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(EndedArgs.self)
    onMain(invoke) { $0.reportEnded(args.callId, reason: args.reason) }
  }

  @objc func setMuted(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(MutedArgs.self)
    onMain(invoke) { $0.setMuted(args.callId, args.muted) }
  }

  @objc func setSpeaker(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SpeakerArgs.self)
    onMain(invoke) { $0.setSpeaker(args.callId, args.speaker) }
  }

  private func onMain(_ invoke: Invoke, _ work: @escaping @MainActor (CallCenter) -> Void) {
    DispatchQueue.main.async {
      MainActor.assumeIsolated { work(self.center) }
      invoke.resolve()
    }
  }
}

@_cdecl("init_plugin_call")
func initPlugin() -> Plugin {
  return CallPlugin()
}
