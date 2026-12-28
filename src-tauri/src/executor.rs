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
    /// The call engine's threads are started in the crate pc-calls, which cannot see this number and keeps its own.
    #[test]
    fn the_call_engines_threads_have_the_apps_stack() {
        assert_eq!(pc_calls::STACK_SIZE, super::STACK_SIZE);
    }

    /// tests/plain_launch.rs runs what `install` gives Tauri. This is that the app asks for it before Tauri does anything.
    #[test]
    fn the_app_installs_it_first() {
        let (_, run) = include_str!("lib.rs")
            .split_once("pub fn run() ")
            .expect("the entry point");
        let first = run.lines().nth(1).expect("a statement");
        assert_eq!(first.trim(), "executor::install();");
    }

    /// `cargo test` runs the crate's tests in one process, as GitHub's Verify does. The first of them to use Tauri's
    /// runtime makes Tauri start one, and setting one after that panics (#1040). So only the app sets it, never a test of
    /// the crate; nextest, with a process per test, would not show it.
    #[test]
    fn no_test_of_the_crate_sets_tauris_runtime() {
        fn sources(folder: &std::path::Path, found: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(folder).expect("read a folder") {
                let path = entry.expect("an entry").path();
                if path.is_dir() {
                    sources(&path, found);
                } else if path.extension().is_some_and(|extension| extension == "rs") {
                    found.push(path);
                }
            }
        }
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut found = Vec::new();
        sources(&root, &mut found);
        // The app's entry points (the notification extension's is wake/ffi.rs), and this file.
        let allowed = [
            "lib.rs",
            "executor.rs",
            "plugins/background/android.rs",
            "wake/ffi.rs",
        ]
        .map(|path| root.join(path));
        let setters: Vec<_> = found
            .into_iter()
            .filter(|path| !allowed.contains(path))
            .filter(|path| {
                let source = std::fs::read_to_string(path).expect("a source");
                source.contains("executor::install()") || source.contains("async_runtime::set(")
            })
            .collect();
        assert!(setters.is_empty(), "these set Tauri's runtime: {setters:?}");
    }
}
