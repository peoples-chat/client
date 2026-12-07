// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/NotificationContentDecorator.swift
import Foundation
import UserNotifications

/// The keys the app's notifications carry (plugins/notify/ios/Sources/NotifyPlugin.swift, `NotificationKeys`): a tap on
/// a notification the extension made opens its chat as a tap on one the app made does, and Reply and Mark as read work.
enum NotificationKeys {
  static let accountRef = "dm_account_ref"
  static let groupIdHex = "dm_group_id_hex"
  static let notificationKey = "dm_notification_key"
  static let messageIdHex = "dm_message_id_hex"
  static let isMention = "dm_is_mention"
  static let accountIdHex = "dm_account_id_hex"
  static let disposition = "dm_delivery_disposition"
  static let quiet = "quiet"
  static let fallback = "fallback"
  static let messageCategory = "dm_message_actions"
}

/// The words of a notification that shows nothing of a message: the Rust side's `generic_content_text`, in English, for
/// a wake that has no report at all. The push server sends the same words (docs/push-plan.md, part 3).
enum GenericWords {
  static let title = "peoples.chat"
  static let body = "New encrypted message"
}

enum NotificationContentDecorator {
  /// A quiet presentation lands in Notification Center, in its chat's stack, without a banner, sound, or lit screen.
  enum Alerting {
    case audible
    case quiet
  }

  static func apply(
    _ notification: WakeReport.Notification,
    to content: UNMutableNotificationContent,
    applicationBadgeCount: Int? = nil,
    alerting: Alerting = .audible
  ) {
    let presentation = notification.presentation
    content.title = notification.title
    content.body = notification.body
    applyAlerting(alerting, to: content)
    content.threadIdentifier = presentation.threadIdentifier
    content.targetContentIdentifier = presentation.identifier
    if let applicationBadgeCount {
      applyApplicationBadgeCount(applicationBadgeCount, to: content)
    }
    if presentation.category == "message" {
      content.categoryIdentifier = NotificationKeys.messageCategory
    }
    var userInfo = content.userInfo
    userInfo[NotificationKeys.accountRef] = presentation.route.accountRef
    userInfo[NotificationKeys.groupIdHex] = presentation.route.groupIdHex
    userInfo[NotificationKeys.notificationKey] = presentation.route.notificationKey
    userInfo[NotificationKeys.isMention] = presentation.isMention ? "1" : "0"
    userInfo[NotificationKeys.accountIdHex] = presentation.accountIdHex
    if let message = presentation.route.messageIdHex {
      userInfo[NotificationKeys.messageIdHex] = message
    }
    content.userInfo = userInfo
  }

  static func makeContent(
    for notification: WakeReport.Notification,
    applicationBadgeCount: Int? = nil,
    alerting: Alerting = .audible
  ) -> UNMutableNotificationContent {
    let content = UNMutableNotificationContent()
    apply(notification, to: content, applicationBadgeCount: applicationBadgeCount, alerting: alerting)
    return content
  }

  static func applyAlerting(_ alerting: Alerting, to content: UNMutableNotificationContent) {
    switch alerting {
    case .audible:
      content.sound = .default
    case .quiet:
      content.sound = nil
      content.interruptionLevel = .passive
    }
  }

  /// Content for a wake the extension can't present from local state. It cannot drop the alert that woke it, so empty
  /// copy becomes the generic title and body rather than a blank notification.
  static func applyFallback(
    to content: UNMutableNotificationContent,
    title: String = GenericWords.title,
    body: String = GenericWords.body
  ) {
    content.userInfo[NotificationKeys.disposition] = NotificationKeys.fallback
    if content.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      content.title = title
    }
    if content.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      content.body = body
    }
  }

  /// Without the filtering entitlement the extension cannot drop the alert that woke it, so a fully muted wake keeps
  /// the generic content but sheds its banner and sound: the record lands silently in Notification Center.
  static func applyQuietDelivery(
    to content: UNMutableNotificationContent,
    title: String = GenericWords.title,
    body: String = GenericWords.body
  ) {
    applyFallback(to: content, title: title, body: body)
    content.userInfo[NotificationKeys.disposition] = NotificationKeys.quiet
    applyAlerting(.quiet, to: content)
  }

  static func applyApplicationBadgeCount(_ count: Int, to content: UNMutableNotificationContent) {
    content.badge = NSNumber(value: max(count, 0))
  }
}
