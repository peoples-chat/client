// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/NotificationServiceWakeCoordinator.swift (the delivery gate, the
// coordinator, and a session's publishing). White Noise's session opens MarmotKit, collects and decides in Swift; here
// one call of the Rust wake collector does all of that (`pc_wake_collect`, src-tauri/src/wake/), so what remains is
// to run wakes one after another, deliver exactly once, and apply the report.
import Foundation
import UserNotifications

/// What a wake needs from the world: the collector, Notification Center, a clock and a timer. `live` is in
/// NotificationService.swift; tests give their own.
struct NotificationServiceWakeEnvironment {
  /// Runs the wake collector, given how long ago the push came. Blocks for up to the proactive budget.
  var collect: (_ waitedMs: UInt32) -> WakeReport?
  /// Hands an additional, quiet notification to Notification Center.
  var submitAdditional: (WakeReport.Notification, _ applicationBadgeCount: Int?) -> Void
  /// After this long a wake that has not started collecting delivers what it has (White Noise's 18 s).
  var proactiveBudget: TimeInterval = 18
  /// Seconds on a clock that only goes forward.
  var now: () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }
  /// Runs `work` after `delay` seconds, on any thread.
  var after: (_ delay: TimeInterval, _ work: @escaping () -> Void) -> Void = { delay, work in
    DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + delay, execute: work)
  }
  /// Where wakes run, one after another: two runtimes on one folder would refuse each other.
  var queue = DispatchQueue(label: "dk.alexandra.peoples.chat.notification-service", qos: .userInitiated)
  /// What a wake ended with, for the log: never any text of a message.
  var finished: (_ outcome: String, _ durationMs: Int, _ notificationCount: Int) -> Void = { _, _, _ in }
}

/// The one-shot delivery of one wake, safe from any thread: `didReceive`, `serviceExtensionTimeWillExpire`, the
/// watchdog and the work queue all reach it. The handler is never called under the lock.
final class NotificationWakeDelivery: @unchecked Sendable {
  let ownerID: UUID
  let receivedAt: TimeInterval
  private let lock = NSLock()
  private var handler: ((UNNotificationContent) -> Void)?
  private let fallbackContent: UNNotificationContent
  private var preparedContent: UNNotificationContent?
  private var collecting = false

  init(
    ownerID: UUID,
    receivedAt: TimeInterval,
    initialContent: UNNotificationContent,
    handler: @escaping (UNNotificationContent) -> Void
  ) {
    self.ownerID = ownerID
    self.receivedAt = receivedAt
    // An immutable fallback up front, so an expiration on any thread delivers at once.
    let mutable = (initialContent.mutableCopy() as? UNMutableNotificationContent) ?? UNMutableNotificationContent()
    NotificationContentDecorator.applyFallback(to: mutable)
    fallbackContent = (mutable.copy() as? UNNotificationContent) ?? mutable
    self.handler = handler
  }

  var isPending: Bool {
    lock.withLock { handler != nil }
  }

  /// Whether the collector was called for it: after that the collector's own budget ends it.
  var isCollecting: Bool {
    lock.withLock { collecting }
  }

  /// Marks the start of collecting. False when it was delivered already.
  func beginCollecting() -> Bool {
    lock.withLock {
      guard handler != nil else { return false }
      collecting = true
      return true
    }
  }

  func setPreparedContent(_ content: UNNotificationContent) {
    let snapshot = (content.copy() as? UNNotificationContent) ?? content
    lock.withLock {
      guard handler != nil else { return }
      preparedContent = snapshot
    }
  }

  /// Claims the handler and calls it with the prepared content, or the fallback when nothing was prepared yet.
  @discardableResult
  func deliver() -> Bool {
    let claimed: (((UNNotificationContent) -> Void), UNNotificationContent)? = lock.withLock {
      guard let handler else { return nil }
      self.handler = nil
      let deliverable = preparedContent ?? fallbackContent
      preparedContent = nil
      return (handler, deliverable)
    }
    guard let (handler, deliverable) = claimed else { return false }
    handler(deliverable)
    return true
  }
}

/// Coordinates the wakes of the extension's process. `didReceive` and `serviceExtensionTimeWillExpire` may be called on
/// any thread, as Apple's contract allows.
final class NotificationServiceWakeCoordinator: @unchecked Sendable {
  private let environment: NotificationServiceWakeEnvironment
  private let lock = NSLock()
  private var pending: [NotificationWakeDelivery] = []

  init(environment: NotificationServiceWakeEnvironment) {
    self.environment = environment
  }

  func didReceive(
    _ request: UNNotificationRequest,
    ownerID: UUID,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    let delivery = NotificationWakeDelivery(
      ownerID: ownerID,
      receivedAt: environment.now(),
      initialContent: request.content,
      handler: contentHandler
    )
    let content = (request.content.mutableCopy() as? UNMutableNotificationContent) ?? UNMutableNotificationContent()
    lock.withLock {
      pending.removeAll { !$0.isPending }
      pending.append(delivery)
    }
    // White Noise's proactive watchdog: a wake still waiting behind another when its budget is spent delivers the
    // generic words. One that is collecting is left to finish, as White Noise leaves a collection in flight.
    environment.after(environment.proactiveBudget) { [weak self, weak delivery] in
      guard let self, let delivery, !delivery.isCollecting, delivery.deliver() else { return }
      self.finished(delivery, outcome: "expired", notificationCount: 0)
    }
    environment.queue.async { [self] in
      run(delivery, content: content)
    }
  }

  func serviceExtensionTimeWillExpire(ownerID: UUID) {
    // Deliver at once on the calling thread, the best prepared content or the fallback.
    let matching = lock.withLock {
      let claimed = pending.filter { $0.ownerID == ownerID && $0.isPending }
      pending.removeAll { $0.ownerID == ownerID || !$0.isPending }
      return claimed
    }
    for delivery in matching where delivery.deliver() {
      finished(delivery, outcome: "expired", notificationCount: 0)
    }
  }

  private func run(_ delivery: NotificationWakeDelivery, content: UNMutableNotificationContent) {
    // Hard expiration or the watchdog may have delivered it while it waited.
    guard delivery.beginCollecting() else { return }
    let waited = max(0, environment.now() - delivery.receivedAt)
    let report = environment.collect(UInt32(min(waited * 1000, Double(UInt32.max))))
    // Expired while collecting: the generic words went out, and nothing more is added (White Noise's
    // `continueCollection`).
    if delivery.isPending {
      publish(report, in: content, to: delivery)
    }
    if delivery.deliver() {
      finished(delivery, outcome: report?.outcome.rawValue ?? "failed", notificationCount: 1 + (report?.additional.count ?? 0))
    }
    lock.withLock { pending.removeAll { $0 === delivery || !$0.isPending } }
  }

  /// White Noise's `publishPreparedPresentations`: the primary is frozen into the delivery before the extras are handed
  /// to Notification Center, so an expiration in between still delivers it.
  private func publish(
    _ report: WakeReport?,
    in content: UNMutableNotificationContent,
    to delivery: NotificationWakeDelivery
  ) {
    guard let report else {
      NotificationContentDecorator.applyFallback(to: content)
      delivery.setPreparedContent(content)
      return
    }
    if let count = report.applicationBadgeCount {
      NotificationContentDecorator.applyApplicationBadgeCount(count, to: content)
    }
    if let primary = report.primary {
      NotificationContentDecorator.apply(primary, to: content)
      delivery.setPreparedContent(content)
      for extra in report.additional {
        environment.submitAdditional(extra, report.applicationBadgeCount)
      }
    } else if report.quiet {
      NotificationContentDecorator.applyQuietDelivery(to: content, title: report.fallbackTitle, body: report.fallbackBody)
      delivery.setPreparedContent(content)
    } else {
      NotificationContentDecorator.applyFallback(to: content, title: report.fallbackTitle, body: report.fallbackBody)
      delivery.setPreparedContent(content)
    }
  }

  private func finished(_ delivery: NotificationWakeDelivery, outcome: String, notificationCount: Int) {
    let duration = max(0, environment.now() - delivery.receivedAt)
    environment.finished(outcome, Int((duration * 1000).rounded()), outcome == "decorated" ? notificationCount : 0)
  }
}
