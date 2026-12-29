// SPDX-License-Identifier: AGPL-3.0-only
//! The Tokio runtime everything asynchronous runs on: the app's commands and tasks, and MDK's.
//!
//! MDK polls futures that need more stack than the 2 MiB Tokio gives a thread, far more in a build without
//! optimization. `RUST_MIN_STACK` would raise that, but it is set by our scripts only: a user's launch does not have it,
//! and Android has no way to set it. So the size is set here. See docs/runtime.md.

use std::io;

use tokio::runtime::{Builder, Runtime};

const MIB: usize = 1024 * 1024;

/// The stack of every thread the app makes. It must be at least twice what the paths in the app's
/// tests/plain_launch.rs need, which that file measures and checks. A thread reserves it as addresses; only what it
/// touches takes memory.
pub const STACK_SIZE: usize = if cfg!(debug_assertions) {
    16 * MIB
} else {
    4 * MIB
};

/// A runtime whose threads, also those for blocking work, have stacks of this size.
pub fn with_stack_size(bytes: usize) -> io::Result<Runtime> {
    Builder::new_multi_thread()
        .thread_stack_size(bytes)
        .enable_all()
        .build()
}
