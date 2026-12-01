# The runtime owner

`src-tauri/src/runtime/` owns the one `marmot-app` runtime: its configuration, opening, starting, suspending and closing.
Other back-end code gets the runtime from it and never opens its own.

| File | What it holds |
| --- | --- |
| `deployment.rs` | Every relay, server and identifier of our deployment. Change them there only |
| `config.rs` | What a runtime is opened with: deployment, relays, secrets, cursor, exporters off |
| `storage_root.rs` | The storage root: `Marmot` in the app's data directory, private and out of backups |
| `host.rs` | Opens, starts and closes the real runtime |
| `owner.rs` | The rules: one transition at a time, retries, leases, generations |
| `state.rs`, `error.rs` | What the front end sees |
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
- The desktop app never suspends. The phone lifecycle plugins call `suspend()` and `resume()`.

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
