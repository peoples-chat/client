// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (AppDelegate)

import ObjectiveC
import UIKit

/// The two callbacks of the app delegate that bring the device token. White Noise has them in its own delegate; here the
/// delegate is tao's, so they are added to its class while the app runs.
@MainActor
enum RemoteNotificationCallbacks {
  private static var installed = false

  static func install(
    onToken: @escaping (Data) -> Void,
    onFailure: @escaping () -> Void
  ) {
    let application = UIApplication.shared
    guard !installed, let delegate = application.delegate, let type = object_getClass(delegate) else { return }
    installed = true

    let tokenSelector = #selector(UIApplicationDelegate.application(_:didRegisterForRemoteNotificationsWithDeviceToken:))
    let token: @convention(block) (AnyObject, UIApplication, NSData) -> Void = { _, _, data in
      onToken(data as Data)
    }
    let failureSelector = #selector(UIApplicationDelegate.application(_:didFailToRegisterForRemoteNotificationsWithError:))
    let failure: @convention(block) (AnyObject, UIApplication, NSError) -> Void = { _, _, _ in
      // The error's text is not for the user, and can name the app's signing.
      onFailure()
    }
    // "v@:@@": no answer; the delegate, the selector and two objects.
    for (selector, block) in [(tokenSelector, token as Any), (failureSelector, failure as Any)] {
      class_replaceMethod(type, selector, imp_implementationWithBlock(block), "v@:@@")
    }

    // UIKit asks a delegate once what it answers to. Setting it again makes UIKit ask again.
    application.delegate = nil
    application.delegate = delegate
  }
}
