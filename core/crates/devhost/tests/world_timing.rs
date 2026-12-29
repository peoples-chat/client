// SPDX-License-Identifier: AGPL-3.0-only
//! Spike S2 on a CI runner: its pass mark is about one (docs/core-split/README.md, section 10). The numbers are
//! printed; src-tauri/.config/nextest.toml has these tests' output shown though they pass, and run one at a time.
//! Elsewhere they do nothing: run the example. Each needs a process of its own, which nextest gives it: SQLite takes
//! its option only before its first use.

#[allow(dead_code)] // its `main` is the example's
#[path = "../examples/world_timing.rs"]
mod program;

/// A runner has four processors and runs two browser workers.
const WORLDS: usize = 20;
const MESSAGES: usize = 200;
const SIDE_BY_SIDE: usize = 2;

fn on_a_runner() -> bool {
    std::env::var_os("CI").is_some()
}

#[test]
fn a_world_in_time_on_a_runner_with_sqlite_as_it_is() {
    if on_a_runner() {
        program::run(WORLDS, MESSAGES, SIDE_BY_SIDE, true);
    }
}

#[test]
fn a_world_in_time_on_a_runner_without_sqlite_s_memory_count() {
    if on_a_runner() {
        program::run(WORLDS, MESSAGES, SIDE_BY_SIDE, false);
    }
}
