// SPDX-License-Identifier: AGPL-3.0-only
//! The dev host's SQLite does not count its memory (src/host/sqlite.rs). A file of its own: the option is the
//! process's, and SQLite takes it only before its first use.

use std::ffi::{c_int, c_void};

use pc_devhost::host::sqlite::does_not_count_its_memory;

// SQLite's own, which MDK links.
unsafe extern "C" {
    fn sqlite3_malloc(bytes: c_int) -> *mut c_void;
    fn sqlite3_free(memory: *mut c_void);
    fn sqlite3_memory_used() -> i64;
}

#[test]
fn sqlite_does_not_count_its_memory_when_asked_before_its_first_use() {
    does_not_count_its_memory().expect("SQLite was not used yet");
    // SAFETY: SQLite's allocator, which starts SQLite; what it gives is given back to it once.
    let memory = unsafe { sqlite3_malloc(4096) };
    assert!(!memory.is_null());
    // SAFETY: takes nothing.
    let counted = unsafe { sqlite3_memory_used() };
    // SAFETY: from `sqlite3_malloc` above, and not used after.
    unsafe { sqlite3_free(memory) };
    assert_eq!(counted, 0, "SQLite holds 4096 bytes and counts none");
    // Now it is in use: the program therefore asks first, and stops if it is refused.
    let late = does_not_count_its_memory().expect_err("SQLite is in use");
    assert!(late.to_string().contains("keeps counting"), "{late}");
}
