// SPDX-License-Identifier: AGPL-3.0-only
//! The Tokio runtime everything asynchronous runs on: the app's commands and tasks, and MDK's.
//!
//! MDK polls futures that need more stack than the 2 MiB Tokio gives a thread, far more in a build without
//! optimization. `RUST_MIN_STACK` would raise that, but it is set by our scripts only: a user's launch does not have it,
//! and Android has no way to set it. So the size is set here. See docs/runtime.md.

use std::{future::Future, io, sync::OnceLock};

use tokio::{
    runtime::{Builder, Handle, Runtime},
    task::JoinHandle,
};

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

/// The runtime tasks are started on. Every core in a process shares it.
static HANDLE: OnceLock<Handle> = OnceLock::new();

/// Names the runtime that `spawn` and `spawn_blocking` use: the one the app made and gave to Tauri, so that a task
/// runs where it ran when Tauri started it. The first call decides; a later one does nothing.
pub fn set(handle: Handle) {
    let _ = HANDLE.set(handle);
}

fn handle() -> &'static Handle {
    HANDLE.get_or_init(|| {
        // No app named one: a test. It gets a runtime of its own, as Tauri gives a test that starts a task.
        static OWN: OnceLock<Runtime> = OnceLock::new();
        OWN.get_or_init(|| with_stack_size(STACK_SIZE).expect("start a Tokio runtime"))
            .handle()
            .clone()
    })
}

/// Starts a task on the runtime. Unlike `tokio::spawn` it can be called from any thread.
pub fn spawn<F>(task: F) -> JoinHandle<F::Output>
where
    F: Future + Send + 'static,
    F::Output: Send + 'static,
{
    handle().spawn(task)
}

/// Runs work that blocks on one of the runtime's threads for such work.
pub fn spawn_blocking<F, R>(work: F) -> JoinHandle<R>
where
    F: FnOnce() -> R + Send + 'static,
    R: Send + 'static,
{
    handle().spawn_blocking(work)
}

#[cfg(test)]
mod tests {
    use std::{sync::mpsc, time::Duration};

    use super::*;

    const SOON: Duration = Duration::from_secs(10);

    /// `tokio::spawn` panics outside a runtime. The areas start tasks from threads of the system's, as Tauri let them.
    #[test]
    fn a_task_starts_from_a_thread_without_a_runtime() {
        let (done, wait) = mpsc::channel();
        spawn(async move { done.send(1).expect("the test waits") });
        assert_eq!(wait.recv_timeout(SOON), Ok(1));

        let (done, wait) = mpsc::channel();
        spawn_blocking(move || done.send(2).expect("the test waits"));
        assert_eq!(wait.recv_timeout(SOON), Ok(2));
    }

    /// The app names its runtime before anything starts. A second naming must not move tasks to another runtime, nor
    /// panic as Tauri's does (#1040).
    #[test]
    fn the_first_runtime_named_stays() {
        // It lives as long as the process, as the app's does: `cargo test` runs the other tests in this process too.
        let first = Box::leak(Box::new(with_stack_size(STACK_SIZE).expect("a runtime")));
        let second = with_stack_size(STACK_SIZE).expect("a runtime");
        set(first.handle().clone());
        set(second.handle().clone());
        // A task on a runtime that is gone never runs.
        drop(second);
        let (done, wait) = mpsc::channel();
        spawn(async move { done.send(()).expect("the test waits") });
        assert_eq!(wait.recv_timeout(SOON), Ok(()));
    }
}
