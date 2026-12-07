// swift-tools-version:5.9
// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1078). The share plugin on a Mac: the Photos picker (macos/Picker), with a C function as the way in for
// Rust. build.rs builds and links it for macOS only; iOS builds ios/Package.swift, as Tauri does for every plugin.

import PackageDescription

let package = Package(
  name: "tauri-plugin-share-macos",
  // As build.rs asks swift-rs for, and as the radio plugin's package; the picker itself checks for macOS 13.
  platforms: [.macOS(.v10_15)],
  products: [
    .library(name: "tauri-plugin-share-macos", type: .static, targets: ["tauri-plugin-share-macos"])
  ],
  targets: [
    .target(
      name: "tauri-plugin-share-macos",
      path: "macos/Picker",
      linkerSettings: [.linkedFramework("PhotosUI"), .linkedFramework("UniformTypeIdentifiers")]
    )
  ]
)
