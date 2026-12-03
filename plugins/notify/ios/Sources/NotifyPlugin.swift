// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (the center's queue, adding and removing
// requests, willPresent, didReceive, the bounded routes that wait, requestAuthorization, authorizationStatus),
// whitenoise-ios/whitenoise-ios/Settings/NotificationSettingsView.swift (Open Settings), whitenoise-ios/Shared/
// NotificationContentDecorator.swift and LocalNotificationProjection.swift (the content and its keys), and for the
// actions Shared/NotificationActionCategory.swift, Core/AppNotifications.swift (messageNotificationCategory, didReceive,
// presentNotificationActionFailure's disposition) and Core/AppState+NotificationActions.swift (the background task, the
// budget's context)

import Tauri
import UIKit
import UserNotifications

struct ListenArgs: Decodable {
  let events: Channel
}

struct RouteArgs: Codable {
  let accountRef: String
  let groupIdHex: String
  let notificationKey: String
  let messageIdHex: String?
}

struct Tapped: Encodable {
  let type = "tapped"
  let route: RouteArgs
}

struct DeliveredItem: Encodable {
  let id: String
  let route: RouteArgs?
  let isMessage: Bool
  let isActionFailure: Bool
}

struct DeliveredList: Encodable {
  let notifications: [DeliveredItem]
}

struct ShowArgs: Decodable {
  let id: String
  let threadId: String
  let title: String
  let body: String
  let delayMs: UInt32
  let route: RouteArgs
  let accountIdHex: String
  let isMention: Bool
  let isMessage: Bool
  let isActionFailure: Bool?
}

struct ActionTitlesArgs: Decodable {
  let reply: String
  let send: String
  let placeholder: String
  let markRead: String
}

struct ActionEvent: Encodable {
  let type = "action"
  let id: String
  let kind: String
  let route: RouteArgs
  let text: String?
  let context: String
  let backgroundTimeRemaining: Double?
}

struct DoneArgs: Decodable {
  let id: String
}

struct IdsArgs: Decodable {
  let ids: [String]
}

struct BadgeArgs: Decodable {
  let count: Int
}

/// White Noise's keys, so what its notification extension shows is read back the same way.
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
  static let actionFailure = "action_failure"
  /// A message's notification, with the actions Reply and Mark as read.
  static let messageCategory = "dm_message_actions"
  static let replyAction = "dm_action_reply"
  static let markReadAction = "dm_action_mark_read"
}

class NotifyPlugin: Plugin, UNUserNotificationCenterDelegate {
  /// Taps that came before the back end listened; the newest 32.
  static let maxPendingTaps = 32

  private var events: Channel?
  private var pendingTaps: [Tapped] = []
  /// Actions that came before the back end listened; the newest 32. On the main thread.
  private var pendingActions: [ActionEvent] = []
  /// Actions the back end works on: the background task that holds the system's time, and the system's completion.
  private var runningActions: [String: (task: UIBackgroundTaskIdentifier, done: () -> Void)] = [:]
  /// Whether the app has been in front since it started: a start for an action alone has a capped budget.
  private var wasActive = false
  /// The center's calls wait for the system, so they run here, in the order they were made: a removal never lands
  /// after a newer request with its id.
  private let queue = DispatchQueue(label: "chat.peoples.notify.center", qos: .userInitiated)

  override init() {
    super.init()
    // Before the launch ends, or the tap that opened the app is lost.
    UNUserNotificationCenter.current().delegate = self
    NotificationCenter.default.addObserver(
      self, selector: #selector(becameActive), name: UIApplication.didBecomeActiveNotification, object: nil)
  }

  @objc private func becameActive() {
    wasActive = true
  }

  @objc func listen(_ invoke: Invoke) throws {
    let events = try invoke.parseArgs(ListenArgs.self).events
    DispatchQueue.main.async {
      self.events = events
      for tap in self.pendingTaps { try? events.send(tap) }
      self.pendingTaps.removeAll()
      for action in self.pendingActions { try? events.send(action) }
      self.pendingActions.removeAll()
      invoke.resolve()
    }
  }

  /// A message's category with Reply (a text field) and Mark as read, both without opening the app. The words are the
  /// back end's; a newer call replaces them.
  @objc func registerActions(_ invoke: Invoke) throws {
    let titles = try invoke.parseArgs(ActionTitlesArgs.self)
    let reply = UNTextInputNotificationAction(
      identifier: NotificationKeys.replyAction,
      title: titles.reply,
      options: [],
      textInputButtonTitle: titles.send,
      textInputPlaceholder: titles.placeholder
    )
    let markRead = UNNotificationAction(
      identifier: NotificationKeys.markReadAction, title: titles.markRead, options: [])
    let category = UNNotificationCategory(
      identifier: NotificationKeys.messageCategory, actions: [reply, markRead], intentIdentifiers: [], options: [])
    queue.async {
      UNUserNotificationCenter.current().setNotificationCategories([category])
      invoke.resolve()
    }
  }

  /// The back end is done with an action: the system gets its time back.
  @objc func actionDone(_ invoke: Invoke) throws {
    let id = try invoke.parseArgs(DoneArgs.self).id
    DispatchQueue.main.async {
      self.finishAction(id)
      invoke.resolve()
    }
  }

  @objc func show(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ShowArgs.self)
    let content = UNMutableNotificationContent()
    content.title = args.title
    content.body = args.body
    content.sound = .default
    content.threadIdentifier = args.threadId
    content.targetContentIdentifier = args.id
    if args.isMessage { content.categoryIdentifier = NotificationKeys.messageCategory }
    var userInfo: [String: String] = [
      NotificationKeys.accountRef: args.route.accountRef,
      NotificationKeys.groupIdHex: args.route.groupIdHex,
      NotificationKeys.notificationKey: args.route.notificationKey,
      NotificationKeys.isMention: args.isMention ? "1" : "0",
      NotificationKeys.accountIdHex: args.accountIdHex,
    ]
    if let message = args.route.messageIdHex { userInfo[NotificationKeys.messageIdHex] = message }
    if args.isActionFailure == true { userInfo[NotificationKeys.disposition] = NotificationKeys.actionFailure }
    content.userInfo = userInfo
    let trigger = args.delayMs > 0
      ? UNTimeIntervalNotificationTrigger(timeInterval: Double(args.delayMs) / 1000, repeats: false)
      : nil
    let request = UNNotificationRequest(identifier: args.id, content: content, trigger: trigger)
    queue.async {
      UNUserNotificationCenter.current().add(request) { error in
        if error != nil {
          invoke.reject("the system did not add it")
        } else {
          invoke.resolve()
        }
      }
    }
  }

  @objc func removePending(_ invoke: Invoke) throws {
    let ids = try invoke.parseArgs(IdsArgs.self).ids
    queue.async {
      UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: ids)
      invoke.resolve()
    }
  }

  @objc func removeDelivered(_ invoke: Invoke) throws {
    let ids = try invoke.parseArgs(IdsArgs.self).ids
    queue.async {
      UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ids)
      invoke.resolve()
    }
  }

  @objc func removeAll(_ invoke: Invoke) {
    queue.async {
      let center = UNUserNotificationCenter.current()
      center.removeAllDeliveredNotifications()
      center.removeAllPendingNotificationRequests()
      invoke.resolve()
    }
  }

  /// The number on the app's icon; 0 takes it away. On the center's queue, which waits here until the system has
  /// taken it: an older write never lands after a newer one and brings an old count back.
  @objc func setBadgeCount(_ invoke: Invoke) throws {
    let count = max(try invoke.parseArgs(BadgeArgs.self).count, 0)
    queue.async {
      let taken = DispatchSemaphore(value: 0)
      if #available(iOS 16.0, *) {
        UNUserNotificationCenter.current().setBadgeCount(count) { _ in taken.signal() }
      } else {
        DispatchQueue.main.async {
          UIApplication.shared.applicationIconBadgeNumber = count
          taken.signal()
        }
      }
      taken.wait()
      // Badges turned off in the system's settings are no error of the app: the next count is written again.
      invoke.resolve()
    }
  }

  @objc func delivered(_ invoke: Invoke) {
    queue.async {
      UNUserNotificationCenter.current().getDeliveredNotifications { notifications in
        let list = notifications.map { notification in
          let content = notification.request.content
          return DeliveredItem(
            id: notification.request.identifier,
            route: Self.route(content.userInfo),
            isMessage: content.categoryIdentifier == NotificationKeys.messageCategory,
            isActionFailure: Self.disposition(content.userInfo) == NotificationKeys.actionFailure
          )
        }
        invoke.resolve(DeliveredList(notifications: list))
      }
    }
  }

  // MARK: Permission

  @objc func permission(_ invoke: Invoke) {
    UNUserNotificationCenter.current().getNotificationSettings { settings in
      invoke.resolve(["permission": Self.permission(settings.authorizationStatus)] as JsonObject)
    }
  }

  /// The system asks once; afterwards it answers what the user chose without asking.
  @objc func requestPermission(_ invoke: Invoke) {
    let center = UNUserNotificationCenter.current()
    center.requestAuthorization(options: [.alert, .badge, .sound]) { _, error in
      if error != nil {
        invoke.reject("the system did not ask")
        return
      }
      center.getNotificationSettings { settings in
        invoke.resolve(["permission": Self.permission(settings.authorizationStatus)] as JsonObject)
      }
    }
  }

  /// The app's notification settings in the Settings app.
  @objc func openSettings(_ invoke: Invoke) {
    DispatchQueue.main.async {
      // The package says iOS 15, where only the app's settings can be opened; the app needs 18.
      let page: String
      if #available(iOS 16.0, *) {
        page = UIApplication.openNotificationSettingsURLString
      } else {
        page = UIApplication.openSettingsURLString
      }
      guard let url = URL(string: page) else {
        invoke.resolve(["opened": false] as JsonObject)
        return
      }
      UIApplication.shared.open(url) { opened in
        invoke.resolve(["opened": opened] as JsonObject)
      }
    }
  }

  private static func permission(_ status: UNAuthorizationStatus) -> String {
    switch status {
    case .authorized, .provisional, .ephemeral: return "granted"
    case .notDetermined: return "notDetermined"
    case .denied: return "denied"
    @unknown default: return "denied"
    }
  }

  // MARK: UNUserNotificationCenterDelegate

  /// The back end decided before it added the notification; a quiet one or a fallback lands in the list only.
  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    let disposition = Self.disposition(notification.request.content.userInfo)
    if disposition == NotificationKeys.quiet || disposition == NotificationKeys.fallback {
      completionHandler([])
    } else {
      completionHandler([.banner, .list, .sound])
    }
  }

  /// A tap opens its chat. Reply and Mark as read go to the back end, which says when it is done; the system's
  /// completion waits for that. A dismissal and other actions carry no work.
  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    guard let route = Self.route(response.notification.request.content.userInfo) else {
      completionHandler()
      return
    }
    switch response.actionIdentifier {
    case NotificationKeys.replyAction, NotificationKeys.markReadAction:
      let kind = response.actionIdentifier == NotificationKeys.replyAction ? "reply" : "markRead"
      let text = (response as? UNTextInputNotificationResponse)?.userText
      DispatchQueue.main.async {
        self.startAction(kind: kind, route: route, text: text, done: completionHandler)
      }
      return
    case UNNotificationDefaultActionIdentifier:
      break
    default:
      completionHandler()
      return
    }
    defer { completionHandler() }
    let tap = Tapped(route: route)
    DispatchQueue.main.async {
      if let events = self.events {
        try? events.send(tap)
      } else {
        self.pendingTaps.append(tap)
        if self.pendingTaps.count > Self.maxPendingTaps {
          self.pendingTaps.removeFirst(self.pendingTaps.count - Self.maxPendingTaps)
        }
      }
    }
  }

  // MARK: Actions

  /// Holds the system's time with a background task until the back end is done, or the system takes it back.
  private func startAction(kind: String, route: RouteArgs, text: String?, done: @escaping () -> Void) {
    let id = UUID().uuidString
    let app = UIApplication.shared
    let active = app.applicationState == .active
    let task = app.beginBackgroundTask(withName: "Notification action") { [weak self] in
      self?.finishAction(id)
    }
    runningActions[id] = (task, done)
    // In the background without a task there is no time: zero says so. An unbounded answer is none.
    let remaining: Double? = active
      ? nil
      : (task == .invalid ? 0 : (app.backgroundTimeRemaining.isFinite ? app.backgroundTimeRemaining : nil))
    let event = ActionEvent(
      id: id,
      kind: kind,
      route: route,
      text: text,
      context: active ? "foreground" : (wasActive ? "background" : "coldBackgroundLaunch"),
      backgroundTimeRemaining: remaining
    )
    if let events {
      try? events.send(event)
      return
    }
    pendingActions.append(event)
    if pendingActions.count > Self.maxPendingTaps {
      let dropped = pendingActions.prefix(pendingActions.count - Self.maxPendingTaps)
      pendingActions.removeFirst(dropped.count)
      for action in dropped { finishAction(action.id) }
    }
  }

  private func finishAction(_ id: String) {
    guard let running = runningActions.removeValue(forKey: id) else { return }
    running.done()
    if running.task != .invalid { UIApplication.shared.endBackgroundTask(running.task) }
  }

  // MARK: Keys

  private static func disposition(_ userInfo: [AnyHashable: Any]) -> String? {
    userInfo[NotificationKeys.disposition] as? String
  }

  /// None unless the account, the chat and the key are there and not empty.
  private static func route(_ userInfo: [AnyHashable: Any]) -> RouteArgs? {
    guard let accountRef = userInfo[NotificationKeys.accountRef] as? String, !accountRef.isEmpty,
          let groupIdHex = userInfo[NotificationKeys.groupIdHex] as? String, !groupIdHex.isEmpty,
          let key = userInfo[NotificationKeys.notificationKey] as? String, !key.isEmpty
    else { return nil }
    return RouteArgs(
      accountRef: accountRef,
      groupIdHex: groupIdHex,
      notificationKey: key,
      messageIdHex: userInfo[NotificationKeys.messageIdHex] as? String
    )
  }
}

@_cdecl("init_plugin_notify")
func initPlugin() -> Plugin {
  return NotifyPlugin()
}
