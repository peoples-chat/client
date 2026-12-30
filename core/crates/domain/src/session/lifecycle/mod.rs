// SPDX-License-Identifier: AGPL-3.0-only
//! The app's life on iOS: the runtime is closed when the app goes to the background, unless a call rings in CallKit or
//! goes on (then until it ends) or a radio carries the messages (then for as long as iOS gives time), and opened again
//! when it is active (`scene`); the time iOS gives to finish is a background task that is ended exactly once
//! (`background_task`); and the files live in the App Group container (`app_group`). UIKit is the app's
//! (`plugins/lifecycle/ios.rs`), behind `background_task::BackgroundTasks`. See docs/runtime.md.

pub mod app_group;
pub mod background_task;
pub mod scene;

#[cfg(test)]
mod tests;
