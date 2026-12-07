// swift-tools-version:5.9
// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1078). The share plugin on a Mac: the Photos picker (macos/Picker), with a C function as the way in for
// Rust. build.rs builds and links it for macOS only; iOS builds ios/Package.swift, as Tauri does for every plugin. The
// video shrinking (#1084) is the iOS plugin's own file (ios/Sources/Shrink), built here as a target of its own.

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
      name: "tauri-plugin-share-shrink",
      path: "ios/Sources/Shrink",
      linkerSettings: [.linkedFramework("AVFoundation"), .linkedFramework("CoreMedia")]
    ),
    .target(
      name: "tauri-plugin-share-macos",
      dependencies: ["tauri-plugin-share-shrink"],
      path: "macos/Picker",
      linkerSettings: [
        .linkedFramework("PhotosUI"), .linkedFramework("UniformTypeIdentifiers"), .linkedFramework("AVFoundation"),
        .linkedFramework("CoreMedia"), .linkedFramework("CoreVideo"),
      ]
    ),
  ]
)
