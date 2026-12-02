# End-to-end tests

Two complete apps on this machine: each its own process of the real app (Rust back end, `marmot-app`, its own data and
keys) with its real front end, talking to each other through a relay that the test starts. Nothing is published: the
relay is on 127.0.0.1 and the apps refuse to start with any other.

```sh
npm run test:e2e                          # build what is needed, then every scenario, headless
npm run test:e2e -- --repeat-each 5       # each scenario five times in a row
npm run test:e2e -- -g "a group"          # one scenario
```

`npm run verify` does not run them: a cold run builds the app twice over and takes about twenty minutes, a warm one a few.
For CI see [release/README.md](release/README.md#end-to-end-tests).

## How it works

```
Chromium page (Playwright)          hub (Node, per app)              the app (debug build, feature e2e)
  the front end, dist/        ──POST /__e2e/from-client──▶      ──SSE /__e2e/to-host──▶  hidden web view: host page
  __TAURI_INTERNALS__ shim    ◀──SSE /__e2e/to-client────       ◀──POST /__e2e/from-host──  Tauri IPC ─▶ commands, runtime
                                                                                           │
                                                          relay (ws://127.0.0.1:<free port>) ◀──── MDK
```

- **Why not WebDriver.** `tauri-driver` has no macOS support, and Playwright cannot drive WKWebView. So the front end
  runs in Chromium, and every call it makes still goes into the app through the app's own web view and Tauri's IPC.
- **The bridge** (`src-tauri/src/e2e.rs`) is a cargo feature, `e2e`, compiled into debug builds only: a release build
  with it is a `compile_error!`, and `packaging/smoke.ts` fails any package whose program has it. With
  `PEOPLES_CHAT_E2E=<hub>` it hides the app's window and points its web view at the hub's host page instead of the front
  end. It needs `PEOPLES_CHAT_RELAY` (a relay on this machine, [development.md](development.md#without-public-relays)),
  and `PEOPLES_CHAT_E2E_DATA` is the folder the runtime opens, keys included. It ends the app when the test that started it
  is gone. Nothing else changes: the commands, their permissions (the capability of the `main` window) and the runtime are
  the app's.
- **The host page** (`tests/e2e/bridge/host.ts`) calls `__TAURI_INTERNALS__.invoke` for each call of the front end, as
  the front end would in the app. A `Channel` or an event listener of the front end gets a callback of the host page that
  forwards each message. When a new front end page loads, the host page loads again too, so Rust closes what the old page
  had open (`scope::page_replaced`), as with a reload in the app.
- **The front end** is `dist/`, built as for a release. `tests/e2e/bridge/client.ts` runs before it and gives it a
  `__TAURI_INTERNALS__` that sends each call to the hub, so `isTauri()` is true and the front end uses the real back end.
- **The hub** (`tests/e2e/harness/hub.ts`) is plain HTTP and server-sent events on 127.0.0.1, a free port per app. It
  holds calls until the app's page is there.
- **The relay** is the tests' relay (`src-tauri/examples/relay.rs`): rust-nostr's `nostr-relay-builder` 0.44.1 in a process
  of its own, the relay MDK's and our Rust two-client tests use (`src-tauri/tests/support/relay.rs`). It filters no kind,
  so it takes all that Marmot publishes (key packages, gift-wrapped welcomes, group events, relay lists); it keeps events
  in memory, allows 1,000 events a minute, publishes its filter limit, and ends with the test.
- **Each test** gets a relay and two apps, `alice` and `bob` (`tests/e2e/fixtures.ts`), each with a Chromium context of
  its own, and stops them all at its end, also when it fails. The apps' data goes into temporary folders that are deleted.

## Adding a scenario

```ts
import { expect, test } from "./fixtures.ts";
import { chatRow, createAccount, ownNpub, waitUntilReachable } from "./steps.ts";

test("Alice starts a chat", async ({ alice, bob }) => {
  await Promise.all([createAccount(alice), createAccount(bob)]);
  const npub = await ownNpub(bob);
  await waitUntilReachable(bob);
  await alice.page.getByTestId("new-chat").click();
  // …
  await expect(chatRow(bob.page, "Alice")).toBeVisible({ timeout: 60_000 });
  await bob.shot("invited"); // evidence/922/invited-bob.png, first run only
});
```

- Put it in `tests/e2e/`, a file per area, and drive the screens by `data-testid`, as in `tests/browser/`.
- Wait for what the other app shows, never for a time: messages cross the relay and MLS, which takes seconds. Give such a
  wait `{ timeout: 60_000 }`.
- `steps.ts` has what scenarios share. `command(person, "name", args)` calls a command the way the front end does, through
  the bridge; use it to read state no screen shows (`timeline_messages`, `message_reactions`), or for what the app has no
  screen for yet. `scopeOf(person)` is the account scope the screens opened.
- An account can be invited once its key package is on the relay: `waitUntilReachable`.
- Each test's logs (the relay, each app) are in `.factory/e2e/<test>/`.

## Seen by the scenarios

- After accepting a direct chat, the invitee's app calls the inviter "Unknown user" until the inviter's first message
  brings their profile.
- Two messages in the same second, one each way: the chat list's preview may keep the older one (times are in seconds).
  The scenarios check arrival with `timeline_messages`, and the preview only for the first message.

## Not covered

- **The conversation screen.** The app does not show a conversation yet (`ChatPane.tsx`: "The conversation goes here").
  The scenarios send, reply, react, edit and delete through the commands the composer and the message actions call, and
  check what arrived through `timeline_messages`, `message_reactions` and the chat list. When the conversation is in the
  app (#925), these steps move to its screens (#923).
- **Media, avatars, stickers.** The app's own URL schemes (`avatar:`, `sticker:`, `attachment:`) are not served to
  Chromium, and a call with bytes in it (an upload's body) is refused by the bridge. There is no local Blossom server, and
  with `PEOPLES_CHAT_RELAY` the app turns its media servers off. Media scenarios wait for both.
- **What only the app's window has:** its focus (`appFocusChanged` never comes), the system's notifications, menus,
  the clipboard as the app sees it, deep links. And phones: this runs the desktop app.
- **The app's web view itself.** The front end runs in Chromium, not in WKWebView or WebView2: a difference in how they
  render is not seen. `npm run test:browser` and the smoke open of packages cover other parts of that.
- **Windows and Linux.** Written for them (process groups aside on Windows), run on macOS only. On Linux WebKitGTK needs a
  display even for the hidden window: `xvfb-run`.
- **A relay of other software.** Swapping in `nostr-rs-relay` or `strfry` is a change of `Relay.start` in
  `tests/e2e/harness/processes.ts`; neither is installed here.
