// SPDX-License-Identifier: AGPL-3.0-only
// White Noise's apps ask the system for the network themselves. See docs/network.md.
//! Where the app learns of the network. The page tells the core what its web view knows (`connectivity_restored`,
//! `set_media_connectivity`); a system that tells of its networks itself is believed instead, and what it tells goes to
//! the core where it is told (src-tauri/src/plugins/background). Whether the page's word counts is decided in
//! `api::network` and `api::media_read`.

pub trait Network: Send + Sync {
    /// Whether the system tells of its networks by itself, now: Android once its callbacks run. Where it does not,
    /// the page's online flag is all the app knows.
    fn told_by_system(&self) -> bool;
}

/// A system that tells nothing of its networks: a test's, and every system but Android.
pub struct PageTells;

impl Network for PageTells {
    fn told_by_system(&self) -> bool {
        false
    }
}
