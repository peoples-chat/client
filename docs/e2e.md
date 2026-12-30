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
  end. On iOS the window stays on the screen, showing the host page: an iOS app without one stays in the background,
  where the lifecycle suspends the runtime. It needs `PEOPLES_CHAT_RELAY` (a relay on this machine, [development.md](development.md#without-public-relays)),
  and `PEOPLES_CHAT_E2E_DATA` is the folder the runtime opens, keys included. It ends the app when the test that started it
  is gone. Nothing else changes: the commands, their permissions (the capability of the `main` window) and the runtime are
  the app's.
- **The host page** (`tests/e2e/bridge/host.ts`) calls `__TAURI_INTERNALS__.invoke` for each call of the front end, as
  the front end would in the app. A `Channel` or an event listener of the front end gets a callback of the host page that
  forwards each message. When a new front end page loads, the host page loads again too, so Rust closes what the old page
  had open (`launch::page_replaced`), as with a reload in the app.
- **The front end** is `dist/`, built as for a release. `tests/e2e/bridge/client.ts` runs before it and gives it a
  `__TAURI_INTERNALS__` that sends each call to the hub, so `isTauri()` is true and the front end uses the real back end.
- **The hub** (`tests/e2e/harness/hub.ts`) is plain HTTP and server-sent events on 127.0.0.1, a free port per app. It
  holds calls until the app's page is there.
- **The relay** is the tests' relay (`core/crates/testkit/examples/relay.rs`): rust-nostr's `nostr-relay-builder` 0.44.1 in a process
  of its own, the relay MDK's and our Rust two-client tests use (`core/crates/testkit/src/two_clients/relay.rs`). It filters no kind,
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
- Each test's logs (the relay, each app) are in `.factory/e2e/<test>/`. Beside each app's log: `<name>-bridge.log`, the
  hub's account of its streams, of every answer that took over 30 s, of calls waiting 45 s, and of calls never answered; `<name>-console.log`, what
  the front end logged; and, on a Mac, `<name>-stall-<n>.txt`, macOS's `sample` of the app's process taken when a call
  had waited 45 s (#1074). An idle sample with calls unanswered means the hidden web view, not the app, stopped.

## Scenarios by area

One spec file per area; each runs alone (`npm run test:e2e -- tests/e2e/groups.spec.ts`). Each scenario checks what the
*other* app shows, not only the acting one. Screenshots of the first run go to `evidence/923/`.

| Area | Spec | What the other app is seen to show |
| --- | --- | --- |
| Onboarding and sign-in | `accounts.spec.ts` | a new account is found by its name; a second account in the same app gets its own chats; after sign-out and sign-in with the key, the chat and an answer arrive |
| Profiles and nicknames | `profiles.spec.ts` | a changed name and about reach the other app; a nickname is only the giver's |
| Chat list states | `chats.spec.ts` | the other's messages make a chat unread; marked unread, pinned, muted and archived, at phone width |
| Requests | `requests.spec.ts` | an invitation can be read before answering; accepted, the inviter gets the answer; declined, the inviter sees who is left |
| Direct chats | `messages.spec.ts` | started by npub, accepted, messages both ways |
| Message types and actions | `messages.spec.ts` | reply, reaction, edit, delete, copy, as the other app shows them |
| Groups | `groups.spec.ts` | invitations, sender names, a new name, an admin, a removal, a member who leaves, disappearing messages, the group ended |
| Polls | `polls.spec.ts` | a poll asked in one app, answered in both, a changed vote, with counts |
| Stickers and emoji | `emoji.spec.ts` | an emoji from the picker as a message and as a reaction |
| Search | `search.spec.ts` | what the other wrote is found in the chat and in all messages, and opens at the message |
| Safety | `safety.spec.ts` | blocking hides the blocked person's messages, unblocking brings them back; a report reaches the admin, who deletes the message for everyone |
| Linked devices | `devices.spec.ts` | a second app of one account is linked by QR code (flow A, `linkByCode`); both have the chats, and a third person sees one sender |
| Linking by code | `linking.spec.ts` | [below](#linking-by-code-1020): flows A and B, two answers, a wrong row, None of these, a declined approval, a code of the wrong role, an expired code, the import of the key, and after it a join in both directions and a third device |
| Settings | `settings.spec.ts` | language and theme stay this app's own; a deleted profile is seen by the other person |

### Linking by code (#1020)

`linking.spec.ts` runs [device-linking-protocol.md](device-linking-protocol.md) between two (or three) apps over the
tests' relay, with the real handover kind, the apps' one-time relay clients, MDK's pairing and the device-group step of
6.7. Screenshots of the first run go to `evidence/1020/`, those of the joins (6.15, #485) to `evidence/485/`.

- **The scan.** The apps are computers, and a computer has no camera in this app (6.13). Where a phone's camera would read
  the other screen's code, the test reads the code that screen draws (`code_link_state`) and hands it to the command the
  camera hands it to: `scan_link_code` on the old device (flow A), `scan_source_link_code` on the new one (flow B), through
  the bridge. The other device's steps, the approval, the rows, "Sign in as …?" and the endings are on the screens. A code
  of the wrong role is refused before anything starts, and only the scanner's answer says so (no state changes), so that
  scenario checks the answer and that both screens go on with their codes; the screens' words for it are tested in
  `CodeLinkSheet.test.tsx` and `LinkThisDevice.test.tsx`.
- **Keys and codes in the logs.** After each link, neither the account key (`nsec1…` and hex) nor the code is in the
  relay's or either app's log (6.5).

| Scenario | Sections | What is checked, on both devices |
| --- | --- | --- |
| Flow A | 6.2, 6.4, 6.6, 6.7 | the new device shows its code; the old device warns first, scans, shows the new device's claimed name and system; the new device waits; after Link it asks "Sign in as Alice?" with nothing stored yet; both say linked without an emoji comparison for the user (6.7 step 4); each lists the other |
| Flow B | 6.3, 6.4, 6.7 | the old device (a computer) shows its code after the warning; the new device shows three pictures, the old one three rows; the row with the same pictures moves the key; then as flow A |
| Flow B checks | 6.3, 6.4, 7 | two devices scan one code: the old device stops with "two devices scanned", and neither new device gets anything; a decoy row, and "None of these", end both devices (`notMatched`); no profile on either new device |
| A declined approval | 6.6, 6.10 (S5) | Cancel on the old device's approval: the new device says it was cancelled there; then "No, stop" on "Sign in as Alice?": the old device is told, and the new device stored no profile |
| A code of the wrong role | 6.1, 7 | a new device scans another new device's code, and an old device another old device's: `sameRole`, and both codes stay on their screens |
| An expired code | 6.8, 7 | both devices' codes renew after two minutes; a scan of the old code gets no answer within ten seconds, in flow B and in flow A, and the device that showed it goes on showing its new one |
| No camera: import the key | 6.13, 6.15 | a new computer offers "Import my key instead", not a scan; the key signs it in and links nothing: the old device has no request to review, and the new one offers "Signed in on another device?" and Link this device on Linked devices (#484), no emoji comparison |
| Join, flow A | 6.7, 6.15 | the new device signs in with the key; "Signed in on another device?" → Link this device shows its code; the old device scans it, its approval says `join`; after Link both say linked, with no "Sign in as …?" and no emoji for either user; each lists the other; neither the key nor the code is in a log |
| Join, flow B | 6.7, 6.15 | as above, from Linked devices → Link this device; the new device scans the old device's code (`scanJoinCode`) and shows three pictures, the old device three rows for a `join`; the right row links both |
| A third device | 6.7, 6.15 | the laptop joins by flow A; then a third computer signs in with the key and joins by flow B through the laptop, while the first device, linked too, answers MDK's request by itself. When it answers first three times the session ends `answeredElsewhere` on the third device and the user tries again (at most three sessions); then all three list the two others, and no key or code of any session is in a log |

Found by these scenarios:

- **A bug, fixed:** a new computer showed its first code before it knew its own system, so the old device was told an
  empty platform (S1). `LinkThisDevice` now shows the code once the system is known (`LinkThisDevice.test.tsx`).
- **The joins (#485).** A device in no session may present a request that MDK answered by itself, as a sign-in to review
  (the first device, when the third joins through the laptop), and a device that signed in with the key but is not linked
  may be shown the earlier request of a device that joined before it, which puts "Signed in on another device?" behind it.
  Both depend on timing, so the scenarios check and close such a sheet whenever it shows (no Link, no emoji), with
  Playwright's `addLocatorHandler` on the first device. See 6.15 of the protocol.
- Chromium's clipboard lost the key copied in Settings → Account with three pages open, so these scenarios read it with
  the command Copy calls (`reveal_nsec`). Once, at load ~90, that call got no answer for the rest of the test after flow A
  had linked; it did not come back in the next runs. The read now fails in two minutes.

Runs for #485 on 11 December 2026 (load 10 to 50): the whole file once (8 passed; flow A and flow B with the key failed on
the summary of what came over, which #424 opens after "Open my chats", and the old device's wrong-role scan on the state
the Welcome's code left; both scenarios now expect them), then those three again (3 passed), and the third device three
times in a row (3 passed, 14 to 18 s each). `devices.spec.ts` had stopped before its link: a new account's first row is
"Note to self", so Bob now opens Alice's invitation by name (passed, 53 s).

Runs on the shared Mac (load 60 to 90): the whole file once (4 passed; flow A on the bug above, flow B and the import on
the clipboard, the declined approval on an account's setup of over five minutes), then the four again (3 passed, flow A on
the hang above), then flow A alone (passed, 27 s). On a quiet machine a scenario takes 10 to 30 s, the expired code
two and a half minutes.

## Not shown this way

| What | Why |
| --- | --- |
| Media: photos, files, video, avatars | The app's own URL schemes (`avatar:`, `attachment:`) are not served to Chromium, a call with bytes in it (an upload) is refused by the bridge, and there is no local Blossom server: with `PEOPLES_CHAT_RELAY` the app turns its media servers off (#922). |
| Voice messages | A recording is an upload to a media server, as above; and Chromium's microphone is not the app's. |
| The poll composer | It is under the composer's +, which is offered only where the group takes media, as in White Noise (`ComposerBar.swift`); without a media server no group does. `polls.spec.ts` sends the poll with the command the composer's Send calls (`create_poll`); voting and the results are on the screens. |
| Stickers and custom emoji | They are pictures from a media server (`sticker:`), as above. Plain emoji are covered. |
| Forward | Not in the app yet (#915). |
| Push and the system's notifications | No push server (#909); notifications are the operating system's, outside the web view. |
| A camera scanning a code (linking) | The apps are computers, which have no camera in this app. `linking.spec.ts` hands the code the other screen draws to the command the camera hands it to; see [below](#linking-by-code-1020). |
| Phone-only features | This runs the desktop app: on-screen keyboard, Android back, share sheets, app badge. The phone width is covered as a layout (`chats.spec.ts`). |
| What only the app's window has | Its focus (`appFocusChanged` never comes), menus, the clipboard as the app sees it, deep links. |

## Seen by the scenarios

- After accepting a direct chat, the invitee's app calls the inviter "Unknown user" until the inviter's first message
  brings their profile.
- Two messages in the same second came out of order: the chat list's preview kept the older one, and once (run 1 of #923's
  last series) the sender's own timeline put the newer above both older messages and the other app's unread count did not
  grow. Fixed in #970 (see "Bugs found"); `send` in `steps.ts` no longer waits for a new second.
- A declined invitation is a leave: the decline publishes the invitee's leave, and the inviter's app commits it by itself
  (MDK's auto-committer, for any member but an admin), so the inviter's app counts the invitee no longer (#972).
- A group's member count has the account itself in it: alone in a group, the header says "1 member".
- A direct chat whose every message came from somebody now blocked says "No messages yet" in the list, not "You blocked
  this user", as White Noise's `ChatRow.previewPresentation` does.
- A request to link a device opens its sheet on the other device by itself, wherever that app is.
- On a machine busy with other work an app's start and an account's setup can take minutes: those two waits are five
  minutes (`START_TIMEOUT_MS`), every other wait two.

## Runs (#923)

On a shared Mac with other agents' builds and tests, load average 25 to 240 (60 to 240 during each of #923's runs of the
whole set). All 20 scenarios, one worker:

| Run | Result | Time |
| --- | --- | --- |
| Whole set, before the fixes of #923 | 9 passed, 11 failed (wrong expectations, one app bug, setup over two minutes at load ~190) | 32.2 min |
| The 10 failed, after the fixes | 9 passed (11 to 66 s each); the linked devices failed on the laptop's "Unknown user", fixed after | 5.5 min |
| `requests.spec.ts` and `devices.spec.ts`, after the last fixes | 3 passed (14 s to 3.3 min, at load ~160) | 5.7 min |
| Whole set again, three times in a row | stopped in the first: at load 240 an account's setup took over five minutes, and one scenario 13 min | — |
| Whole set, three times in a row (second try, 2026-12-02 19:46) | stopped in the first after 5 scenarios: 2 passed (23 and 33 s); 2 failed on an app's start of over five minutes at load 115 to 205 (one of them 10.1 min); `chats.spec.ts` failed on two messages of one second out of order, fixed in the scenarios after (see "Bugs found") | 23 min for 5 |

Not yet shown: three passes of the whole set in a row. On a quiet machine a scenario takes 10 to 70 seconds, so the
whole set should take about 10 minutes; run `npm run test:e2e` three times when the machine is not shared.

## Bugs found

| Bug | What was done |
| --- | --- |
| A disappearing-message timer that another member set reached the timeline but not the open conversation's header (nor its group details): the group was read again only on `groupStateUpdated`, which MDK does not send for a received commit. | Fixed: the open group is read again when the conversation's epoch moves (`useGroupRecovery.ts`), with a unit test (`useGroupRecovery.test.tsx`). |
| Two apps could not run side by side: the second launch was handed to the first by the single-instance plugin and ended. | Fixed in the harness (#922's): no single instance for an app the tests drive (`desktop/shell.rs`), tested in `src/e2e.test.ts`. |
| macOS slowed the hidden apps down (App Nap) until each call took seconds. | Fixed in the harness: the apps start with `-NSAppSleepDisabled YES`, and their web view is never throttled (`e2e.rs`), both tested. |
| On a busy machine an app answered no call for minutes (#1074): a sign-up stayed at "Finishing setup…" for five minutes in a nightly run; in this task's runs a search for a person got no answer for two minutes, and an app's host page did not come back after the front end loaded. The app's process was idle meanwhile (its `sample`, in the stall file): the hidden window's web view process had stopped. `-NSAppSleepDisabled` reaches only the app's process, and `inactiveSchedulingPolicy` (the throttling above) only keeps the page from being suspended: macOS still put the process of a page nobody sees into App Nap, and WebKit slowed its timers more and more. | Fixed in the harness: a driven app turns off WebKit's page-visibility-based process suppression and its hidden-page timer throttling for its window (`e2e::keep_awake`), each only where this WebKit has the setting, and logs each. Tested in `src/e2e.test.ts`; the hub now logs stalls and samples the app (above). |
| Two messages sent in the same second could come out of order: the chat list's preview kept the older one; once the sender's timeline showed the newer above both older ones, and the other app's unread count stayed at 1 (`chats.spec.ts`). | Fixed in #970: message times are whole seconds, and MDK orders the messages of one second by their event id. An account's sends to a group now never share a second (`messages/order.rs`, see [messages.md](messages.md)), tested in `order_tests.rs` and `messages_sent_at_once_keep_their_order_on_both_sides`. `chats.spec.ts` sends two at once and checks their order in both apps. |
| A newly linked device called the other person of a direct chat it brought "Unknown user" in its list, though their profile was on the relay: the link brings the chat, not the profile, and nothing asked for it. | Fixed (#971): the chat list fetches the profile of a direct chat's other person whom MDK cannot name, with White Noise's cooldown for one not found (`peerProfiles.ts`, tested in `peerProfiles.test.ts` and `ChatList.test.tsx`); `devices.spec.ts` asks for the name on the laptop. |
| For the foreman: a declined group invitation leaves the invitee in the inviter's member list. | Not a bug in the count (#972): the decline is a leave that the inviter's app commits, and `requests.spec.ts` now sees the header go from 2 members to 1 and the details list Alice alone. The details now also read the group again on `groupStateUpdated`, as White Noise's do. |
| A group's details named a member by their key where the timeline had their name (`groups-7-timer-bob.png`): MDK's group snapshot can have no name where the timeline's identities have one (they read the directory differently). | Fixed (#972): the details look the member up as White Noise's `GroupMemberDetailsPresentation.displayName` does (this device's profile, then once from the relays, then the key); `groups.spec.ts` checks Bob sees Alice by name. |

## Not covered

Besides the table above:

- **The app's web view itself.** The front end runs in Chromium, not in WKWebView or WebView2: a difference in how they
  render is not seen. `npm run test:browser` and the smoke open of packages cover other parts of that.
- **Windows and Linux.** Written for them (process groups aside on Windows), run on macOS only. On Linux WebKitGTK needs a
  display even for the hidden window: `xvfb-run`.
- **A relay of other software.** Swapping in `nostr-rs-relay` or `strfry` is a change of `Relay.start` in
  `tests/e2e/harness/processes.ts`; neither is installed here.
