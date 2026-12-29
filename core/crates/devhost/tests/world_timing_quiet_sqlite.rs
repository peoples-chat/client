// SPDX-License-Identifier: AGPL-3.0-only
//! Spike S2 on a CI runner, with SQLite's count of its memory off: see world_timing.rs.

#[allow(dead_code)] // its `main` is the example's
#[path = "../examples/world_timing.rs"]
mod program;

#[test]
fn a_world_in_time_on_a_runner_without_sqlite_s_memory_count() {
    if std::env::var_os("CI").is_some() {
        program::run(20, 200, 2, false);
    }
}
