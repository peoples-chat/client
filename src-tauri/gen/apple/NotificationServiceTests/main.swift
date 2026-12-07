// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/NotificationServiceWakeCoordinatorTests.swift and
// NotificationContentDecoratorTests.swift (one delivery per wake, the prepared content or the fallback on expiration,
// extras quiet and handed over before the primary, wakes one after another).
// The extension's Swift without the Rust library: src/ios-notification-service.test.ts compiles it with
// ../NotificationService/{WakeReport,NotificationContentDecorator,NotificationServiceWakeCoordinator}.swift and runs it.
// Usage: main <path of report.json>. Prints one line per test and exits 1 when one failed.
import Foundation
import UserNotifications

var failures = 0

func check(_ condition: @autoclosure () -> Bool, _ what: String, line: Int = #line) {
  if !condition() {
    failures += 1
    print("  FAILED (line \(line)): \(what)")
  }
}

func test(_ name: String, _ body: () -> Void) {
  let before = failures
  body()
  print(failures == before ? "ok: \(name)" : "FAILED: \(name)")
}

let fixture = try! Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))

/// What the server sends: a visible alert with the generic words and mutable-content.
func serverRequest(title: String = "peoples.chat", body: String = "New encrypted message") -> UNNotificationRequest {
  let content = UNMutableNotificationContent()
  content.title = title
  content.body = body
  return UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
}

/// Records what the extension hands to iOS.
final class Recorder: @unchecked Sendable {
  private let lock = NSLock()
  private var _delivered: [UNNotificationContent] = []
  private var _additional: [(WakeReport.Notification, Int?)] = []
  private var _waited: [UInt32] = []
  private var _finished: [String] = []
  private var _events: [String] = []
  let done = DispatchSemaphore(value: 0)

  var delivered: [UNNotificationContent] { lock.withLock { _delivered } }
  /// "extra" and "delivered", in the order they happened.
  var events: [String] { lock.withLock { _events } }
  var additional: [(WakeReport.Notification, Int?)] { lock.withLock { _additional } }
  var waited: [UInt32] { lock.withLock { _waited } }
  var finished: [String] { lock.withLock { _finished } }

  func handler(_ content: UNNotificationContent) {
    lock.withLock {
      _delivered.append(content)
      _events.append("delivered")
    }
    done.signal()
  }

  func environment(
    collect: @escaping (UInt32) -> WakeReport?,
    now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
    after: @escaping (TimeInterval, @escaping () -> Void) -> Void = { _, _ in }
  ) -> NotificationServiceWakeEnvironment {
    var environment = NotificationServiceWakeEnvironment(
      collect: { [self] waited in
        lock.withLock { _waited.append(waited) }
        return collect(waited)
      },
      submitAdditional: { [self] notification, badge in
        lock.withLock {
          _additional.append((notification, badge))
          _events.append("extra")
        }
      }
    )
    environment.now = now
    environment.after = after
    environment.queue = DispatchQueue(label: "test-\(UUID())")
    environment.finished = { [self] outcome, _, _ in lock.withLock { _finished.append(outcome) } }
    return environment
  }

  func wait(_ count: Int = 1) {
    for _ in 0..<count {
      check(done.wait(timeout: .now() + 10) == .success, "delivered within ten seconds")
    }
  }
}

func report(_ json: String) -> WakeReport {
  WakeReport.decode(Data(json.utf8))!
}

let fallbackJSON = #"{"outcome":"fallback","primary":null,"additional":[],"quiet":false,"applicationBadgeCount":2,"fallbackTitle":"peoples.chat","fallbackBody":"New encrypted message"}"#
let quietJSON = #"{"outcome":"quiet","primary":null,"additional":[],"quiet":true,"applicationBadgeCount":null,"fallbackTitle":"peoples.chat","fallbackBody":"New encrypted message"}"#

test("the collector's report decodes, with its route, category and badge") {
  let decoded = WakeReport.decode(fixture)
  check(decoded != nil, "decodes")
  guard let decoded, let primary = decoded.primary else { return }
  check(decoded.outcome == .decorated, "outcome")
  check(primary.title == "Climbers" && primary.body == "Alice: see you at the wall", "English words")
  check(primary.presentation.route.groupIdHex == "g1" && primary.presentation.route.messageIdHex == "m2", "route")
  check(primary.presentation.category == "message", "category")
  check(decoded.additional.count == 1 && decoded.applicationBadgeCount == 3, "one more, and a badge")
  check(WakeReport.decode(Data(#"{"outcome":"failed"}"#.utf8)) == nil, "the bare failure is no report")
  check(WakeReport.decode(Data("not json".utf8)) == nil, "garbage is no report")
}

test("a decorated wake names the sender and the text, with sound, and adds the rest quietly") {
  let recorder = Recorder()
  let coordinator = NotificationServiceWakeCoordinator(environment: recorder.environment { _ in WakeReport.decode(fixture) })
  coordinator.didReceive(serverRequest(), ownerID: UUID(), withContentHandler: recorder.handler)
  recorder.wait()
  check(recorder.delivered.count == 1, "delivered once")
  guard let content = recorder.delivered.first else { return }
  check(content.title == "Climbers" && content.body == "Alice: see you at the wall", "the words of the report")
  check(content.sound == .default, "with sound")
  check(content.threadIdentifier == "conv-g1" && content.targetContentIdentifier == "key-g1-m2", "its chat's stack")
  check(content.categoryIdentifier == NotificationKeys.messageCategory, "Reply and Mark as read")
  check(content.badge == 3, "the badge")
  let info = content.userInfo
  check(info[NotificationKeys.accountRef] as? String == "me", "account ref")
  check(info[NotificationKeys.groupIdHex] as? String == "g1", "group")
  check(info[NotificationKeys.notificationKey] as? String == "key-g1-m2", "notification key")
  check(info[NotificationKeys.messageIdHex] as? String == "m2", "message")
  check(info[NotificationKeys.isMention] as? String == "0", "mention")
  check(info[NotificationKeys.disposition] == nil, "no fallback disposition")
  check(recorder.additional.count == 1 && recorder.additional.first?.1 == 3, "one extra, with the badge")
  check(recorder.events == ["extra", "delivered"], "the extra is handed over before the primary is delivered")
  check(recorder.finished == ["decorated"], "logged as decorated")
  if let extra = recorder.additional.first {
    let quiet = NotificationContentDecorator.makeContent(for: extra.0, applicationBadgeCount: extra.1, alerting: .quiet)
    check(quiet.sound == nil && quiet.interruptionLevel == .passive, "an extra is quiet")
    check(quiet.threadIdentifier == "conv-g2" && quiet.body == "Alice: see you at the wall", "an extra's own chat and words")
  }
}

test("a wake with nothing to show keeps the generic words, and makes them up when the push had none") {
  let recorder = Recorder()
  let coordinator = NotificationServiceWakeCoordinator(environment: recorder.environment { _ in report(fallbackJSON) })
  coordinator.didReceive(serverRequest(), ownerID: UUID(), withContentHandler: recorder.handler)
  coordinator.didReceive(serverRequest(title: " ", body: ""), ownerID: UUID(), withContentHandler: recorder.handler)
  recorder.wait(2)
  for content in recorder.delivered {
    check(content.title == "peoples.chat" && content.body == "New encrypted message", "the generic words")
    check(content.userInfo[NotificationKeys.disposition] as? String == NotificationKeys.fallback, "marked as a fallback")
    check(content.badge == 2, "the badge")
  }
  check(recorder.additional.isEmpty, "nothing more")
}

test("a wake of a muted chat lands without sound") {
  let recorder = Recorder()
  let coordinator = NotificationServiceWakeCoordinator(environment: recorder.environment { _ in report(quietJSON) })
  coordinator.didReceive(serverRequest(), ownerID: UUID(), withContentHandler: recorder.handler)
  recorder.wait()
  guard let content = recorder.delivered.first else { return }
  check(content.sound == nil && content.interruptionLevel == .passive, "quiet")
  check(content.userInfo[NotificationKeys.disposition] as? String == NotificationKeys.quiet, "marked quiet")
  check(content.title == "peoples.chat", "the generic words")
}

test("no report, as without the App Group or after a failure, shows the generic words") {
  let recorder = Recorder()
  let coordinator = NotificationServiceWakeCoordinator(environment: recorder.environment { _ in nil })
  coordinator.didReceive(serverRequest(title: "", body: ""), ownerID: UUID(), withContentHandler: recorder.handler)
  recorder.wait()
  check(recorder.delivered.first?.title == "peoples.chat", "title")
  check(recorder.delivered.first?.body == "New encrypted message", "body")
  check(recorder.finished == ["failed"], "logged as failed")
}

test("iOS's expiration delivers the fallback at once, and the late report is not delivered again") {
  let recorder = Recorder()
  let release = DispatchSemaphore(value: 0)
  let returned = DispatchSemaphore(value: 0)
  let coordinator = NotificationServiceWakeCoordinator(environment: recorder.environment { _ in
    release.wait()
    defer { returned.signal() }
    return WakeReport.decode(fixture)
  })
  let owner = UUID()
  coordinator.didReceive(serverRequest(), ownerID: owner, withContentHandler: recorder.handler)
  // Another instance's expiration is not this wake's.
  coordinator.serviceExtensionTimeWillExpire(ownerID: UUID())
  check(recorder.delivered.isEmpty, "not delivered by another instance's expiration")
  coordinator.serviceExtensionTimeWillExpire(ownerID: owner)
  check(recorder.delivered.count == 1, "delivered on the expiring thread")
  check(recorder.delivered.first?.userInfo[NotificationKeys.disposition] as? String == NotificationKeys.fallback, "the fallback")
  release.signal()
  _ = returned.wait(timeout: .now() + 10)
  Thread.sleep(forTimeInterval: 0.2)
  check(recorder.delivered.count == 1, "never twice")
  check(recorder.additional.isEmpty, "nothing added after the expiration")
  check(recorder.finished == ["expired"], "logged once, as expired")
}

test("wakes run one after another; one still waiting when its budget is spent delivers the generic words") {
  let recorder = Recorder()
  let release = DispatchSemaphore(value: 0)
  var watchdogs: [() -> Void] = []
  var budgets: [TimeInterval] = []
  let coordinator = NotificationServiceWakeCoordinator(environment: recorder.environment(
    collect: { _ in
      release.wait()
      return WakeReport.decode(fixture)
    },
    after: { delay, work in
      budgets.append(delay)
      watchdogs.append(work)
    }
  ))
  coordinator.didReceive(serverRequest(), ownerID: UUID(), withContentHandler: recorder.handler)
  coordinator.didReceive(serverRequest(), ownerID: UUID(), withContentHandler: recorder.handler)
  check(budgets == [18, 18], "White Noise's 18 seconds")
  Thread.sleep(forTimeInterval: 0.2)
  // The first is collecting: its watchdog leaves it alone. The second waits behind it: its watchdog delivers.
  watchdogs.forEach { $0() }
  check(recorder.delivered.count == 1, "only the waiting wake is delivered")
  check(recorder.delivered.first?.userInfo[NotificationKeys.disposition] as? String == NotificationKeys.fallback, "with the generic words")
  release.signal()
  recorder.wait(2)
  Thread.sleep(forTimeInterval: 0.2)
  check(recorder.waited.count == 1, "the expired wake never opened the store")
  check(recorder.delivered.count == 2 && recorder.delivered.last?.title == "Climbers", "the first is decorated")
  check(recorder.finished == ["expired", "decorated"], "logged in that order")
}

test("the time a wake waited before collecting is passed to the collector") {
  let recorder = Recorder()
  // The push comes at 100 s; every later reading of the clock is 3.25 s after it.
  var readings = 0
  let lock = NSLock()
  let coordinator = NotificationServiceWakeCoordinator(environment: recorder.environment(
    collect: { _ in nil },
    now: {
      lock.withLock {
        readings += 1
        return readings == 1 ? 100 : 103.25
      }
    }
  ))
  coordinator.didReceive(serverRequest(), ownerID: UUID(), withContentHandler: recorder.handler)
  recorder.wait()
  check(recorder.waited == [3250], "3250 ms")
}

print(failures == 0 ? "all passed" : "\(failures) checks failed")
exit(failures == 0 ? 0 : 1)
