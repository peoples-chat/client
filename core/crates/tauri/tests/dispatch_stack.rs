// SPDX-License-Identifier: AGPL-3.0-only
//! A command arrives on a thread the app did not make. On Android it is a thread of a Java pool, whose stack the app
//! cannot choose, and a release build needed more than all of it to dispatch one command: the app ended a second after
//! its start. This calls every command the way the web view does, and measures the stack each call uses, on the thread
//! it arrives on and on the runtime's thread that dispatches it. See "Threads" in docs/runtime.md.
//!
//! It needs a real web view, which macOS only makes on the main thread, so this file has no test harness: it is one test.
//! `npm run cargo -- test --release --manifest-path src-tauri/Cargo.toml -p pc-tauri --test dispatch_stack` measures a
//! release build.

use std::{
    env,
    hint::black_box,
    process::ExitCode,
    ptr, slice,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
};

use pc_marmot::executor::STACK_SIZE;
use pc_tauri::dispatch;
use tauri::{
    Webview, WebviewUrl, WebviewWindowBuilder,
    ipc::{CallbackFn, InvokeBody},
    test::{mock_context, noop_assets},
    webview::InvokeRequest,
};

const TEST: &str = "a_command_uses_half_the_stack_of_its_thread_at_most";
const KIB: usize = 1024;

/// The stack of the thread that calls the commands on Android: wry's `Ipc.kt` hands each message to a Java executor,
/// whose thread ART makes with its default size. Measured: see docs/runtime.md.
const JAVA_POOL_STACK: usize = 1024 * KIB;
/// What a call may use where it arrives: half of that. The rest is for the frames of Java, JNI and wry above it, and for
/// another compiler.
const ARRIVING: usize = JAVA_POOL_STACK / 2;
/// And where the runtime dispatches it: half of its threads' stack, as the app's tests/plain_launch.rs asks of a launch.
const DISPATCHING: usize = STACK_SIZE / 2;

/// How much of the measuring thread's stack is watched: more than both limits, so that the failure names every command
/// that is over one instead of ending the process at the first.
const WATCHED: usize = STACK_SIZE;
const UNTOUCHED: u8 = 0xA5;
const PAGE: usize = 4 * KIB;
static UNTOUCHED_PAGE: [u8; PAGE] = [UNTOUCHED; PAGE];

/// Marks the stack from `low` up to this call as untouched.
#[inline(never)]
fn mark(low: usize) {
    let here = 0_u8;
    // This call's own frames are above: they are small.
    let end = black_box(&here) as *const u8 as usize - 2 * PAGE;
    // SAFETY: this thread's own stack below every live frame, which nothing reads before it writes.
    unsafe { ptr::write_bytes(low as *mut u8, UNTOUCHED, end.saturating_sub(low)) };
}

/// The lowest address at or above `low` that was written since `mark`.
#[inline(never)]
fn lowest_touched(low: usize) -> usize {
    let mut address = low;
    // SAFETY: as in `mark`. Both scans end in this call's own frames at the latest, which are written.
    unsafe {
        while slice::from_raw_parts(address as *const u8, PAGE) == UNTOUCHED_PAGE {
            address += PAGE;
        }
        while ptr::read_volatile(address as *const u8) == UNTOUCHED {
            address += 1;
        }
    }
    address
}

fn request(command: &str, invoke_key: &str) -> InvokeRequest {
    InvokeRequest {
        cmd: command.to_owned(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: "tauri://localhost".parse().expect("url"),
        // No arguments: a command's future is made before its arguments are read, and making it is what is measured.
        body: InvokeBody::default(),
        headers: Default::default(),
        invoke_key: invoke_key.to_owned(),
    }
}

/// The bytes of stack the call of each command uses, from where the web view's message arrives.
fn measure(
    webview: Webview,
    invoke_key: String,
    commands: Vec<&'static str>,
) -> Vec<(&'static str, usize)> {
    let measuring = move || {
        let top = 0_u8;
        let top = black_box(&top) as *const u8 as usize;
        let low = top - WATCHED;
        mark(low);
        let mut used = Vec::new();
        for name in commands {
            let request = request(name, &invoke_key);
            let webview = webview.clone();
            webview.on_message(request, Box::new(|_, _, _, _, _| {}));
            let touched = lowest_touched(low);
            used.push((name, top - touched));
            mark(touched);
        }
        used
    };
    thread::Builder::new()
        .stack_size(WATCHED + 8 * 1024 * KIB)
        .spawn(measuring)
        .expect("a thread")
        .join()
        .expect("the measurement")
}

/// The commands that use more than `limit`, largest first; and prints the largest.
fn over(title: &str, mut used: Vec<(&'static str, usize)>, limit: usize) -> Vec<String> {
    used.sort_by_key(|(_, bytes)| std::cmp::Reverse(*bytes));
    println!("{title}, of {} KiB allowed:", limit / KIB);
    for (name, bytes) in used.iter().take(5) {
        println!("{:>10.1} KiB {name}", *bytes as f64 / KIB as f64);
    }
    used.iter()
        .filter(|(_, bytes)| *bytes > limit)
        .map(|(name, bytes)| format!("{title}: {name} uses {} KiB", bytes / KIB))
        .collect()
}

fn run() -> Result<(), String> {
    // A runtime that nothing drives: a command's future is made and handed over as in the app, and never runs.
    let runtime = tokio::runtime::Builder::new_current_thread()
        .build()
        .expect("a runtime");
    tauri::async_runtime::set(runtime.handle().clone());

    // The app's handler, or the one Tauri's macro makes, which the app's handler calls on the runtime's threads.
    let on_the_runtime = Arc::new(AtomicBool::new(false));
    let (arriving, dispatching) = (dispatch::handler(), dispatch::generated());
    let builder = tauri::Builder::default().invoke_handler({
        let on_the_runtime = on_the_runtime.clone();
        move |invoke| {
            if on_the_runtime.load(Ordering::Relaxed) {
                dispatching(invoke)
            } else {
                arriving(invoke)
            }
        }
    });
    // No core is in this app's hands: a command that has no future answers that there is none, on the thread that calls
    // it, and a command that has one never runs.
    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut app = builder.build(mock_context(noop_assets())).expect("the app");
    #[cfg(target_os = "macos")]
    app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
        .visible(false)
        .build()
        .expect("a window");
    let webview: &Webview = window.as_ref();
    let measure = |commands| measure(webview.clone(), app.invoke_key().to_owned(), commands);

    let commands = dispatch::commands();
    if commands.len() < 300 {
        return Err(format!("only {} commands", commands.len()));
    }
    let every = commands.iter().map(|command| command.name).collect();
    let futures: Vec<_> = commands
        .iter()
        .filter_map(|command| Some((command.name, command.future?)))
        .collect();
    let with_future: Vec<_> = futures.iter().map(|(name, _)| *name).collect();
    // For the record: a unit test holds them under `dispatch::MAX_FUTURE`.
    over("the largest futures", futures, dispatch::MAX_FUTURE);

    let mut failures = over("on the thread a call arrives on", measure(every), ARRIVING);
    on_the_runtime.store(true, Ordering::Relaxed);
    let dispatched = measure(with_future);
    // What the calling thread needed before the app dispatched on the runtime: for the record, it is not a limit now.
    over("as Tauri alone dispatches", dispatched.clone(), ARRIVING);
    failures.extend(over(
        "on the runtime's thread that dispatches it",
        dispatched,
        DISPATCHING,
    ));
    if failures.is_empty() {
        Ok(())
    } else {
        Err(failures.join("\n"))
    }
}

/// As much of the test harness's command line as `cargo test` and `cargo nextest` use.
fn main() -> ExitCode {
    let arguments: Vec<String> = env::args().skip(1).collect();
    let has = |flag: &str| arguments.iter().any(|argument| argument == flag);
    let ignored = has("--ignored");
    if has("--list") {
        if !ignored {
            println!("{TEST}: test");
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
                filter == TEST
            } else {
                TEST.contains(filter.as_str())
            }
        });
    if ignored || !chosen {
        println!("running 0 tests");
        return ExitCode::SUCCESS;
    }
    println!("running 1 test");
    match run() {
        Ok(()) => {
            println!("test {TEST} ... ok");
            ExitCode::SUCCESS
        }
        Err(failures) => {
            println!("test {TEST} ... FAILED\n{failures}");
            ExitCode::FAILURE
        }
    }
}
