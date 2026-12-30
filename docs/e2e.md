# End-to-end tests

Two complete apps on this machine: each its own process of the real core (`marmot-app`, its own data and keys) with
the real front end in a browser page, talking to each other through a relay that the test starts. Nothing is
published: the relay is on 127.0.0.1 and the apps refuse to start with any other.

```sh
npm run test:e2e                          # build what is needed, then every scenario, headless
npm run test:e2e -- --repeat-each 5       # each scenario five times in a row
npm run test:e2e -- -g "a group"          # one scenario
```

`npm run verify` does not run them. For CI see [release/README.md](release/README.md#end-to-end-tests).

## How it works

```
Chromium page (Playwright)                       a dev host (one for each person)
  the front end, dist/          ── WebSocket ──▶   the core: its commands by name, its events,
  src/backend/host.ts           ◀──────────────    its subscriptions' messages
                                                              │
                                 relay (ws://127.0.0.1:<free port>) ◀──── MDK
```

- **An app is a dev host** (`core/crates/devhost`, [core-split/dev-host.md](core-split/dev-host.md)): the core in a
  program of its own, without the app's window. It calls the same functions with the same arguments as the app's Tauri
  commands, since both are made from the core's tables. Each person gets a process of their own, started with
  `--relay <the test's relay>`: its one world is that person alone (the scenario `alone`), on the test's relay and not
  on a relay of its own. A dev host refuses a relay that is not on this machine.
- **Why not the app itself.** Playwright cannot drive WKWebView, and `tauri-driver` has no macOS support. Until
  2026-12-30 the scenarios drove the whole app through a bridge in its hidden web view (the cargo feature `e2e`). That
  needed a build of the whole app, and tested of Tauri only what `pc-tauri` generates from the tables the dev host
  uses. What the bridge showed and a dev host cannot is tested where it is: a page in a real web view calls, subscribes
  over a real channel and listens (`core/crates/tauri/tests/web_view.rs`), and the packaged app's own page gets a
  subscription's message over a channel and an event under its name in the smoke open (`src-tauri/src/smoke.rs`),
  which a release build never had.
- **The front end** is `dist/`, built as for a release and served by `vite preview`. Each person's page names its dev
  host in its address (`?host=<port>&scenario=alone`), so the front end uses `src/backend/host.ts`, where a call is a
  frame on a WebSocket.
- **The relay** is the tests' relay (`core/crates/testkit/examples/relay.rs`): rust-nostr's `nostr-relay-builder` 0.44.1 in a process
  of its own, the relay MDK's and our Rust two-client tests use (`core/crates/testkit/src/two_clients/relay.rs`). It filters no kind,
  so it takes all that Marmot publishes (key packages, gift-wrapped welcomes, group events, relay lists); it keeps events
  in memory, allows 1,000 events a minute, publishes its filter limit, and ends with the test.
- **Each test** gets a relay and two apps, `alice` and `bob` (`tests/e2e/fixtures.ts`; `carol` for a test that asks),
  each with a Chromium context of its own, and stops them all at its end, also when it fails. The apps' data goes into
  temporary folders that are deleted.
- **Every app is a Mac**, on every system the tests run on: a dev host's world is the device its page's address says,
  and a Mac when it says nothing.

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
- `steps.ts` has what scenarios share. `command(person, "name", args)` calls a command by the name the core has it
  under, over the page's socket to its dev host, as the front end's own calls go; use it to read state no screen shows
  (`timeline_messages`, `message_reactions`), or for what the app has no screen for yet. `scopeOf(person)` is the
  account scope the screens opened.
- An account can be invited once its key package is on the relay: `waitUntilReachable`.
- Each test's logs are in `.factory/e2e/<test>/`: `relay.log`, and for each app `<name>.log`, what its dev host wrote,
  and `<name>-console.log`, what the front end logged. After a failure also `<name>.png` and `<name>.yml`, what each
  page showed.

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
  camera hands it to: `scan_link_code` on the old device (flow A), `scan_source_link_code` on the new one (flow B), as
  the page calls it (`command` in `steps.ts`). The other device's steps, the approval, the rows, "Sign in as …?" and the endings are on the screens. A code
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
| Media: photos, files, video | Not written yet. Until 2026-12-30 the bridge refused a call with bytes in it and the apps had no media server. A dev host has a media server of its own on this machine for what is sent in a chat, and serves `attachment:` to the page, so nothing known stands in the way; it is not tried. |
| Pictures of people and groups | MDK takes a profile's and a group's picture only over HTTPS, and a dev host's media server is plain HTTP on this machine. A sign-up with a picture goes on without it. |
| Voice messages | A recording is an upload, as above; and Chromium's microphone would be a fake one (`--use-fake-device-for-media-stream`), which no scenario sets up. |
| The poll composer | It is under the composer's +, which is offered only where the group takes media, as in White Noise (`ComposerBar.swift`). `polls.spec.ts` was written when no group did, and sends the poll with the command the composer's Send calls (`create_poll`); voting and the results are on the screens. |
| Stickers and custom emoji | They are pictures from a media server (`sticker:`): not written, as the media above. Plain emoji are covered. |
| Forward | Not in the app yet (#915). |
| Push and the system's notifications | No push server (#909); notifications are the operating system's, outside the page. |
| A camera scanning a code (linking) | The apps are computers, which have no camera in this app. `linking.spec.ts` hands the code the other screen draws to the command the camera hands it to; see [below](#linking-by-code-1020). |
| Phone-only features | The page is a desktop browser's: on-screen keyboard, Android back, share sheets, app badge. The phone width is covered as a layout (`chats.spec.ts`). |
| What only the app's window has | Its focus (`appFocusChanged` never comes), menus, the clipboard as the app sees it, deep links, a second launch handed to the first. A dev host has no window. |

## Seen by the scenarios

- After accepting a direct chat, the invitee's app calls the inviter "Unknown user" until the inviter's first message
  brings their profile.
- A group's member can stay without a name in another member's timeline, under a made-up one ("Sunny Porcupine"): the
  first message of somebody has MDK ask the relay for their profile among five events with a limit of four, and nothing
  asks again (#742). In one run of five Carol had no name for Bob. `groups.spec.ts` checks his name after Carol opened
  the group's details, which look the members up.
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
| Two apps could not run side by side: the second launch was handed to the first by the single-instance plugin and ended. | Was fixed in the bridge's harness (no single instance for a driven app). Gone with the bridge on 2026-12-30: the app is always a single instance again (`desktop/shell.rs`), and a dev host is not the app. |
| macOS slowed the hidden apps down (App Nap) until each call took seconds. | Was fixed in the bridge's harness. Gone with the bridge: no scenario has a hidden web view now. |
| On a busy machine an app answered no call for minutes (#1074): a sign-up stayed at "Finishing setup…" for five minutes in a nightly run; in this task's runs a search for a person got no answer for two minutes, and an app's host page did not come back after the front end loaded. The app's process was idle meanwhile (its `sample`, in the stall file): the hidden window's web view process had stopped. `-NSAppSleepDisabled` reaches only the app's process, and `inactiveSchedulingPolicy` (the throttling above) only keeps the page from being suspended: macOS still put the process of a page nobody sees into App Nap, and WebKit slowed its timers more and more. | Was fixed in the bridge's harness (`e2e::keep_awake`). Gone with the bridge: the cause was the hidden window's web view process, and a dev host has none. |
| Two messages sent in the same second could come out of order: the chat list's preview kept the older one; once the sender's timeline showed the newer above both older ones, and the other app's unread count stayed at 1 (`chats.spec.ts`). | Fixed in #970: message times are whole seconds, and MDK orders the messages of one second by their event id. An account's sends to a group now never share a second (`messages/order.rs`, see [messages.md](messages.md)), tested in `order_tests.rs` and `messages_sent_at_once_keep_their_order_on_both_sides`. `chats.spec.ts` sends two at once and checks their order in both apps. |
| A newly linked device called the other person of a direct chat it brought "Unknown user" in its list, though their profile was on the relay: the link brings the chat, not the profile, and nothing asked for it. | Fixed (#971): the chat list fetches the profile of a direct chat's other person whom MDK cannot name, with White Noise's cooldown for one not found (`peerProfiles.ts`, tested in `peerProfiles.test.ts` and `ChatList.test.tsx`); `devices.spec.ts` asks for the name on the laptop. |
| For the foreman: a declined group invitation leaves the invitee in the inviter's member list. | Not a bug in the count (#972): the decline is a leave that the inviter's app commits, and `requests.spec.ts` now sees the header go from 2 people to 1 person and the details list Alice alone. The details now also read the group again on `groupStateUpdated`, as White Noise's do. |
| A group's details named a member by their key where the timeline had their name (`groups-7-timer-bob.png`): MDK's group snapshot can have no name where the timeline's identities have one (they read the directory differently). | Fixed (#972): the details look the member up as White Noise's `GroupMemberDetailsPresentation.displayName` does (this device's profile, then once from the relays, then the key); `groups.spec.ts` checks Bob sees Alice by name. |

## Not covered

Besides the table above:

- **The app's web view itself.** The front end runs in Chromium, not in WKWebView or WebView2: a difference in how they
  render is not seen. `npm run test:browser` and the smoke open of packages cover other parts of that.
- **Windows and Linux.** Written for them (process groups aside on Windows), run on macOS only. A dev host needs no
  display, so Linux needs none either; that is not tried.
- **A relay of other software.** Swapping in `nostr-rs-relay` or `strfry` is a change of `Relay.start` in
  `tests/e2e/harness/processes.ts`; neither is installed here.
