// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (authorisation and device tokens)

import Tauri
import UIKit
import UserNotifications

struct ListenArgs: Decodable {
  let events: Channel
}

class PushPlugin: Plugin {
  @objc func listen(_ invoke: Invoke) throws {
    let events = try invoke.parseArgs(ListenArgs.self).events
    DispatchQueue.main.async {
      RemoteNotificationCallbacks.listen { event in
        switch event {
        case .token(let token):
          let hex = token.map { String(format: "%02x", $0) }.joined()
          events.send(["type": "token", "token": hex] as JSObject)
        case .failed:
          events.send(["type": "tokenFailed"] as JSObject)
        }
      }
      invoke.resolve()
    }
  }

  @objc func status(_ invoke: Invoke) {
    UNUserNotificationCenter.current().getNotificationSettings { settings in
      invoke.resolve(["permission": Self.permission(settings.authorizationStatus)] as JsonObject)
    }
  }

  @objc func requestPermission(_ invoke: Invoke) {
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound]) { granted, error in
      if error != nil {
        invoke.reject("the system did not ask")
      } else {
        invoke.resolve(["granted": granted] as JsonObject)
      }
    }
  }

  @objc func register(_ invoke: Invoke) {
    DispatchQueue.main.async {
      UIApplication.shared.registerForRemoteNotifications()
      invoke.resolve()
    }
  }

  /// APNs renews a token only when the app registers.
  @objc func setAutoInit(_ invoke: Invoke) {
    invoke.resolve()
  }

  private static func permission(_ status: UNAuthorizationStatus) -> String {
    switch status {
    case .authorized, .provisional, .ephemeral: return "granted"
    case .notDetermined: return "notDetermined"
    case .denied: return "denied"
    @unknown default: return "denied"
    }
  }
}

@_cdecl("init_plugin_push")
func initPlugin() -> Plugin {
  // Tauri calls this while the app is built, before UIKit makes the app's delegate.
  RemoteNotificationCallbacks.add()
  return PushPlugin()
}
