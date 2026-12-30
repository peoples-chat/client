// SPDX-License-Identifier: AGPL-3.0-only
//! For a test that needs a real web view, which macOS only makes on the main thread: such a file has no test harness
//! and is one test. This is as much of the harness's command line as `cargo test` and `cargo nextest` use.

use std::{env, process::ExitCode};

/// Lists or runs the file's one test, as the harness would.
pub fn one_test(name: &str, run: impl FnOnce() -> Result<(), String>) -> ExitCode {
    let arguments: Vec<String> = env::args().skip(1).collect();
    let has = |flag: &str| arguments.iter().any(|argument| argument == flag);
    let ignored = has("--ignored");
    if has("--list") {
        if !ignored {
            println!("{name}: test");
        }
        return ExitCode::SUCCESS;
    }
    let exact = has("--exact");
    let mut filters = arguments
        .iter()
        .filter(|argument| !argument.starts_with('-'))
        .peekable();
    let chosen = filters.peek().is_none()
        || filters.any(|filter| {
            if exact {
                filter == name
            } else {
                name.contains(filter.as_str())
            }
        });
    if ignored || !chosen {
        println!("running 0 tests");
        return ExitCode::SUCCESS;
    }
    println!("running 1 test");
    match run() {
        Ok(()) => {
            println!("test {name} ... ok");
            ExitCode::SUCCESS
        }
        Err(failures) => {
            println!("test {name} ... FAILED\n{failures}");
            ExitCode::FAILURE
        }
    }
}
