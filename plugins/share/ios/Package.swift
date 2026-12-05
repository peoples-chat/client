// swift-tools-version:5.9
// SPDX-License-Identifier: AGPL-3.0-only

import PackageDescription

let package = Package(
  name: "tauri-plugin-share",
  // What Tauri's own package has. The app's minimum system is in tauri.conf.json.
  platforms: [.iOS(.v15)],
  products: [
    .library(name: "tauri-plugin-share", type: .static, targets: ["tauri-plugin-share"])
  ],
  dependencies: [
    // Put there by the build of the plugin's crate.
    .package(name: "Tauri", path: "../.tauri/tauri-api")
  ],
  targets: [
    .target(
      name: "tauri-plugin-share",
      dependencies: [.byName(name: "Tauri")],
      path: "Sources"
    )
  ]
)
