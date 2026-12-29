// SPDX-License-Identifier: AGPL-3.0-only
//! Spike S2 on a CI runner: its pass mark is about one (docs/core-split/README.md, section 10). The numbers are
//! printed past the test harness, so that the log of a run that passes has them. Elsewhere this does nothing: run the
//! example. One test in this file and one in world_timing_quiet_sqlite.rs: each is a program of its own, and SQLite
//! takes its option only before its first use in a process.

#[allow(dead_code)] // its `main` is the example's
#[path = "../examples/world_timing.rs"]
mod program;

#[test]
fn a_world_in_time_on_a_runner_with_sqlite_as_it_is() {
    if std::env::var_os("CI").is_some() {
        // A runner has four processors and runs two browser workers.
        program::run(20, 200, 2, true);
    }
}
