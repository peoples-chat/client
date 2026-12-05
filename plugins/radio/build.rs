// SPDX-License-Identifier: AGPL-3.0-only

/// None: the page never talks to this plugin. The back end does, in Rust.
const COMMANDS: &[&str] = &[];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .ios_path("ios")
        .build();
}
