# The runtime owner

`src-tauri/src/runtime/` owns the one `marmot-app` runtime: its configuration, opening, starting, suspending and closing.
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
| `launch.rs` | What the app does at launch and exit. The commands are in `src-tauri/src/commands/lifecycle.rs` |
| `testing.rs` | `MemorySecretStore` and a configuration for tests and the smoke open. The app never uses it on the user's data |

## Using the runtime in a command

Take `State<'_, AppRuntime>` and lease it:

- `lease()` for ordinary work. It fails with `runtimeUnavailable` unless the phase is `running`.
- `lease_for_user().await` for something the user just asked for: it first brings the runtime back if it is suspended.

A lease dereferences to `OpenRuntime { app, runtime }` and keeps suspension waiting, for two seconds at most. Drop it when
the call is done; do not keep it in a subscription.

## Phases

| Phase | Meaning | Leaves it |
| --- | --- | --- |
| `starting` | Being opened and started, at launch and after a suspension | `running`, `failed`, `suspended` |
| `running` | Local data can be used; relays may still be connecting | `suspending` |
| `suspending` | Closing. No new lease | `suspended`, `running` (the app came back first), `closed` |
| `suspended` | Closed; no file in the root is locked | `starting` |
| `failed` | Could not start. Nothing is open | `starting`, by `start()` only |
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

Everything asynchronous, MDK's tasks included, runs on the Tokio runtime of `src-tauri/src/executor.rs`, which the app makes
and hands to Tauri before anything else. Its threads have a stack of `STACK_SIZE`: Tokio's 2 MiB are not enough for MDK's
futures in a build without optimization, and the app ended with SIGBUS as soon as it opened an account.

| Build | Needed by a launch, an account, a group and messages | `STACK_SIZE` |
| --- | --- | --- |
| Debug | 2.75 MiB; every command of the Rust tests between 3 and 4 MiB | 16 MiB |
| Release | 0.5 MiB | 4 MiB |

Measured on an Apple silicon Mac in steps of 0.25 MiB. `src-tauri/tests/plain_launch.rs` measures again
(`measure_the_stack_a_launch_needs`) and checks that half of `STACK_SIZE` is enough, without `RUST_MIN_STACK`. A thread made
elsewhere gets its stack from `executor::thread`.

## iOS

iOS kills an app it suspends while it holds a file lock in the App Group container (`0xdead10cc`).
`src-tauri/src/plugins/lifecycle/` keeps that from happening. It has no commands: the front end sees the phases above.

| File | What it holds |
| --- | --- |
| `scene.rs` | Background suspends, active resumes, inactive (Face ID, the app switcher) does nothing |
| `background_task.rs` | The time iOS gives to finish: begun before the suspension, ended once, when the databases are closed or the time is over |
| `app_group.rs` | Where the files are: `peoples.chat/Marmot` in the container of the App Group the Info.plist names |
| `ios.rs` | UIKit and Foundation. The only file that needs iOS; the others are tested on every system |

- Without an App Group container nothing opens (`storageRootUnavailable`). There is no other place: the notification
  extension and the app must share one store.
- An app launched into the background opens nothing until it is active. With scenes iOS reports every launch as one until
  the first scene is shown, so on iOS the runtime opens with the first active phase.
- What the page brings back while the app is in the background (`lease_for_user`) is closed again. Before a suspension ends
  its background task it looks whether the runtime was asked for meanwhile, and suspends again first. What is opened later
  is seen by its state.
- A notification extension opens its own short-lived runtime on the same root, with a frozen cursor. Until the app's has
  closed it gets `runtimeBusy`.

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
