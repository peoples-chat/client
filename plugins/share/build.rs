// SPDX-License-Identifier: AGPL-3.0-only

/// None: the page never talks to this plugin. The back end does, in Rust.
const COMMANDS: &[&str] = &[];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .ios_path("ios")
        .build();
    // A Mac (#1078) builds the Photos picker as its own Swift package (Package.swift): Tauri links Swift on iOS only.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        for watched in ["Package.swift", "macos", "ios/Sources/Shrink"] {
            println!("cargo:rerun-if-changed={watched}");
        }
        link_swift();
    }
}

/// swift-rs is a build dependency on a Mac only (Cargo.toml): a macOS target is always built on one.
#[cfg(target_os = "macos")]
fn link_swift() {
    swift_rs::SwiftLinker::new(MACOS_MINIMUM)
        .with_package("tauri-plugin-share-macos", ".")
        .link();
}

#[cfg(not(target_os = "macos"))]
fn link_swift() {
    panic!("a macOS target is built on a Mac");
}

/// The oldest macOS the Swift package builds for, as the radio plugin's; the picker checks for macOS 13 when it runs.
const MACOS_MINIMUM: &str = "10.15";
