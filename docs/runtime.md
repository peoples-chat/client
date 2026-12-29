# The runtime owner

`core/crates/marmot/src/runtime/` owns the one `marmot-app` runtime: its configuration, opening, starting, suspending and closing.
Other back-end code gets the runtime from it and never opens its own.

| File | What it holds |
| --- | --- |
| `deployment.rs` | Every relay, server and identifier of our deployment. Change them there only |
| `config.rs` | What a runtime is opened with: deployment, relays, secrets, cursor, exporters off |
| `storage_root.rs` | The storage root: `Marmot` in the app's data directory (on iOS the App Group container, see below), private and out of backups |
| `host.rs` | Opens, starts and closes the real runtime |
| `owner.rs` | The rules: one transition at a time, retries, leases, generations |
| `state.rs`, `error.rs` | What the front end sees |
| `development.rs` | Debug builds only: one local relay instead of ours, see [development.md](development.md#without-public-relays), and where the secrets are |
| `development_secrets.rs` | Debug builds on computers only: secrets in files, and the move out of the keychain, see [development.md](development.md#where-the-keys-are) |
| `launch.rs` | What the app does at launch and exit. The commands are in `core/crates/domain/src/api/lifecycle.rs` |
| `testing.rs` | `MemorySecretStore` and a configuration for tests and the smoke open. The app never uses it on the user's data |

## Using the runtime in a command

Take `State<'_, AppRuntime>` and lease it:

- `lease()` for ordinary work. It fails with `runtimeUnavailable` unless the phase is `running`.
- `lease_for_user().await` for something the user just asked for: it first brings the runtime back if it is suspended.

A lease dereferences to `OpenRuntime { app, runtime }` and keeps suspension waiting, for two seconds at most. Drop it when
the call is done; do not keep it in a subscription.

Background maintenance the user did not ask for, such as the retention sweep (`mutations/sweep.rs`), takes
`maintenance()` instead: the same runtime without a lease, so suspension does not wait for it. Run its steps through
`Maintenance::run`, which ends a step at once when the runtime leaves `running`, and stop when `stopped()` ends.

## Phases

| Phase | Meaning | Leaves it |
| --- | --- | --- |
| `starting` | Being opened and started, at launch and after a suspension | `running`, `failed`, `suspended` |
| `running` | Local data can be used; relays may still be connecting | `suspending` |
| `suspending` | Closing. No new lease | `suspended`, `running` (the app came back first), `closed`, `failed` (the close panicked) |
| `suspended` | Closed; no file in the root is locked | `starting` |
| `failed` | Could not start, or a transition panicked. Nothing is open | `starting`, by `start()` only |
| `closed` | The app is exiting | never |

`generation` counts the starts. Remember it when work begins and drop a result that comes back under another one.

## Rules

- `start()` is launch and the user's retry; `resume()` is the return to the foreground, and does not retry a failure.
- Opening and starting are each tried again after 100, 200, 400, 800, 1,600 and 3,200 ms while the error is transient
  (`runtimeBusy`, `storageBusy`, `keystoreUnavailable`). A start that failed closes its runtime; the next attempt opens a
  new one. An open still refused with `runtimeBusy` after the last pause is `runtimeOwnershipContention`; every other
  error keeps its code.
- `suspend()` supersedes a start: a waiting one ends at once, one under way is closed when it returns.
- `shut_down()` runs when the process exits, for ten seconds at most.
- A transition runs to its end when its caller stops waiting.
- A request counts from the call, not from the first poll of its future, so requests keep their order across threads.
- The desktop app never suspends. The phone lifecycle plugins call `suspend()` and `resume()`.

## Threads

Everything asynchronous, MDK's tasks included, runs on the Tokio runtime of `core/crates/marmot/src/executor.rs`, which the
app makes and hands to Tauri before anything else (`src-tauri/src/executor.rs`). Its threads have a stack of `STACK_SIZE`: Tokio's 2 MiB are not enough for MDK's
futures in a build without optimization, and the app ended with SIGBUS as soon as it opened an account.

| Build | Needed by a launch, an account, a group and messages | `STACK_SIZE` |
| --- | --- | --- |
| Debug | 2.75 MiB; every command of the Rust tests between 3 and 4 MiB | 16 MiB |
| Release | 0.5 MiB | 4 MiB |

Measured on an Apple silicon Mac in steps of 0.25 MiB. `src-tauri/tests/plain_launch.rs` measures again
(`measure_the_stack_a_launch_needs`) and checks that half of `STACK_SIZE` is enough, without `RUST_MIN_STACK`. A thread made
elsewhere gets its stack from `executor::thread`.

### The thread a command arrives on

Tauri calls the commands' handler on the thread the web view's message arrives on, and the app does not make that thread:

| System | The thread | Its stack |
| --- | --- | --- |
| Android | The one thread of a Java executor in wry's `Ipc.kt` (`Executors.newSingleThreadExecutor()`, `pool-N-thread-1`). wry generates that file into the Android project at each build, and the executor takes no size, so ART gives its default | 1 MiB |
| iOS | The main thread | 1 MiB |
| macOS, Linux | The main thread | 8 MiB |
| Windows | The main thread | 1 MiB |

The handler Tauri's macro generates makes a command's future on that stack, and the code it is handed through (the reply,
the spawn) holds it many times over: about seven times the future's size in a build without optimization, and about
twenty times in a release build, where the frames are inlined into one. A release
build for Android needed 888 KiB in one frame for `open_recovery_status`, on top of 239 KiB already in use, and the app
ended a second after its start with SIGSEGV, "stack pointer is not in a rw map", on `pool-4-thread-1` (#965). On a Mac
the same command's dispatch used 1,488 KiB in a release build, and that of `open_conversation_window`, whose future
was 172 kB, 3,765 KiB.

Two things keep it small:

- A command's future is `MAX_FUTURE` (32 KiB) at most, which `every_commands_future_is_small` in
  `core/crates/tauri/src/dispatch.rs` checks from the types. A command over it awaits its work in memory of its own:
  `Box::pin(work).await`, as `open_conversation_window` does. Then the future of the work is in the heap and the
  command's holds a pointer.
- `core/crates/tauri/src/dispatch.rs` stands before Tauri's handler:

- A command that is an `async fn` is put in a queue, and one task on the runtime's threads calls Tauri's handler for each,
  in the order they arrived. Its future is made on a stack of `STACK_SIZE`. The thread it arrived on only looks its name up.
- A command that is a plain `fn` runs on the thread it arrived on, as Tauri promises: on a computer that is the main
  thread, which the menu and the tray need. Keep such a command small. It has no future, but the generated handler's own
  frame is there.
- `area_commands!` tells the two apart from the function's type. Nothing is declared, and a test compares with the source.

`core/crates/tauri/tests/dispatch_stack.rs` calls every command through a real web view and measures the stack each call uses:
where it arrives, half of Android's 1 MiB at most; where the runtime dispatches it, half of `STACK_SIZE` at most. It
runs in the profile it is built with: `npm run verify` measures a build without optimization, and
`npm run cargo -- test --release --manifest-path src-tauri/Cargo.toml -p pc-tauri --test dispatch_stack` a release
build.

| Build | Where a call arrives, at most | Tauri's handler alone, at most | On the runtime's thread, at most |
| --- | --- | --- | --- |
| Debug | 332 KiB (`random_profile_pseudonym`, a plain `fn`) | 465 KiB (`send_message_draft_with_uploads`) | 465 KiB of 16 MiB |
| Release | 240 KiB (`set_desktop_labels`, a plain `fn`) | 802 KiB (`send_message_draft_with_uploads`) | 802 KiB of 4 MiB |

Measured on an Apple silicon Mac, with the largest future at 26.7 KiB. Before the futures were held to `MAX_FUTURE`,
Tauri's handler alone needed 1,314 KiB in a debug build and 3,765 KiB in a release build, both for
`open_conversation_window`: more than the 2 MiB the test allows on the runtime's thread of a release build, too. Android's size is from ART's default and the crash report of #965
(the stack pointer left the thread's stack 1 MiB below its first frames); it was not measured on an emulator.

## iOS

iOS kills an app it suspends while it holds a file lock in the App Group container (`0xdead10cc`).
`core/crates/domain/src/session/lifecycle/` keeps that from happening, told of the phases by UIKit
(`src-tauri/src/plugins/lifecycle/ios.rs`). It has no commands: the front end sees the phases above.

| File | What it holds |
| --- | --- |
| `scene.rs` | Background suspends, active resumes, inactive (Face ID, the app switcher) does nothing; a call the system holds keeps the runtime in the background until it ends; while a radio carries the messages the background keeps the runtime, for as long as iOS gives time ([radio.md](radio.md#the-radio-in-the-background-on-an-iphone-1069)) |
| `background_task.rs` | The time iOS gives to finish: begun before the suspension, ended once, when the databases are closed or the time is over; a task can do something first when the time is over |
| `app_group.rs` | Where the files are: `peoples.chat/Marmot` in the container of the App Group the Info.plist names |
| `ios.rs` (in the app) | UIKit and Foundation. The only file that needs iOS; the others are the core's and are tested on every system |

- Without an App Group container nothing opens (`storageRootUnavailable`). There is no other place: the notification
  extension and the app must share one store.
- An app launched into the background opens nothing until it is active. With scenes iOS reports every launch as one until
  the first scene is shown, so on iOS the runtime opens with the first active phase.
- What the page brings back while the app is in the background (`lease_for_user`) is closed again. Before a suspension ends
  its background task it looks whether the runtime was asked for meanwhile, and suspends again first. What is opened later
  is seen by its state.
- A notification extension opens its own short-lived runtime on the same root, with a frozen cursor. Until the app's has
  closed it gets `runtimeBusy`.
- **Calls (#1065).** While the system holds a call (it rings in CallKit, or is placed, taken or connected there; one the
  system refused does not count: `calls::system::Taken`, published by the core's `calls::phone` as `held()`), the background
  does not suspend the runtime, and what the page or CallKit's Answer opens stays open: the call's signals and media run
  on it. So a call goes on with the app in the background, and a call that rings with the phone locked can be answered
  on the lock screen. The `audio` background mode and CallKit's audio session keep the app running during the call; a
  background task, "Keep Marmot runtime for a call", gives a call that still rings its time until it is answered. When
  the last call ends in the background the runtime is suspended as usual: the suspension's task begins before the call's
  task ends, so the App Group root is free before the app may be suspended. Back in the app, the call's task ends.
  With a radio that carries the messages too ([radio.md](radio.md#the-radio-in-the-background-on-an-iphone-1069)), the
  radio's time still runs from the moment the app left: when the call ends within that time the runtime stays open for
  the radio, after it the runtime is suspended. The radio's end or its time running out during a call closes nothing.
- A notification extension's runtime still gets `runtimeBusy` during a call in the background: the app's runtime holds
  the root.

## Commands, events and errors

| Name | Kind | What it does |
| --- | --- | --- |
| `runtimeState()` | command | The `RuntimeState` now |
| `startRuntime()` | command | Starts again after a failure. Answers with the state, or fails with a `RuntimeError` |
| `runtimeStateChanged` | event | `{ state }`, after every change. A fast change can be skipped, the latest never is |

Listen first, then call `runtimeState()`, so no change is missed.

`RuntimeError` is `{ code }` and nothing more: MDK's text can hold paths and account ids, so it stays in Rust and is not
logged. A failed command answers `{ status: "error", error }` with it, as every command does (see [ipc.md](ipc.md));
`runtimeErrorMessage()` in `src/runtime/runtimeError.ts` gives its text. The codes are in `error.rs`; those MarmotKit also has mean the same there.

The fake (`createFakeBackend()`) runs from the start. `setRuntimePhase(phase, error)` moves it and `failNextStart(error)`
makes the next `startRuntime()` fail.
