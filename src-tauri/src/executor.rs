// SPDX-License-Identifier: AGPL-3.0-only
//! The Tokio runtime everything asynchronous runs on: Tauri's commands, the app's tasks and MDK's.
//!
//! MDK polls futures that need more stack than the 2 MiB Tokio gives a thread, far more in a build without
//! optimization. `RUST_MIN_STACK` would raise that, but it is set by our scripts only: a user's launch does not have it,
//! and Android has no way to set it. So the size is set here. See docs/runtime.md.

use std::{
    io,
    sync::OnceLock,
    thread::{self, JoinHandle},
};

use tokio::runtime::{Builder, Runtime};

const MIB: usize = 1024 * 1024;

/// The stack of every thread the app makes. It must be at least twice what the paths in tests/plain_launch.rs need,
/// which that file measures and checks. A thread reserves it as addresses; only what it touches takes memory.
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

/// Gives Tauri the runtime. Call it before anything else of Tauri, which otherwise makes its own.
pub fn install() {
    // Tauri only takes a handle, so the runtime has to live as long as the process.
    static RUNTIME: OnceLock<Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| {
        let runtime = with_stack_size(STACK_SIZE).expect("start the Tokio runtime");
        tauri::async_runtime::set(runtime.handle().clone());
        runtime
    });
}

/// A thread of its own, for what is not asynchronous.
#[cfg_attr(not(desktop), allow(dead_code))]
pub(crate) fn thread(work: impl FnOnce() + Send + 'static) -> io::Result<JoinHandle<()>> {
    thread::Builder::new().stack_size(STACK_SIZE).spawn(work)
}

#[cfg(test)]
mod tests {
    /// tests/plain_launch.rs runs what `install` gives Tauri. This is that the app asks for it before Tauri does anything.
    #[test]
    fn the_app_installs_it_first() {
        let (_, run) = include_str!("lib.rs")
            .split_once("pub fn run() ")
            .expect("the entry point");
        let first = run.lines().nth(1).expect("a statement");
        assert_eq!(first.trim(), "executor::install();");
    }
}
