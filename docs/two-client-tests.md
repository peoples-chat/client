# Two-client tests

Tests in which two or more installations of the back end talk over a relay on this machine. No public relay, no platform
keychain, no account of anybody. `npm run verify` and `npm run test:rust` run them.

| File | What it holds |
| --- | --- |
| `core/crates/testkit/src/two_clients/relay.rs` | `TestRelay`: an in-memory Nostr relay on a free port |
| `core/crates/testkit/src/two_clients/client.rs` | `Client`: one installation, with its own storage root and in-memory secrets |
| `core/crates/testkit/src/two_clients/mod.rs` | `scenario`, `Wake`, `until`, `until_true`, `wait_until`, `group_of_two` |
| `core/crates/domain/tests/two_clients.rs` | The tests |
| `core/crates/domain/tests/invites.rs` | One-time invite links: the joiner's token, the inviter's app accepting, the token kept out of sight ([invite-protocol.md](invite-protocol.md)) |
| `core/crates/domain/tests/radio_spike.rs` | The radio spike ([radio.md](radio.md#the-spike-on-mdk-v0190-1025)) |
| `core/crates/domain/tests/calls.rs` | Call signalling between clients ([calls.md](calls.md#signalling-the-protocol-993)) |
| `core/crates/domain/tests/call_media.rs` | A voice call that connects by itself, on the fake media engine ([calls.md](calls.md#media-996)) |
| `core/crates/domain/tests/call_media_webrtc.rs` | The same on Google's libwebrtc (feature `calls-media`, on by default), audio both ways; `npm run test:calls-media` runs only the call tests ([calls.md](calls.md#media-996)) |

`TestRelay::set_offline(true)` cuts every relay connection and refuses new ones, as when the internet is gone; the relay
keeps what it stored. Its information document stays readable: refused, MDK held the group's input for over a minute
after the outage in about half the runs ([radio.md](radio.md#the-spike-on-mdk-v0190-1025)). After `set_offline(false)`,
call `notify_connectivity_restored` and `catch_up_accounts` on each client, as the app does on the network's return: MDK
does not publish or fetch again by itself within a test's deadline.

To run them alone: `npm run cargo -- test --manifest-path src-tauri/Cargo.toml -p pc-domain --test two_clients`.

## Writing one

```rust
use pc_testkit::two_clients::{Client, TestRelay, group_of_two, scenario};

#[tokio::test(flavor = "multi_thread")]
async fn a_message_arrives() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        alice.send(&group, "Hello").await;
        bob.receive(&alice, &group, "Hello").await;
    })
    .await;
}
```

- Use `flavor = "multi_thread"`: a `Client` closes its runtime when it is dropped, and that needs it. Create the relay
  before the clients, so that it is dropped after them.
- `client.lease()` is the running `marmot-app`, for calls `Client` has no method for. Drop a lease before a suspension or
  `close_and_reopen()`: closing waits two seconds for it.
- Put the whole test in `scenario`: it ends one that hangs after three minutes, and runs one at a time in a process. In one
  process together they take several times longer and come close to the deadlines. With nextest each test is a process,
  and four run at once ([development.md](development.md#running-the-rust-tests)).
- A call that returned, or a pause, does not prove that something arrived. Wait for the state, looking again on what
  the app announces: `until(stage, &wake, ready)` (or `until_true` for a plain closure), with a `Wake` of the clients'
  MDK events (`Wake::default().app(&client)`, or `client.wake()`) and any broadcast channel (`.channel(radio.events())`,
  `.channel(path.updates())`). It also looks every second, for what changes unannounced. The 60-second stage deadline is
  only a safety net: on a busy Mac a test waits for the event, not for the clock, and one that never comes fails with
  `never came: <stage>` (#1049). `wait_until` polls every 20 ms, for tests that have no events to wake on.
- Start accounts with `with_account`: it waits until the account's key package is on the relay, and nobody can be invited
  before that.
- The relay takes 1,000 events a minute and answers with at most 500 events for a filter; it says so in its information
  document. MDK holds a group's live messages while it cannot read that document.
- Run cargo through `npm run cargo`: MDK's debug build needs the larger thread stack it sets. The app does not need it:
  `src-tauri/tests/plain_launch.rs` runs without.
