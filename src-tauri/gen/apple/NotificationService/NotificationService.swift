// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/NotificationServiceExtension/NotificationService.swift, and the live
// environment of whitenoise-ios/Shared/NotificationServiceWakeCoordinator.swift (`NotificationServiceWakeEnvironment.live`)
// with the container of whitenoise-ios/Shared/AppContainerConfig.swift.
import Foundation
import OSLog
import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
  /// Shared across the extension process so consecutive pushes run one after another even if iOS constructs a fresh
  /// extension instance.
  private static let coordinator = NotificationServiceWakeCoordinator(environment: .live)
  private let instanceID = UUID()

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    Self.coordinator.didReceive(request, ownerID: instanceID, withContentHandler: contentHandler)
  }

  override func serviceExtensionTimeWillExpire() {
    Self.coordinator.serviceExtensionTimeWillExpire(ownerID: instanceID)
  }
}

extension NotificationServiceWakeEnvironment {
  private static let log = Logger(
    subsystem: Bundle.main.bundleIdentifier ?? "dk.alexandra.peoples.chat.NotificationService",
    category: "notification-service"
  )

  static let live = NotificationServiceWakeEnvironment(
    collect: { waitedMs in
      // Without the App Group's container there is nothing to open: the generic words.
      guard let folder = AppContainer.appDataDirectory() else { return nil }
      let answer: UnsafeMutablePointer<CChar>? = folder.path.withCString { path in
        pc_wake_collect(path, 0, waitedMs)
      }
      guard let answer else { return nil }
      defer { pc_wake_free(answer) }
      return WakeReport.decode(Data(String(cString: answer).utf8))
    },
    submitAdditional: { notification, applicationBadgeCount in
      // A wake alerts once, through its primary. The rest land quietly in Notification Center, handed over before the
      // primary is delivered so that the extension's end cannot drop them.
      let content = NotificationContentDecorator.makeContent(
        for: notification,
        applicationBadgeCount: applicationBadgeCount,
        alerting: .quiet
      )
      let request = UNNotificationRequest(
        identifier: notification.presentation.identifier,
        content: content,
        trigger: nil
      )
      UNUserNotificationCenter.current().add(request, withCompletionHandler: nil)
    },
    finished: { outcome, durationMs, notificationCount in
      log.info(
        "wake_finished outcome=\(outcome, privacy: .public) duration_ms=\(durationMs, privacy: .public) notification_count=\(notificationCount, privacy: .public)"
      )
    }
  )
}

/// The folder the app keeps its data in: `peoples.chat` in the App Group's container, which the app finds the same way
/// (core/crates/domain/src/session/lifecycle/app_group.rs).
enum AppContainer {
  static let productDirectory = "peoples.chat"

  static func appDataDirectory() -> URL? {
    guard
      let identifier = Bundle.main.object(forInfoDictionaryKey: "AppGroupIdentifier") as? String,
      !identifier.isEmpty,
      let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: identifier)
    else { return nil }
    return container.appendingPathComponent(productDirectory, isDirectory: true)
  }
}
