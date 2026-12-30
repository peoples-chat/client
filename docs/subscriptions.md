# Subscriptions and the account scope

`core/crates/marmot/src/subscriptions/` delivers live data to the front end. `core/crates/domain/src/session/` owns what lives as long as one
account is the active one. Areas (accounts, chats, conversation, …) bring what is subscribed to.

| File | What it holds |
| --- | --- |
| `subscriptions/registry.rs` | Every open subscription: opening, sending, commands of a window, closing |
| `subscriptions/source.rs` | `SubscriptionSource`: `marmot-app`'s subscription types behind one trait |
| `subscriptions/cursor.rs` | Which replacement of a window is the latest |
| `subscriptions/message.rs` | What crosses the boundary |
| `session/account.rs` | `AccountScope`: what ends with the account |
| `session/active.rs` | `SessionState`: which account is active |
| `src/backend/subscription.ts` | `followSubscription`, for the screens |

## Commands and messages

| Command | What it does |
| --- | --- |
| `activateAccountScope(accountRef)` | Makes the signed-in account (label, hex id or `npub`) the active one: `{ scopeId, accountIdHex }`. First closes what the previous one had open. The active account keeps its scope |
| `deactivateAccountScope()` | Leaves no account active |
| `closeSubscription(subId)` | Nothing comes over its channel afterwards. Closing twice is no error |
| `ackSubscription(subId)` | One `update` was handled |

An area's open command takes a scope id and a `ChannelId`, and answers `{ subId, snapshot }`. Over the channel come, in
order:

| Message | Meaning |
| --- | --- |
| `{ type: "update", subId, data }` | Answer it with `ackSubscription` |
| `{ type: "failed", subId, error }` | A read failed. The subscription goes on, unless `ended` comes next |
| `{ type: "ended", subId }` | The back end ended it. Not sent for one that was closed |

These commands fail with an `OpenError`: a `CommandError`, a `RuntimeError`, or `{ code: "scopeClosed" }` when the account
is no longer the active one or another switch was asked for since. Do not try again after `scopeClosed`.

Ids are text, and never used twice in one run of the app.

## Rules

- A replacement with an equal or older sequence than the last one is not sent. Gaps are legal. One of another generation
  ends the subscription: a generation belongs to one native handle.
- A window has one update on its way at a time; the rest waits in MDK, which coalesces to the latest. Streams have 64
  (group state), 128 (notifications) or 256 (events).
- A subscription ends when the runtime leaves `running`, before its databases close. The scope outlives that.
- Nothing is sent after a close returns, and the native subscription is gone by then. Dropping a scope does the same
  without the wait. A native subscription that opened too late is dropped and answered with `scopeClosed`.
- A new page, which the system can cause at any time, closes everything and leaves no account active.
- Events of `marmot-app` are for Rust. Never forward the stream of all events to the web view.

## Opening one in Rust

```rust
#[tauri::command]
#[specta::specta]
pub async fn open_chat_list(
    scope_id: U64Text,
    channel: SubscriptionChannel<ChatListDto>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    registry: State<'_, SubscriptionRegistry>,
) -> Result<OpenedSubscription<ChatListDto>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let ticket = registry.ticket(scope.id())?; // before the native open
    let source = runtime.lease()?.runtime.open_chat_list_window(/* … */).await?;
    registry.open(ticket, Opening {
        snapshot: source.snapshot.clone(),
        commands: source.window_handle(),
        source,
        convert: move |snapshot| cache.convert(snapshot), // accepted items only, in order
        sink: channel,
    })
}
```

- What belongs to no account (notifications) uses `registry.app_scope()`.
- A window's command: `registry.handle::<ChatListWindowHandle, ChatListWindowSnapshot>(id)`, run it in `until_closed`, and
  give its answer to `publish`, which sends it over the channel unless the stream was first.
- A new native type: implement `SubscriptionSource` in `source.rs`.
- Anything else that ends with the account: `scope.own(task)` or `scope.add_cancellation(…)`.

## Following one in a screen

```ts
useEffect(
  () =>
    followSubscription(backend, (channel) => backend.commands.openChatList(scopeId, channel), {
      onSnapshot: setList,
      onUpdate: setList,
      onError: showTrouble,
    }),
  [backend, scopeId],
);
```

It answers the updates, keeps what comes before the snapshot for after it, and opens again when the subscription ends or
cannot be opened (also when the call itself throws): after 250 ms, doubling to 4 seconds, from 250 ms again once it opened.
`onError` gets what was answered or thrown; show it with `userFacingError`. A scope that is closed is silent: key the
screens under an account by its `scopeId`.

## The fake

`createFakeBackend()` has an account for everybody in `fakePeople`, until `setAccounts`. An area's fake open command, in
`src/backend/fake/areas/`, is `async (scopeId, channel) => subscriptions.openSubscription(scopeId, channel, snapshot)`,
with `subscriptions` from the area's context. Tests drive it with `sendUpdate`, `failSubscription`, `endSubscription` and `openSubscriptions()`; `setRuntimePhase` ends subscriptions as Rust does.
A source that Rust gives one update in flight (windows, and `IN_FLIGHT = 1` sources) opens with `WINDOW_IN_FLIGHT`: the
next update waits until the last is acknowledged. Send it as `{ latest: () => update }`, read when it goes out, so that
what waits is replaced by the latest, as MDK coalesces; a window's `latest` is the change from what was last sent.
