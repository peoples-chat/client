// SPDX-License-Identifier: AGPL-3.0-only
//! The app must not need `RUST_MIN_STACK`, which only our scripts set: see `peoples_chat_lib::executor`.
//!
//! A stack overflow ends the process, so each test runs this binary again, without the variable, and looks how it ended.

use std::{
    env,
    ffi::{CStr, CString},
    hint::black_box,
    process::{Command, Output},
};

use pc_marmot::executor::{STACK_SIZE, with_stack_size};
use pc_testkit::two_clients::{Client, TestRelay, group_of_two, scenario};
use peoples_chat_lib::{
    executor,
    wake::ffi::{pc_wake_collect, pc_wake_free},
};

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
            let runtime = with_stack_size(bytes.parse().expect("bytes")).expect("a runtime");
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

/// For the wake's child: the folder it opens.
const WAKE_FOLDER: &str = "PC_TEST_WAKE_FOLDER";
/// The stack of a secondary thread of Apple's, the notification extension's `didReceive` runs on one.
const APPLE_THREAD_STACK: usize = 512 * KIB;

#[test]
#[ignore = "run by a test below, in a process of its own"]
fn child_collects_a_wake_on_a_small_thread() {
    // As in the notification extension: nothing has used Tauri's runtime before, and the caller's thread is small.
    let folder = env::var(WAKE_FOLDER).expect("the folder");
    let answer = std::thread::Builder::new()
        .stack_size(APPLE_THREAD_STACK)
        .spawn(move || {
            let folder = CString::new(folder).expect("a path");
            // SAFETY: a NUL-ended path that outlives the call, and an answer freed once.
            unsafe {
                let pointer = pc_wake_collect(folder.as_ptr(), 300, 0);
                let json = CStr::from_ptr(pointer).to_str().expect("UTF-8").to_owned();
                pc_wake_free(pointer);
                json
            }
        })
        .expect("a thread")
        .join()
        .expect("the wake");
    let report: serde_json::Value = serde_json::from_str(&answer).expect("JSON");
    // An installation without accounts: MDK opened, started, collected nothing and closed.
    assert_eq!(report["outcome"], "fallback", "{answer}");
    assert_eq!(report["applicationBadgeCount"], 0, "{answer}");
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

/// Review finding F6: the extension calls the wake collector from a thread of 512 KiB, and MDK's launch needs several
/// times that in a debug build. The collector runs it on the app's runtime instead.
#[test]
fn the_wake_collector_runs_from_a_thread_of_apples_size() {
    let folder = tempfile::tempdir().expect("a folder");
    let mut command = Command::new(env::current_exe().expect("this binary"));
    command
        .args([
            "--exact",
            "child_collects_a_wake_on_a_small_thread",
            "--ignored",
            "--nocapture",
        ])
        .env_remove("RUST_MIN_STACK")
        .env_remove(STACK)
        .env(WAKE_FOLDER, folder.path())
        // Only a relay on this machine, where nothing answers: no public relay is asked anything.
        .env("PEOPLES_CHAT_RELAY", "ws://127.0.0.1:9");
    assert_passed(&command.output().expect("run this binary"));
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
