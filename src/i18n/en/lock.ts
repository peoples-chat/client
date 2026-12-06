// SPDX-License-Identifier: AGPL-3.0-only
// App lock, screen privacy, QR scanning and opened links. Wording from White Noise: whitenoise-ios/whitenoise-ios/Core/
// AppLock.swift, AppLockOverlay.swift, Settings/PrivacySecuritySettingsView.swift, ShareAndConnectView.swift and
// Profile/QRScannerUnavailableView.swift. The page's title, heading and row names are m-privacy's.
export const lock = {
  // The lock
  locked: "peoples.chat is locked",
  unlock: "Unlock",
  "unlock-reason": "Unlock peoples.chat",

  // Settings
  privacy: "Privacy",
  "app-security": "App security",
  // m-privacy's row names; the lines under "Hide screen in the app switcher" are White Noise's.
  "hide-screen": "Hide screen in the app switcher",
  "hide-ios":
    "Hides content in the app switcher and when iOS detects recording or screen sharing. Screenshots are still possible.",
  "hide-android": "Hides content in the app switcher and blocks screenshots and screen recording.",
  "app-lock": "App lock",
  "ask-face-id": "Ask for Face ID or passcode to open",
  "ask-touch-id": "Ask for Touch ID or passcode to open",
  "ask-optic-id": "Ask for Optic ID or passcode to open",
  "ask-passcode": "Ask for your passcode to open",
  "ask-screen-lock": "Ask for your screen lock to open",
  "no-passcode-ios": "Set an iPhone passcode to lock peoples.chat.",
  "no-passcode-android": "Set a screen lock to lock peoples.chat.",
  // d-settings (2.1.8): App security on a computer.
  "ask-computer-password": "Ask for the computer password to open",
  "no-password-macos": "Set a login password on your Mac to lock peoples.chat.",
  "no-password-windows": "Set up Windows Hello to lock peoples.chat.",
  "hide-message-text": "Hide message text in notifications",
  "auto-lock": "Auto-Lock",
  immediately: "Immediately",
  "after-minutes": { one: "After {count} minute", other: "After {count} minutes" },

  // The scanner
  scan: "Scan a QR code",
  "scan-hint": "Scan a profile QR code",
  "not-a-profile": "That QR code isn't a peoples.chat profile.",
  preparing: "Preparing camera",
  unavailable: "QR scanning unavailable",
  "camera-denied": "Camera access denied. Enable it in Settings to scan QR codes.",
  "camera-restricted": "Camera access is restricted by device controls. It can’t be enabled from this app.",
  "no-camera": "No camera available on this device.",
  "camera-failed": "Couldn't start the camera.",
  "camera-in-use": "Another app is using the camera. Close it, then try again.",
  "camera-interrupted": "Camera use was interrupted. Wait a moment, then try again.",
  "open-settings": "Open settings",
  "settings-failed": "Couldn’t open Settings. Open the Settings app and allow camera access for peoples.chat.",
  "try-again": "Try again",

  // Links
  "chat-link-invalid": "This chat link isn’t valid.",
  "chat-link-not-found": "You’re not in this chat on this device.",
  "link-unsupported": "This link isn’t supported.",
  "choose-profile": "Open chat with",
} as const;
