// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/NotificationServiceWakeCoordinator.swift (what one wake's session
// hands the extension: BackgroundNotificationCollectionFfi after NotificationServiceProjection's decision). Here the Rust
// wake collector decides, and answers this as JSON: `WakeReport` in src-tauri/src/wake/mod.rs.
import Foundation

struct WakeReport: Decodable {
  /// How the wake ended. Safe to log: it says nothing of a message.
  enum Outcome: String, Decodable {
    case decorated, quiet, fallback, failed, runtimeOwnershipContention, expired
  }

  /// Where a tap goes: `NotificationRoute`.
  struct Route: Decodable {
    let accountRef: String
    let groupIdHex: String
    let notificationKey: String
    let messageIdHex: String?
  }

  /// What the notification is besides its words: `NotificationPresentation`.
  struct Presentation: Decodable {
    let identifier: String
    let threadIdentifier: String
    let route: Route
    let isMention: Bool
    let accountIdHex: String
    /// "message" for one with Reply and Mark as read.
    let category: String?
  }

  /// One notification with its English words: `WakeNotification`.
  struct Notification: Decodable {
    let presentation: Presentation
    let title: String
    let body: String
  }

  let outcome: Outcome
  /// The alert that woke the extension becomes this.
  let primary: Notification?
  /// Added to Notification Center without sound.
  let additional: [Notification]
  /// Everything was held back: the generic words, without sound.
  let quiet: Bool
  let applicationBadgeCount: Int?
  let fallbackTitle: String
  let fallbackBody: String

  /// The report in `json`, or nil when it is not one: the extension then shows the generic words.
  static func decode(_ json: Data) -> WakeReport? {
    try? JSONDecoder().decode(WakeReport.self, from: json)
  }
}
