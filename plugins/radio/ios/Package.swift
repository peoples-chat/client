// swift-tools-version:5.9
// SPDX-License-Identifier: AGPL-3.0-only

import PackageDescription

let package = Package(
  name: "tauri-plugin-radio",
  // What Tauri's own package has. The app's minimum system is in tauri.conf.json.
  platforms: [.iOS(.v15)],
  products: [
    .library(name: "tauri-plugin-radio", type: .static, targets: ["tauri-plugin-radio"])
  ],
  dependencies: [
    // Put there by the build of the plugin's crate.
    .package(name: "Tauri", path: "../.tauri/tauri-api")
  ],
  targets: [
    .target(
      name: "tauri-plugin-radio",
      dependencies: [.byName(name: "Tauri")],
      path: "Sources",
      linkerSettings: [.linkedFramework("CoreBluetooth")]
    )
  ]
)
