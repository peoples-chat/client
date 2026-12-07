// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (AppDelegate)

import ObjectiveC
import UIKit

/// The two callbacks of the app delegate that bring the device token. White Noise has them in its own delegate; here the
/// delegate is tao's, so they are added to its class.
///
/// UIKit asks a delegate what it answers to when it is set, so the class has to have them before UIKit makes the delegate.
/// Tauri creates this plugin while the app is built, after tao declared the class and before tao calls `UIApplicationMain`:
/// `add()` runs then. The app's delegate itself is never set or replaced, as UIKit owns it and keeps it only while it is set.
enum RemoteNotificationCallbacks {
  /// The class tao gives `UIApplicationMain` by name (`platform_impl/ios/view.rs`).
  static let delegateClassName = "AppDelegate"

  enum Event {
    case token(Data)
    case failed
  }

  /// All of the following is used on the main thread only: Tauri builds the app there, and UIKit calls its delegate there.
  private static var added = false
  private static var receiver: ((Event) -> Void)?
  /// What came before anyone listened.
  private static var kept: Event?

  /// Adds both callbacks to the delegate's class, keeping what the class already does with them. False without the class.
  @discardableResult
  static func add() -> Bool {
    if added { return true }
    guard let type = NSClassFromString(delegateClassName) else { return false }
    added = true

    let token: @convention(block) (AnyObject, UIApplication, NSData) -> Void = { _, _, data in
      deliver(.token(data as Data))
    }
    // The error's text is not for the user, and can name the app's signing.
    let failure: @convention(block) (AnyObject, UIApplication, NSError) -> Void = { _, _, _ in
      deliver(.failed)
    }
    addOrChain(type, #selector(UIApplicationDelegate.application(_:didRegisterForRemoteNotificationsWithDeviceToken:)), token)
    addOrChain(type, #selector(UIApplicationDelegate.application(_:didFailToRegisterForRemoteNotificationsWithError:)), failure)
    return true
  }

  /// Sends what comes from now on to `receiver`, and what was kept until now.
  static func listen(_ receiver: @escaping (Event) -> Void) {
    self.receiver = receiver
    if let event = kept {
      kept = nil
      receiver(event)
    }
  }

  private static func deliver(_ event: Event) {
    if let receiver {
      receiver(event)
    } else {
      kept = event
    }
  }

  private typealias Callback = @convention(c) (AnyObject, Selector, UIApplication, AnyObject) -> Void

  /// "v@:@@": no answer; the delegate, the selector and two objects.
  private static func addOrChain(_ type: AnyClass, _ selector: Selector, _ block: Any) {
    let ours = imp_implementationWithBlock(block)
    if class_addMethod(type, selector, ours, "v@:@@") { return }
    // The class has one already: it goes on being called, after ours.
    guard let method = class_getInstanceMethod(type, selector) else { return }
    let theirs = unsafeBitCast(method_getImplementation(method), to: Callback.self)
    let first = unsafeBitCast(ours, to: Callback.self)
    let both: @convention(block) (AnyObject, UIApplication, AnyObject) -> Void = { delegate, application, argument in
      first(delegate, selector, application, argument)
      theirs(delegate, selector, application, argument)
    }
    method_setImplementation(method, imp_implementationWithBlock(both))
  }
}
