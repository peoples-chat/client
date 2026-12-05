// SPDX-License-Identifier: AGPL-3.0-only
// No console window beside the app on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    peoples_chat_lib::run();
}
