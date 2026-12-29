// SPDX-License-Identifier: AGPL-3.0-only
//! SQLite as the dev host wants it: it does not count its memory.
//!
//! SQLite counts the memory it holds, and for that every allocation of every connection in the process takes one lock.
//! The app has one core, which does not notice. The dev host has a core for each person of each world: worlds that
//! start at the same time waited for each other there, four of them 657 ms each against 179 ms alone (spike S2,
//! docs/core-split/README.md, section 10).

use std::{ffi::c_int, io};

// SQLite's own, which MDK links (SQLCipher through libsqlite3-sys): no crate of ours names it.
unsafe extern "C" {
    fn sqlite3_config(option: c_int, ...) -> c_int;
}

/// `SQLITE_CONFIG_MEMSTATUS`.
const MEMORY_STATISTICS: c_int = 9;

/// Turns the count off for the process. SQLite takes it only before it is first used, so the program asks before
/// anything else, and it is refused afterwards (tests/sqlite.rs).
pub fn does_not_count_its_memory() -> io::Result<()> {
    // SAFETY: the option takes one int, and SQLite itself refuses the call when it is already in use.
    let answer = unsafe { sqlite3_config(MEMORY_STATISTICS, 0) };
    if answer == 0 {
        Ok(())
    } else {
        Err(io::Error::other(format!(
            "SQLite keeps counting its memory ({answer})"
        )))
    }
}
