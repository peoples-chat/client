// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/AppLock.swift (AppLockCapability, systemAuthenticate) and
// Profile/QRScannerFailure.swift, QRScannerUnavailableView.swift (camera authorisation, openSettings)

import AVFoundation
import LocalAuthentication
import Tauri
import UIKit
import WebKit

struct ListenArgs: Decodable {
  let events: Channel
}

struct AuthenticateArgs: Decodable {
  let reason: String
}

struct PrivacyArgs: Decodable {
  let hideContent: Bool
  let lock: Bool
}

struct ReleaseArgs: Decodable {
  let cover: Int
}

class PhonePlugin: Plugin {
  @MainActor private lazy var cover = PrivacyCover()

  /// Tauri calls it on the main thread, with the web view it made.
  @objc override func load(webview: WKWebView) {
    MainActor.assumeIsolated { cover.observe(webview) }
  }

  @objc func listen(_ invoke: Invoke) throws {
    let events = try invoke.parseArgs(ListenArgs.self).events
    DispatchQueue.main.async {
      self.cover.onChange = { phase, number in
        let change: JSObject = [
          "phase": phase, "atMs": Date().timeIntervalSince1970 * 1000, "cover": number,
        ]
        events.send(change)
      }
      invoke.resolve()
    }
  }

  @objc func capability(_ invoke: Invoke) {
    let context = LAContext()
    let available = context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
    invoke.resolve(["available": available, "biometry": Self.biometry(context.biometryType)] as JsonObject)
  }

  @objc func authenticate(_ invoke: Invoke) throws {
    let reason = try invoke.parseArgs(AuthenticateArgs.self).reason
    LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { authenticated, _ in
      invoke.resolve(["authenticated": authenticated] as JsonObject)
    }
  }

  @objc func setPrivacy(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(PrivacyArgs.self)
    DispatchQueue.main.async {
      self.cover.set(hideContent: args.hideContent, lock: args.lock)
      invoke.resolve()
    }
  }

  @objc func releaseCover(_ invoke: Invoke) throws {
    let number = try invoke.parseArgs(ReleaseArgs.self).cover
    DispatchQueue.main.async {
      self.cover.release(number)
      invoke.resolve()
    }
  }

  @objc func cameraAccess(_ invoke: Invoke) {
    invoke.resolve(["access": Self.access(AVCaptureDevice.authorizationStatus(for: .video))] as JsonObject)
  }

  @objc func openSettings(_ invoke: Invoke) {
    DispatchQueue.main.async {
      guard let url = URL(string: UIApplication.openSettingsURLString) else {
        invoke.resolve(["opened": false] as JsonObject)
        return
      }
      UIApplication.shared.open(url) { opened in
        invoke.resolve(["opened": opened] as JsonObject)
      }
    }
  }

  private static func biometry(_ type: LABiometryType) -> String {
    switch type {
    case .faceID: return "faceId"
    case .touchID: return "touchId"
    case .none: return "none"
    default:
      if #available(iOS 17.0, *), type == .opticID { return "opticId" }
      return "none"
    }
  }

  private static func access(_ status: AVAuthorizationStatus) -> String {
    switch status {
    case .authorized: return "granted"
    case .notDetermined: return "notDetermined"
    case .restricted: return "restricted"
    case .denied: return "denied"
    @unknown default: return "denied"
    }
  }
}

@_cdecl("init_plugin_phone")
func initPlugin() -> Plugin {
  return PhonePlugin()
}
