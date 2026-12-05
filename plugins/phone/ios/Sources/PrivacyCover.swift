// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/WindowCaptureProtection.swift and Core/AppLockOverlay.swift

import UIKit
import WebKit

/// Covers the app in a window of its own, above sheets and alerts: the page cannot draw in time for the app switcher's
/// picture. The lock itself is the page's.
@MainActor
final class PrivacyCover: NSObject {
  var onChange: ((_ phase: String, _ cover: Int) -> Void)?

  private weak var webview: WKWebView?
  private var window: UIWindow?
  private var hideContent = false
  private var lock = false
  private var active = true
  /// The lock is on and the page has not yet said that it shows what it may show.
  private var held = false
  /// Counts the times the app stopped being in use.
  private var number = 0

  func observe(_ webview: WKWebView) {
    self.webview = webview
    let center = NotificationCenter.default
    center.addObserver(
      self, selector: #selector(willDeactivate), name: UIScene.willDeactivateNotification, object: nil)
    center.addObserver(
      self, selector: #selector(didEnterBackground), name: UIScene.didEnterBackgroundNotification, object: nil)
    center.addObserver(
      self, selector: #selector(didActivate), name: UIScene.didActivateNotification, object: nil)
    if #available(iOS 17.0, *) {
      _ = webview.registerForTraitChanges([UITraitSceneCaptureState.self]) {
        [weak self] (_: WKWebView, _: UITraitCollection) in
        self?.refresh()
      }
    }
  }

  func set(hideContent: Bool, lock: Bool) {
    self.hideContent = hideContent
    self.lock = lock
    // The page that says this is the page that shows; one that was reloaded has nothing to release.
    if active || !lock { held = false }
    refresh()
  }

  func release(_ number: Int) {
    guard number == self.number, active else { return }
    held = false
    refresh()
  }

  private var captured: Bool {
    guard #available(iOS 17.0, *) else { return false }
    return webview?.traitCollection.sceneCaptureState == .active
  }

  private func refresh() {
    let covers = (hideContent && (!active || captured)) || (lock && (!active || held))
    guard covers else {
      window?.isHidden = true
      window = nil
      return
    }
    guard window == nil, let content = webview?.window, let scene = content.windowScene else { return }
    let cover = UIWindow(windowScene: scene)
    cover.windowLevel = .alert + 2
    cover.overrideUserInterfaceStyle = content.traitCollection.userInterfaceStyle
    // The launch screen, as White Noise's cover is.
    let controller =
      UIStoryboard(name: "LaunchScreen", bundle: nil).instantiateInitialViewController() ?? UIViewController()
    controller.view.backgroundColor = .systemBackground
    controller.view.accessibilityViewIsModal = true
    cover.rootViewController = controller
    // Shown without becoming key: the page keeps its focus.
    cover.isHidden = false
    window = cover
  }

  private func isOurs(_ notification: Notification) -> Bool {
    guard let scene = webview?.window?.windowScene else { return false }
    return notification.object as? UIWindowScene === scene
  }

  @objc private func willDeactivate(_ notification: Notification) {
    guard isOurs(notification) else { return }
    leave()
    onChange?("inactive", number)
  }

  @objc private func didEnterBackground(_ notification: Notification) {
    guard isOurs(notification) else { return }
    leave()
    onChange?("background", number)
  }

  /// At once, before UIKit takes the app switcher's picture.
  private func leave() {
    if active { number += 1 }
    active = false
    held = lock
    refresh()
  }

  @objc private func didActivate(_ notification: Notification) {
    guard isOurs(notification) else { return }
    active = true
    refresh()
    onChange?("active", number)
  }
}
