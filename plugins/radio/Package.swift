// swift-tools-version:5.9
// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1045). The radio plugin on a Mac: the iOS sources (ios/Sources) built unchanged, with macos/Tauri in
// place of Tauri's iOS API and macos/Bridge as the way in for Rust. build.rs builds and links it for macOS only; iOS builds
// ios/Package.swift, as Tauri does for every plugin.

import PackageDescription

let package = Package(
  name: "tauri-plugin-radio-macos",
  // As build.rs asks swift-rs for: CBManager.authorization is macOS 10.15's.
  platforms: [.macOS(.v10_15)],
  products: [
    .library(name: "tauri-plugin-radio-macos", type: .static, targets: ["tauri-plugin-radio-macos"])
  ],
  targets: [
    .target(name: "Tauri", path: "macos/Tauri"),
    .target(
      name: "tauri-plugin-radio-macos",
      dependencies: ["Tauri"],
      path: ".",
      sources: ["ios/Sources", "macos/Bridge"],
      linkerSettings: [.linkedFramework("CoreBluetooth")]
    ),
  ]
)
