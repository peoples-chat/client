// SPDX-License-Identifier: AGPL-3.0-only
//! Where a command is dispatched. See "Threads" in docs/runtime.md.
//!
//! Tauri calls the handler on the thread the web view's message arrives on, and the code it generates makes the command's
//! future on that thread's stack, several times over while it hands it on. On Android that thread belongs to a Java pool
//! with a stack of 1 MiB, which the app cannot choose, and one command needed more. So a command with a future is
//! dispatched on the runtime's threads, whose stack is the app's own (`executor::STACK_SIZE`): the calling thread only
//! looks its name up. A command without a future runs where it is called, as Tauri promises for it.

use std::{collections::HashMap, future::Future, marker::PhantomData, sync::Arc};

use tauri::{Runtime, Wry, ipc::Invoke};
use tokio::sync::mpsc::{self, UnboundedSender};

use crate::{bindings, commands};

/// A function of any number of arguments, for the type it returns.
pub(crate) trait Call<Arguments> {
    type Answer;
}

macro_rules! calls {
    ($($argument:ident)*) => {
        impl<Function, Answer, $($argument),*> Call<($($argument,)*)> for Function
        where
            Function: Fn($($argument),*) -> Answer,
        {
            type Answer = Answer;
        }
    };
}

macro_rules! calls_up_to {
    () => { calls!(); };
    ($first:ident $($rest:ident)*) => {
        calls!($first $($rest)*);
        calls_up_to!($($rest)*);
    };
}

calls_up_to!(A B C D E F G H I J K L M N O P);

/// What a call of a command returns.
pub(crate) struct Answer<T>(PhantomData<T>);

pub(crate) fn answer<Arguments, Command: Call<Arguments>>(
    _command: &Command,
) -> Answer<Command::Answer> {
    Answer(PhantomData)
}

/// `(&answer(&command)).future()`, with both traits in scope: the size of the command's future when it is an `async fn`.
/// The compiler takes this one when the answer is a future, and the one below otherwise, which needs one more reference.
pub(crate) trait WithFuture {
    fn future(&self) -> Option<usize>;
}

impl<T: Future> WithFuture for Answer<T> {
    fn future(&self) -> Option<usize> {
        Some(size_of::<T>())
    }
}

pub(crate) trait WithoutFuture {
    fn future(&self) -> Option<usize> {
        None
    }
}

impl<T> WithoutFuture for &Answer<T> {}

/// A command by the name the front end calls it with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Command {
    pub name: &'static str,
    /// The bytes of its future, or none when it is a plain `fn`. Tauri's code holds a future on the stack many times
    /// over while it hands it on, so a command keeps its own small: see `MAX_FUTURE`.
    pub future: Option<usize>,
}

/// The most a command's future may take. What needs more is awaited in memory of its own: `Box::pin(…).await`.
pub const MAX_FUTURE: usize = 32 * 1024;

/// Gives each of what is sent to `work`, one after the other and in the order sent, on the runtime's threads.
fn in_order<T: Send + 'static>(work: impl Fn(T) + Send + 'static) -> UnboundedSender<T> {
    let (sender, mut receiver) = mpsc::unbounded_channel();
    tauri::async_runtime::spawn(async move {
        while let Some(next) = receiver.recv().await {
            work(next);
        }
    });
    sender
}

/// Dispatches with `generated`, the handler Tauri's macro makes: a command with a future on the runtime's threads, in the
/// order the calls arrive, and the others on the calling thread. Call it after `executor::install`.
/// `commands` are the ones it has.
pub(crate) fn on_the_runtime<R: Runtime>(
    commands: Vec<Command>,
    generated: impl Fn(Invoke<R>) -> bool + Send + Sync + 'static,
) -> impl Fn(Invoke<R>) -> bool + Send + Sync + 'static {
    let have_future: HashMap<&str, bool> = commands
        .into_iter()
        .map(|command| (command.name, command.future.is_some()))
        .collect();
    let generated = Arc::new(generated);
    let queue = in_order({
        let generated = generated.clone();
        move |invoke| {
            generated(invoke);
        }
    });
    move |invoke| match have_future.get(invoke.message.command()) {
        // Tauri answers that there is no such command.
        None => false,
        Some(false) => generated(invoke),
        Some(true) => match queue.send(invoke) {
            Ok(()) => true,
            // Only when the runtime has ended.
            Err(back) => generated(back.0),
        },
    }
}

/// What `run` gives Tauri, for tests/dispatch_stack.rs.
pub fn handler() -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    on_the_runtime(commands::all_commands(), generated())
}

/// The handler Tauri's macro makes, which dispatches every command on the thread that calls it.
pub fn generated() -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    // The handler's type borrows the builder, which `run` keeps for as long as the app runs; so does this.
    Box::leak(Box::new(bindings::builder())).invoke_handler()
}

/// Every command of the app.
pub fn commands() -> Vec<Command> {
    commands::all_commands()
}

#[cfg(test)]
mod tests {
    use std::{
        sync::{Arc, Mutex, mpsc},
        thread::{self, ThreadId},
    };

    use serde_json::{Value, json};
    use tauri::{
        WebviewWindowBuilder,
        ipc::{CallbackFn, Invoke, InvokeBody},
        test::{
            INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets,
        },
        webview::InvokeRequest,
    };

    // These tests do not call `executor::install`: `cargo test` runs every test of the crate in one process, where
    // another test may have made Tauri start its own runtime already, and then setting one panics (#1040). Any of
    // Tauri's runtimes has threads other than the caller's, which is what they check; the app's stack size is checked
    // in the app's tests/plain_launch.rs and in tests/dispatch_stack.rs here, each a process of its own.
    use super::{Command, MAX_FUTURE, commands, in_order, on_the_runtime};

    #[tauri::command]
    async fn with_a_future(text: String) -> String {
        format!("{text} later")
    }

    #[tauri::command]
    fn without_a_future(text: String) -> String {
        format!("{text} now")
    }

    /// Through Tauri, as the web view calls: each command is dispatched once, the one with a future on a thread of the
    /// runtime and the other on the caller's, and both answer. A name that is not in the list is not dispatched at all.
    #[test]
    fn a_command_with_a_future_is_dispatched_on_the_runtime_and_answers() {
        let dispatched: Arc<Mutex<Vec<(String, ThreadId)>>> = Arc::default();
        let generated = {
            let dispatched = dispatched.clone();
            let generated: Box<dyn Fn(Invoke<MockRuntime>) -> bool + Send + Sync> =
                Box::new(tauri::generate_handler![with_a_future, without_a_future]);
            move |invoke: Invoke<MockRuntime>| {
                let command = invoke.message.command().to_owned();
                let here = thread::current().id();
                dispatched.lock().expect("lock").push((command, here));
                generated(invoke)
            }
        };
        let listed = vec![
            Command {
                name: "with_a_future",
                future: Some(1),
            },
            Command {
                name: "without_a_future",
                future: None,
            },
        ];
        let app = mock_builder()
            .invoke_handler(on_the_runtime(listed, generated))
            .build(mock_context(noop_assets()))
            .expect("build");
        let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("window");
        let call = |command: &str| {
            let request = InvokeRequest {
                cmd: command.to_owned(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: "tauri://localhost".parse().expect("url"),
                body: InvokeBody::Json(json!({ "text": "answered" })),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_owned(),
            };
            get_ipc_response(&webview, request)
                .map(|body| body.deserialize::<Value>().expect("JSON"))
        };

        assert_eq!(call("with_a_future"), Ok(json!("answered later")));
        assert_eq!(call("without_a_future"), Ok(json!("answered now")));
        assert_eq!(call("unlisted"), Err(json!("Command unlisted not found")));

        let here = thread::current().id();
        let dispatched = dispatched.lock().expect("lock");
        let [(first, runtime), (second, caller)] = dispatched.as_slice() else {
            panic!("dispatched {dispatched:?}");
        };
        assert_eq!(
            (first.as_str(), second.as_str()),
            ("with_a_future", "without_a_future")
        );
        assert_ne!(*runtime, here);
        assert_eq!(*caller, here);
    }

    #[test]
    fn a_command_has_a_future_when_it_is_an_async_fn() {
        let commands: std::collections::HashMap<_, _> = commands()
            .into_iter()
            .map(|command| (command.name, command.future.is_some()))
            .collect();
        // Two of each kind, from different areas.
        assert_eq!(commands.get("open_recovery_status"), Some(&true));
        assert_eq!(commands.get("list_accounts"), Some(&true));
        assert_eq!(commands.get("app_info"), Some(&false));
        assert_eq!(commands.get("ack_subscription"), Some(&false));
        assert_eq!(commands.get("no_such_command"), None);
    }

    /// The source says the same of every command: `async fn` or `fn` after the attribute, or in the core's table.
    #[test]
    fn every_command_is_of_the_kind_its_source_says() {
        let here = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut sources = String::new();
        for folder in ["src/commands", "../domain/src/api"] {
            for entry in std::fs::read_dir(here.join(folder)).expect("read the folder") {
                sources +=
                    &std::fs::read_to_string(entry.expect("entry").path()).expect("a source");
            }
        }
        let all = commands();
        assert!(all.len() > 300, "{} commands", all.len());
        for Command { name, future } in all {
            let is_async = sources.contains(&format!("\npub async fn {name}("))
                || sources.contains(&format!("\n    async fn {name}(core"));
            let is_plain = sources.contains(&format!("\npub fn {name}("))
                || sources.contains(&format!("\n    fn {name}(core"));
            assert!(is_async != is_plain, "{name}");
            assert_eq!(future.is_some(), is_async, "{name}");
        }
    }

    /// A future of 172 kB made the dispatch of its command use 3.7 MiB of stack in a release build (#965).
    #[test]
    fn every_commands_future_is_small() {
        let mut large: Vec<(usize, &str)> = commands()
            .into_iter()
            .filter_map(|command| Some((command.future?, command.name)))
            .filter(|(bytes, _)| *bytes > MAX_FUTURE)
            .collect();
        large.sort_unstable_by(|a, b| b.cmp(a));
        assert!(
            large.is_empty(),
            "await what these do in `Box::pin(…)`: their futures are over {MAX_FUTURE} bytes: {large:?}"
        );
    }

    #[test]
    fn work_is_done_in_order_on_the_runtimes_threads() {
        let (done, results) = mpsc::channel();
        let queue = in_order(move |number: u32| {
            done.send((number, thread::current().id())).expect("send");
        });
        for number in 0..1000 {
            queue.send(number).expect("queue");
        }
        let here = thread::current().id();
        for number in 0..1000 {
            let (got, thread) = results.recv().expect("a result");
            assert_eq!(got, number);
            assert_ne!(thread, here);
        }
    }
}
