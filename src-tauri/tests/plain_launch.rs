// SPDX-License-Identifier: AGPL-3.0-only
//! The app must not need `RUST_MIN_STACK`, which only our scripts set: see `peoples_chat_lib::executor`.
//!
//! A stack overflow ends the process, so each test runs this binary again, without the variable, and looks how it ended.

mod support;

use std::{
    env,
    hint::black_box,
    process::{Command, Output},
};

use peoples_chat_lib::executor::{self, STACK_SIZE};
use support::{Client, TestRelay, group_of_two, scenario};

/// For the child: the stack size to use instead of the app's.
const STACK: &str = "PC_TEST_STACK";
const KIB: usize = 1024;
const MIB: usize = 1024 * KIB;

/// What a launch does with MDK: open, start, create an account, start again with it, make a group and talk in it.
async fn launch_and_use() {
    scenario(async {
        let relay = TestRelay::start().await;
        let mut alice = Client::with_account(&relay).await;
        alice.close_and_reopen().await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        alice.send(&group, "Hello").await;
        bob.receive(&alice, &group, "Hello").await;
        alice.close_and_reopen().await;
        bob.send(&group, "Again").await;
        alice.receive(&bob, &group, "Again").await;
    })
    .await;
}

/// Uses `bytes` of stack below `top` and a little more, however large the build makes a frame.
#[inline(never)]
fn use_stack(top: usize, bytes: usize) -> u8 {
    let frame = [1_u8; 4 * KIB];
    let here = black_box(&frame).as_ptr() as usize;
    if top.saturating_sub(here) < bytes {
        black_box(use_stack(top, bytes));
    }
    black_box(&frame)[0]
}

/// The same from here.
fn use_stack_from_here(bytes: usize) -> u8 {
    let top = 0_u8;
    use_stack(black_box(&top) as *const u8 as usize, bytes)
}

#[test]
#[ignore = "run by the tests below, in a process of its own"]
fn child_launches_and_uses_the_app() {
    // Made on a worker, as the app's futures are: the test's own thread is as small as a plain launch makes it.
    let path = async { Box::pin(launch_and_use()).await };
    match env::var(STACK) {
        Ok(bytes) => {
            let runtime =
                executor::with_stack_size(bytes.parse().expect("bytes")).expect("a runtime");
            runtime.block_on(runtime.spawn(path)).expect("the launch");
        }
        Err(_) => {
            executor::install();
            tauri::async_runtime::block_on(tauri::async_runtime::spawn(path)).expect("the launch");
        }
    }
}

#[test]
#[ignore = "run by a test below, in a process of its own"]
fn child_uses_the_whole_stack_of_tauris_threads() {
    executor::install();
    // All but a little, for what is already on it.
    let deep = STACK_SIZE - 256 * KIB;
    tauri::async_runtime::block_on(async {
        let worker = tauri::async_runtime::spawn(async move { use_stack_from_here(deep) });
        let blocking = tauri::async_runtime::spawn_blocking(move || use_stack_from_here(deep));
        assert_eq!(worker.await.expect("a worker"), 1);
        assert_eq!(blocking.await.expect("a blocking thread"), 1);
    });
}

fn child(test: &str, stack: Option<usize>) -> Output {
    let mut command = Command::new(env::current_exe().expect("this binary"));
    command
        .args(["--exact", test, "--ignored", "--nocapture"])
        .env_remove("RUST_MIN_STACK")
        .env_remove(STACK);
    if let Some(bytes) = stack {
        command.env(STACK, bytes.to_string());
    }
    command.output().expect("run this binary")
}

fn assert_passed(output: &Output) {
    let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
    let (out, err) = (text(&output.stdout), text(&output.stderr));
    // A name that matches no test would pass too.
    assert!(
        output.status.success() && out.contains("1 passed"),
        "{}\n{out}\n{err}",
        output.status
    );
}

#[test]
fn a_launch_without_the_variable_runs_and_creates_an_account() {
    assert_passed(&child("child_launches_and_uses_the_app", None));
}

#[test]
fn half_the_stack_is_enough() {
    assert_passed(&child(
        "child_launches_and_uses_the_app",
        Some(STACK_SIZE / 2),
    ));
}

#[test]
fn tauris_threads_have_the_whole_stack() {
    assert_passed(&child("child_uses_the_whole_stack_of_tauris_threads", None));
}

/// `npm run cargo -- test --manifest-path src-tauri/Cargo.toml --test plain_launch measure -- --ignored --nocapture`
#[test]
#[ignore = "a measurement, which takes minutes"]
fn measure_the_stack_a_launch_needs() {
    let (mut too_small, mut enough) = (0, STACK_SIZE);
    while enough - too_small > 256 * KIB {
        let bytes = (too_small + enough) / 2;
        let output = child("child_launches_and_uses_the_app", Some(bytes));
        let passed = output.status.success();
        println!(
            "{:.2} MiB: {}",
            bytes as f64 / MIB as f64,
            if passed {
                "enough".to_owned()
            } else {
                output.status.to_string()
            }
        );
        if passed {
            enough = bytes;
        } else {
            too_small = bytes;
        }
    }
    println!("{:.2} MiB is enough", enough as f64 / MIB as f64);
}
