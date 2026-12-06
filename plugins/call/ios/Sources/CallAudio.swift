// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. The audio session of a CallKit call as Apple's "Making and receiving VoIP calls with CallKit"
// sets it up, and as libwebrtc's iOS audio device module expects it (RTCAudioSession: useManualAudio, isAudioEnabled,
// audioSessionDidActivate). See plugins/call/README.md.

import AVFoundation
import Foundation

/// Where the call's sound goes, as the back end names it (`AudioRoute`).
enum CallRoute: String {
  case earpiece, speaker, bluetooth, wired

  /// The route of the first output: the loudspeaker, the receiver at the ear, or a headset.
  static func of(_ route: AVAudioSessionRouteDescription) -> CallRoute {
    guard let port = route.outputs.first?.portType else { return .earpiece }
    switch port {
    case .builtInSpeaker: return .speaker
    case .builtInReceiver: return .earpiece
    case .bluetoothHFP, .bluetoothA2DP, .bluetoothLE, .carAudio: return .bluetooth
    case .headphones, .usbAudio, .lineOut, .HDMI, .airPlay: return .wired
    default: return .earpiece
    }
  }
}

/// The app's audio session during a call, and libwebrtc's part of it.
///
/// CallKit activates the session itself, with the priority of a phone call, and says so (`didActivate`); libwebrtc must
/// not start its audio unit before that. Its `RTCAudioSession` is told to wait (`useManualAudio`), and then that the
/// session is up. libwebrtc's Objective-C classes are linked into the app with the engine (src-tauri/build.rs), but this
/// package cannot import them, so they are reached through the Objective-C runtime; without the engine nothing happens.
@MainActor
final class CallAudio {
  /// Told where the sound went, whoever moved it: the user on the system's screen, a headset, `setSpeaker`.
  var onRoute: ((CallRoute) -> Void)?
  private var observer: NSObjectProtocol?

  init() {
    observer = NotificationCenter.default.addObserver(
      forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.routeChanged() }
    }
  }

  var route: CallRoute { CallRoute.of(AVAudioSession.sharedInstance().currentRoute) }

  /// Before CallKit activates the session: a voice call, with Bluetooth headsets. The earpiece first, as on a phone call.
  func configure(video: Bool) {
    let session = AVAudioSession.sharedInstance()
    do {
      try session.setCategory(
        .playAndRecord, mode: video ? .videoChat : .voiceChat, options: [.allowBluetooth])
    } catch {
      NSLog("peoples.chat call: the audio session could not be set up: \(error.localizedDescription)")
    }
  }

  /// The system holds the call: libwebrtc waits for CallKit's activation. `false`: the system did not take the call, so
  /// the engine runs its audio by itself, as without CallKit.
  func handOver(_ toCallKit: Bool) {
    webrtc(set: "useManualAudio", toCallKit)
    if !toCallKit { webrtc(set: "isAudioEnabled", true) }
  }

  func activated(_ session: AVAudioSession) {
    webrtc(call: "audioSessionDidActivate:", with: session)
    webrtc(set: "isAudioEnabled", true)
    routeChanged()
  }

  func deactivated(_ session: AVAudioSession) {
    webrtc(call: "audioSessionDidDeactivate:", with: session)
    webrtc(set: "isAudioEnabled", false)
  }

  /// The loudspeaker, or back to the receiver; a connected headset takes the sound when the override is off.
  func setSpeaker(_ on: Bool) {
    do {
      try AVAudioSession.sharedInstance().overrideOutputAudioPort(on ? .speaker : .none)
    } catch {
      NSLog("peoples.chat call: the loudspeaker could not be switched: \(error.localizedDescription)")
    }
    routeChanged()
  }

  private var last: CallRoute?

  private func routeChanged() {
    let now = route
    guard now != last else { return }
    last = now
    onRoute?(now)
  }

  /// The call is over: the next one starts from the earpiece, and says its route again.
  func reset() {
    last = nil
  }

  // MARK: libwebrtc's RTCAudioSession, through the Objective-C runtime.

  /// Which class names the engine's audio session has: Google's, or a build with LiveKit's prefix.
  static let classNames = ["RTCAudioSession", "LKRTCAudioSession"]

  /// The engine's shared session, or nil when the engine is not linked.
  static let engineSession: NSObject? = {
    let shared = NSSelectorFromString("sharedInstance")
    for name in classNames {
      guard let type = NSClassFromString(name) as? NSObject.Type, type.responds(to: shared) else { continue }
      NSLog("peoples.chat call: libwebrtc's audio session is \(name)")
      return type.perform(shared)?.takeUnretainedValue() as? NSObject
    }
    NSLog("peoples.chat call: libwebrtc's audio session is not linked")
    return nil
  }()

  private func webrtc(set key: String, _ value: Bool) {
    guard let session = Self.engineSession else { return }
    let setter = NSSelectorFromString("set" + key.prefix(1).uppercased() + key.dropFirst() + ":")
    guard session.responds(to: setter) else { return }
    // RTCAudioSession's own lock: its setters expect it held.
    lockEngine(session, true)
    session.setValue(value, forKey: key)
    lockEngine(session, false)
  }

  private func webrtc(call selector: String, with session: AVAudioSession) {
    guard let engine = Self.engineSession else { return }
    let method = NSSelectorFromString(selector)
    guard engine.responds(to: method) else { return }
    engine.perform(method, with: session)
  }

  private func lockEngine(_ session: NSObject, _ locking: Bool) {
    let method = NSSelectorFromString(locking ? "lockForConfiguration" : "unlockForConfiguration")
    if session.responds(to: method) { session.perform(method) }
  }
}
