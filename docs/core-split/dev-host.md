# The dev host

Part of the [core library spec](README.md). The dev host is the real core in a program of its own, which a page in a
plain browser talks to. It replaces `src/backend/fake/` for `npm run dev` and for the browser tests. Phase 3 builds it.

## Why

The fake is 12,794 lines of TypeScript in 61 files that act as the back end would. It has its own chat-list window, its
own call rules ("as `Machine::accept`"), its own radio fit rule and its own copies of Rust's numbers. Every browser test
and every screenshot shows what the fake does, not what the app does. Once rules move from TypeScript into the core
(phase 4), each would have to be written a second time in the fake. With the dev host there is one implementation, and
the browser tests test it.

## What uses what

| What runs | Today | After phase 3 |
| --- | --- | --- |
| The app | Rust through Tauri (`src/backend/tauri.ts`) | The same |
| `npm run dev` in a browser | The fake, set by the page's address (`src/backend/fake/fromUrl.ts`) | The dev host (`src/backend/host.ts`) |
| Browser tests of the whole app (`tests/browser/*.spec.ts` that open `/`) | The fake, and `window.fake` to steer it | The dev host, and `window.host` to steer it |
| Browser tests of one component (the 32 pages such as `tests/browser/gallery/index.html`) | The fake or a feature's `fixtures.ts` | The stub and recorded fixtures: no back end runs |
| Unit tests (Vitest; 167 of the 261 test files import the fake) | `createFakeBackend()` | The stub and recorded fixtures, area by area in phase 4 |
| End-to-end tests (`tests/e2e/`) | Two real apps, each driven through its hidden web view and a hub | Done (P3.8, P3.9): a dev host process per person and the tests' relay in a process of its own ([e2e.md](../e2e.md)). The bridge is gone |

## The program

`core/crates/devhost/`: the crate `pc-devhost`, a library and a program.

```
Chromium page                         pc-devhost (one process)
  the front end                         ┌──────────────────────────────────────────────┐
  src/backend/host.ts  ── WebSocket ──▶ │ world 7f3a…                                   │
                       ◀── WebSocket ── │   Core (pc-domain), with a fake for each port │
  <img src="http://127.0.0.1:…/…">  ──▶ │   the other people: a Core each               │
                                        │   a relay (nostr-relay-builder), in memory    │
                                        │   mock radios (fake-radio)                    │
                                        │   a data folder under the system's temp       │
                                        ├──────────────────────────────────────────────┤
                                        │ world 91c2…   (another page, another test)    │
                                        └──────────────────────────────────────────────┘
```

- It calls the core through the command table, as `pc-tauri` does ([README.md](README.md#44-the-door)). It has no
  Tauri and no web view.
- It listens on 127.0.0.1 only, on the port it is given or a free one, which it prints. It answers only a request
  that names this machine (`Host`) and, from a page, a page of this machine (`Origin`): a page of another site cannot
  reach it through the browser.
- It ends at Ctrl-C. Started with `--until-input-closes`, as `npm run dev:host` and the tests start it, it also ends
  when its standard input closes, which is when the program that started it goes away. It then leaves no folder.
- It links MDK with `test-support`, as the Rust tests do: no memory locking and no full sync on each commit.
- It is built with a profile of its own, `host` (since P3.3d): the workspace's crates as in a debug build, MDK and every
  other dependency optimized. And its SQLite does not count its memory (`sqlite.rs`), which takes one lock for the whole
  process at every allocation: the cores of worlds that start at the same time waited for each other there. Both are
  from spike S2. The app is not changed: it has one core.
- It never publishes: a world's cores are configured with the world's relay and no other. From P3.2 it also refuses
  a relay that is not on this machine when the page adds one in the settings, as the end-to-end bridge does today.
- It is not in any release. The program and its server are behind the crate's feature `host`, which a plain build of
  the workspace, as a release is, does not turn on (`src-tauri/tests/build_features.rs`). The crate is not a
  dependency of the shell. And `packaging/package.ts`, which looks for the end-to-end bridge in every package's
  program, looks for the dev host too.

## Worlds

A world is everything one page talks to: one person's core with its accounts, the other people, their relay, their
media server, their radios, and the fakes of the platform. Worlds share nothing, so tests run side by side.

| Step | How |
| --- | --- |
| Make | `PUT /worlds/<id>` with `{ scenario }` (and `options` from P3.2, and `slot` from P3.3b: Snapshots, below) answers `{ id, me, people }`, the page's own person and the others, each with a name and, once they have an account, its ids: 201 when it made the world, 200 when the world was there, 409 when it is there as another scenario. Who makes the world chooses its id, 16 to 64 letters, digits and hyphens: the page then knows where its pictures are before the world is. The id is the world's only secret |
| Use | `ws://127.0.0.1:<port>/worlds/<id>`, one socket per page. A page that loads again opens a new socket; the dev host then calls `Core::page_replaced`, as the app does when its web view loads a page |
| Pictures | `http://127.0.0.1:<port>/worlds/<id>/avatar/…`, `/sticker/…`, `/attachment/…` answer what the three URI schemes answer in the app |
| End | `DELETE /worlds/<id>`, or 30 s after its last socket closed, or when the program ends. Its folders are removed |

A test's fixture makes the world and gives the page its address, `/?host=<port>&world=<id>`. A page whose address
names no world (`npm run dev:host`) chooses an id and puts it in its address, so that loading the page again is the
same world's page. It is not kept in the web view's storage, which is for looks only (guard G6).

**Snapshots** (since P3.3b; `snapshot.rs`). Making an account derives keys and writes encrypted databases; making a
chat between two people runs MLS over the relay. That is too slow to do for each of 819 tests in 4 projects: `default`
takes about 15 seconds to build. So a scenario is built once, then frozen: the data and cache folders of its cores,
their development secrets, the relay's events and what the media server keeps. A world of that scenario starts from a
copy: `default`, with four cores, in about a third of a second in a debug build on a developer's Mac. Spike S2 measured
this before; its pass mark is a world ready within 300 ms on a CI runner.

What a core keeps names its relay's address inside what is signed and encrypted (the accounts' relay lists, the groups'
relays, the key packages), so a world from a snapshot has its relay, and its media server, on the snapshot's ports, and
a snapshot has one world at a time. Who needs worlds side by side asks with a **slot**, a number: `PUT /worlds/<id>`
with `{ scenario, options, slot }`. Each scenario has a snapshot for each slot, built when the slot first asks for it.
A slot's next world ends the one before it. Between its worlds a snapshot holds its ports itself, so that nothing else
is given them. The tests' fixture has slots for each worker of the run, one for each world a test has at the same time.
Without a slot a world is built anew, as for a page that names no world (`npm run dev:host`).

A snapshot is built on a Mac whose build has no updater, and the device of the world, with the options of its page's
address, starts on what that one kept. An updater's check at launch would otherwise be in the snapshot, and no world
from it would check at its own launch. Whatever else an app keeps from having been started once is in a world from a
snapshot too: such a world's device is not a new install, even in `new`.

**The same every time.** Each person of a scenario has a fixed key, name and picture, so ids, colours and the order of
rows are the same in every run and on every machine. Times are not: MDK reads the system's clock (spike S3).

## The wire

JSON over the WebSocket. It carries what Tauri's IPC carries, so `src/backend/host.ts` is as thin as
`src/backend/tauri.ts`.

| From | Frame | Meaning |
| --- | --- | --- |
| page | `{ "id": 12, "command": "send_text", "args": { … } }` | A command, by the name and arguments that the functions of `bindings.ts` give Tauri's `invoke` |
| host | `{ "id": 12, "ok": … }` or `{ "id": 12, "error": … }` | Its answer: the value, or what `invoke` rejects with in the app. That is the command's error object, or a sentence when the call never reached a command (no such command, a bad argument), and then the bindings throw as they do in the app |
| host | `{ "event": "accountsChanged", "payload": … }` | An event |
| host | `{ "channel": "c3", "message": … }` | A subscription's message. The page made the id `c3` and gave it as the command's channel argument |
| page | `{ "control": "receiveMessage", "args": … }` | A test's control (below), from P3.4. Answered like a command |

`src/backend/host.ts` implements `Backend`: `commands` is the generated object of `bindings.ts` itself, which is given
the `invoke` it calls, so no command's name or argument is written a second time. `listen` and `channel` keep handlers
by name and id, the three address builders point at the world's HTTP paths. `create.ts` picks it outside the app when
the page's address or the build names a dev host. It has no rule about any area.

## Scenarios

`core/crates/devhost/src/host/scenarios/`, one file each, in Rust: a function that takes an empty world and uses the core's
own commands to fill it. A scenario replaces a state of the fake that a page's address asks for today.

| Address today | Scenario | What it has |
| --- | --- | --- |
| `/` | `default` (since P3.3a) | Ava's account, with the chats the fake starts with, each brought to its state by her and by Ana, Ben and Carla: "Weekend trip" pinned, Ana with two unread, "Book club" with three unread and one that names her, Ben with a draft, "Neighbours" muted, an invitation to "Choir", "Old flat" archived, "Running group" left. Her device has a second profile, Bo Marsh's, with nothing in it, so that there is one to switch to. A device that has remembered no profile opens the first the core lists, and the core lists them by key: the scenario gives Ava's name to that one. The fake has five accounts with those chats each |
| `/?new` | `new` | A new install: no account, and no chats in those that are made. Ana has an account on the world's relay, to start a chat with |
| `/?call=incoming`, `answered`, `failed` | `call-incoming`, `call-answered`, `call-failed` (since P3.3c) | The state of `default`, and a call that begins when the page follows its calls, as the fake's does: Ana's app calls Ava; or Ava's app calls Ana, whose app takes it after a second; or the same and a second after they are connected the connection is lost. Nobody presses Call. The three start from the snapshot of `default`: a scenario is a state, which a snapshot keeps, and for some a part that is played in each world. The fake's address also takes `video`, `incoming-video`, `group`, `group-joinable` and `group-full`: those have no scenario yet |
| `/?link=<link>` | an option of any scenario (since P3.2e) | The app was opened with that link, which the page takes once (`Platform`); with `new`, before there is a profile |
| `/?wall` | an option, once the wall has a back end | The wall is on |

Those are all the worlds the fake's address can ask for (`src/backend/fake/fromUrl.ts`); its other parameters set the
platform (below) or hold, refuse and fail a command (Controls). Most tests reach their state another way: 114 of the
138 test files load a page of their own, which fills a fake itself (several accounts, a setup that stands at a step, a
signer that waits). [browser-tests.md](browser-tests.md) lists those states (P3.3e), and says which becomes a scenario,
which a control, and which a fixture of the stub.

A scenario's name and options go in the page's address (`/?scenario=call-incoming&phone`), and the test's fixture makes
the world before the page loads.

## The other people

Ana, Ben and the others are cores in the same world, without a page. The test steers them with controls. They do what
a person's app would do, through the same commands, so what the page shows is what a real peer causes.

Since P3.4b: `POST /worlds/<id>/as/<name>` with `{ "command", "args", "chat" }` is that command of that person's core
(`server/controls.rs`), by the name the core has it under and with the arguments the front end's function gives it.
It is called in the person's own scope unless the arguments name one. `chat` names one of the person's chats by the
title their own list has it under, a group's name or in a chat of two the other person's, and becomes the argument
`groupIdHex`; a chat that is still on its way to the person is waited for, ten seconds. The answer is `{ "ok" }` or
`{ "error" }` with what the command answered or refused with, as on a page's socket. The page's own person is not
steered here: the page calls its commands itself (`window.host.commands`).

In a test this is `world.as("Ana")` of the fixture (`tests/host/fixtures.ts`): `.command(name, args, chat)`, and
`.say(chat, text)` for the commonest. What else people do (delete, vote, react, leave, report) is a line over
`command` each, added with the first test that needs it.

## Controls

Today's tests steer the fake through `window.fake`. The count is about how often the browser tests name each.

| Today | Uses | Tomorrow | Where it is done |
| --- | --- | --- | --- |
| `fake.calls` (which commands were called, with what) | 78 | `host.calls` (since P3.4a) | `intercept.ts`, in the page |
| `fake.commands.<name>(…)` | 19 | `host.commands.<name>(…)` | the same commands |
| `fake.hold(name)`, `fail(name, code)`, `refuse(name)`; `/?hold=`, `/?fail=`, `/?refuse=` | 17, 17, 1 | the same names (since P3.4a); `gate(name)` lets go of what the address holds (P4.14b) | `intercept.ts` |
| `fake.commands.<name> = …`: a test puts its own function in a command's place | 7 files | `host.answer(name, what)`: the next calls answer what the test gives, or what its function makes of the call and of the core's own command (since P3.4a) | `intercept.ts` |
| `fake.receiveEvent`, `fake.emit` | 21, 6 | `host.emit` for a platform's event; for the rest, the cause instead | a fake port raises it |
| `fake.receiveMessage`, `removeMessage`, `receivePollVote`, `receiveReport`, `expireMessages` | 8, 4, 3, 1, 1 | `world.as("Ana").say(…)` (since P3.4b), `.delete(…)`, `.vote(…)`, `.report(…)`, in the test and not in the page | the other person's core |
| `fake.setMemberStatus`, `setGroupLifecycle`, `setGroupAdmins`, `commitLeave` | 6, 3, 2, 1 | `world.as("Ana").leave(…)`, `.promote(…)`, `.endGroup(…)` | the other person's core |
| `fake.setDevices`, `hearUnlink` | 5, 3 | `host.devices.link(…)`, `.unlink(…)`: a second core of the same account | a core in the world |
| `fake.holdDownloads`, `holdOutgoing`, `holdInstalls`, `failNextSend`, `failNextOutgoing`, `setAttachment` | 8, 3, 1, 6, 1, 3 | `host.network.hold(what)`, `.failNext(what)` | the fake of the port `Fetch` and the world's relay |
| `fake.setRuntimePhase`, `setRecoveryStatus`, `setRelayStatus`, `setBlockedUsers` | 3, 2, 1, 2 | a scenario, or the cause (`host.relay.stop()`, `host.as("me").block(…)`) | |
| `fake.updates`, `photosPicker` | 2, 2 | `host.platform.updater`, `.picker` | the fakes of those ports |

`src/backend/testing/intercept.ts` wraps any `Backend`: it records each call, and can hold, refuse or fail a command by
name, or answer it with what the test gives, before it leaves the page. It knows nothing of any area, and works over the
dev host and the stub alike. Over the dev host it is `window.host` in the page, as the fake is `window.fake`
(`create.ts`). `hold`, `refuse` and `fail` in a page's address are the page's own: the dev host is not sent them, so a
page that is loaded again with another of them is the same world's page.

Where a control set a state directly that a real peer cannot cause on demand ("the runtime is busy now"), the test
either holds or fails the command with `intercept.ts`, which is what the screen reacts to, or moves to a Rust test.

## The platform

A world is made with options, which set the double of each port. This replaces the part of the fake that plays a phone
or a computer.

The options are the other parameters of the page's address, in the words today's fake reads
(`src/backend/fake/fromUrl.ts`). The page sends them as they are (`/?phone=android` is `{ "phone": "android" }`), and
the dev host reads them (`core/crates/devhost/src/host/platform/`). So an address means the same world with either
back end, and the page has no rule about devices. An option the dev host does not have, or a value it does not know,
is refused by name and no world is made: the page would otherwise show another device than its address says. A world
that is asked for again with other options is refused too.

| Address | The double of | Since |
| --- | --- | --- |
| `/?phone`, `/?phone=android` | `Platform`, `OwnerAuth`; no `DesktopShell` | P3.2a |
| `/?computer=linux`, `windows`; a Mac at first | `Platform`, `OwnerAuth`, `DesktopShell`, with the user's Downloads and Documents in the world's folder | P3.2a |
| `/?phone&notifications=denied`, `granted`; at first nobody was asked, and the owner allows when they are | `Notifier`, `PermissionAsker`: one double, since a phone has one answer. It keeps what it is given to show, with what waits for its delay apart from what is in the list | P3.2b |
| every world | no internet: what the core fetches from addresses other people chose (who a Nostr address names, GIFs, the pages that links are previewed from) fails as on a machine without a network, and a remote signer is offered the world's relay. A world has one domain of its own for Nostr addresses, `example.com`, which the dev host answers for: an address there names whoever's profile on the world's relay says it is theirs, and everybody of a scenario has one (`ana@example.com`). Not what MDK fetches itself: the picture a profile names (below) | P3.2d |
| every world | a media server (`media_server.rs`): the part of Blossom that MDK uses, in the dev host's process on a port of its own, keeping what it is given in memory. What is sent in a chat goes there encrypted, and the other people of the world get it from there. It answers no page, and only by this machine's own name | P3.2g |
| every world on a phone; `/?phone&photos=limited`, `denied`; `/?phone&save=denied`, `failed` | `Picker` (`picker.rs`): a phone's photo picker, photo library and share sheet. Nobody is there to choose or to answer, so each answers at once: the picker with a photo and a film, the library with its newest 24 (every fifth a film; with `limited` every fourth alone, with `denied` none), the share sheet as one whose owner chose where it went, and the library takes a picture to keep unless `save` says its owner refused or it failed. The page offers the library and the picker only in a web view with a touch screen (`useAttachments.tsx`), which the address does not say: a browser test turns touch on, and a person the browser's device toolbar | P3.2j |
| every world on a computer; `/?dialog=long-video` | `Picker` (`picker.rs`): the open panel, and on a Mac the Photos picker. Nobody is there to choose, so each closes at once with the files of the world's user, which are real and small: a picture and a film for "Photos and videos", a PDF for "Files"; with `long-video` one film of 120 MB and nothing else. A computer always has its panel, so `/?dialog` says what every world on a computer is, and the + of such a world never opens the browser's file field: a test gives the page a file of its own through that field, or by a drop or a paste | P3.2i |
| every world on a computer | `DesktopShell`'s panels (`shell.rs`), whose user agrees at once: the save panel saves under the name it offers in the folder it opens in, and the folder panel gives `Documents/Chats` of the world's user, as the fake's does. So a key's protected copy is saved to the user's Documents, and with "Always ask where to save" a file goes where downloads go | P3.2k |
| every world | the clipboard (`clipboard.rs`): `SecretCopies`, and on a Mac and an iPhone `Pasteboard`, which counts its changes. It is in memory, one for each device: a key that is copied in a world is not on the clipboard of the computer the dev host runs on, and can be pasted nowhere. A computer's core takes the key off after two minutes, a phone's double does that itself | P3.2k |
| every world on a phone | `PhoneCallScreen` (`call_screen.rs`): the phone's own call screen. It takes every call it is told of, and nobody presses its buttons; asked for the loudspeaker it says where the sound went, as the fake's phone does, so the page is told when it asks for it. Answering or ending a call there, Do Not Disturb and a headset are a test's controls (P3.4) | P3.2l |
| `/?phone=android` | `Background` (`background.rs`): the service that keeps the app connected while it is away. As the app's plugin has it: the choice is on until it is turned off, Android takes the start, and whether the app may notify is the phone's one answer about notifications. No service runs | P3.2l |
| `/?phone&pushBuild`, `=no-token`, `=token-fails`, `=no-play`, `=no-firebase`; without it the build has no push | `PushDevice`, with the phone's one answer about notifications. No push server is in a world: what a phone registers goes to the world's relay and stays there | P3.2c |
| `/?update=0.2.0`, `fail`; `/?updater=noKey` and the others; a phone never has one | `UpdateSource`. A version is found by every check, the fake's by one: a version that is published stays so. "Restart now" installs nothing, and the page stays where it is | P3.2e |
| `/?calls=none`; at first the build has an engine | `MediaEngine`: `pc-calls`' scripted one, on a network of the world's own, so that the people of a world reach each other's calls, no microphone is opened and nothing is heard. With `calls=none` it is `NoEngine`. A world's core never has the build's own engine, which is the real one whenever the dev host is built together with the app | P3.2f |
| `/?previews`; at first they are off, as on a new install | the device's setting, turned on when the world is made. A link is previewed from a page the dev host has (`reach.rs`): the four of the fake, with their pictures at `pictures.example`, where one whose name starts with `fail` does not load. Nothing is fetched; any other page fails as without a network, where the fake says there is nothing to show. The fake's Nostr event cards come with a scenario's relay (P3.3) | P3.2h |
| `/?diagnostics=ask`; at first somebody declined, as on the fake | the device's answer to the diagnostics question: the dev host declines it when the world is made, and with `diagnostics=ask` leaves it as a new install has it | P3.2h |
| every world | `RadioPorts` (`radio.rs`): `pc-meshcore`'s mock radios on a mock mesh of the world's own, plugged in where the fake has its radios. A computer has a MeshCore radio on a USB port and a serial adapter that is no radio; a phone finds two radios over Bluetooth, the nearer its own; an Android phone has its own on the cable too; a Mac has the USB devices and Bluetooth. None is paired: the page pairs one. Not `fake-radio`, which speaks the radio's protocol over TCP and is for the Rust tests of that | P3.2m |
| a radio that is paired at the start, a contact in range, a cable that is pulled | a scenario (P3.3) and a test's controls (P3.4) over the same mesh | |
| the lock, Touch ID | `OwnerAuth`: at first the owner is there and confirms | |
| going offline | `Network`, by the control `host.network.offline()` | |

**Pictures of people and groups are not in a world.** MDK uploads a group's picture, and fetches a profile's, only
over HTTPS at a public address, whatever its configuration says about this machine's own addresses; and the core takes
a profile picture's address only if it is such a one. Nothing on this machine is. So a world names no server for them:
setting a group's picture or one's own fails, as where the deployment names no server, and a new account goes on
without the picture of its key, as the app does when that upload fails. A scenario cannot give its people pictures
either (P3.3). And a profile on the world's relay that does name a picture, which only a test's own command can put
there, makes MDK fetch it from that address: the one thing a world's core gets from the internet without its user
naming a relay. Until MDK lets a host allow this machine's addresses for them too, as it does for what is sent in a
chat, the browser tests of these pictures cannot run against the dev host: an open question for P3.5.

The doubles are in `core/crates/devhost/src/host/platform/`. Where `pc-domain` has a scripted double of a port for its
own tests (`ports::<port>::testing::Scripted`, behind its feature `test-support`), the dev host gives the core that
one, with the options' answers. A world's core is built as the app builds its own (`src-tauri/src/launch.rs`): the
same folders for its data and its cache, and the same calls after it is built.

## Component tests

A component that only shows a view model needs no back end, only the view model.

- `src/backend/testing/stub.ts` (since P3.6a): `stubBackend({ commands, snapshots })` is a `Backend` whose commands
  answer what the test gives, a value or what a function makes of the call's arguments, and reject every other with
  "not stubbed: <name>". `snapshots` has what each subscription shows at first, by the command that opens it;
  `push(command, update)` sends an update to the open ones, `subscriptions(command)` has each of them to update, fail
  or end, and `emit(event, payload)` sends an event. What the test gives is typed as the core's answer: a field that
  the core renamed is a type error in the test. It has no behaviour of its own and no knowledge of any area, about 150
  lines. `intercepted(stubBackend(…))` adds the calls made and holding, refusing and failing (Controls, above).
- `src/backend/testing/fixtures/`: view models as JSON, written by the dev host from its scenarios
  (`pc-devhost --fixtures <folder>`): `default.chatList.json`, `default.conversation.ana.json`, and so on. A Rust test
  fails when a committed fixture is not what the core produces, as `typescript_bindings_are_in_step` does for the
  bindings. So a fixture cannot show a state the core cannot be in.
- A feature's `fixtures.ts` (eight today import the fake) reads these files.

In phase 4, when an area's logic has left TypeScript, the unit tests of that logic are deleted with it (its tests are
then Rust's), the area's component tests change from `createFakeBackend()` to the stub, and the area's file under
`src/backend/fake/` is deleted. Guard G5 counts the lines down.

## Running it

| Command | What it does |
| --- | --- |
| `npm run dev` | Builds and starts the dev host, then Vite, and opens the app against a world of `default` |
| `npm run dev -- --scenario setup-relays --platform android` | The same with another world |
| `npm run test:browser` | Builds the dev host, starts one for the run, and gives each test a world |
| `npm run fixtures` | Writes the fixtures again (`UPDATE_FIXTURES=1`, as `npm run bindings`) |

Until P3.7 the two are beside what the fake has: `npm run dev:host` is the app against a world of `new`, and
`npm run test:host` runs the tests of `tests/host/`, each in a world of its own. `npm run dev`, `npm run test:browser`,
`npm run verify` and CI still use the fake and build no Rust for it.

**A file of `tests/browser/` that runs against both** (since P3.5a) takes its `test` from `tests/browser/either.ts`
and is listed in `tests/host/both.ts`. `npm run test:browser` runs it against the fake, as before. `npm run test:host`
runs it against the dev host: there `page.goto` of the app's own address loads the app in a world, which the address
chooses as it chooses the fake's state. `/` is a world of `default` and `/?new` one of `new`; the other parameters are
the world's options, and `hold`, `refuse` and `fail` stay in the address for the page (Controls, above). Loading the
same address again is the same world. An address of a test's own page (`/tests/browser/…`) is loaded as it is. A file
is added to the list when it passes against both; [browser-tests.md](browser-tests.md#the-first-files) has what the
first ones that did not are waiting for. The run against the dev host writes the same pictures to `evidence/` as the
run against the fake, of the world's people: take the ones for a pull request from `npm run test:browser`.

Until phase 5 the dev host is built from `core/` by Cargo, with its profile `host`. A front-end-only
pull request then needs a Rust build for its browser tests: CI builds the dev host in one job, with the Rust cache, and
the four browser shards fetch the program. After phase 5 it is a file of the core's release, fetched by its checksum
([README.md](README.md#9-phase-5-the-repository)), and a front-end-only pull request builds no Rust.

## Budgets

Measured by spike S2 before P3.1, and held by P3.5:

| What | Budget |
| --- | --- |
| A world ready from a snapshot | 300 ms at the 95th percentile on a CI runner |
| Building all scenarios at the start of a run | 60 s |
| A browser shard | no more than 1.5 times today's 14 to 20 minutes |
| Memory | so that a runner holds as many worlds as it has browser workers |

If the first or third cannot be met, the browser tests that only look at a screen move to the stub and the fixtures,
and only the tests that act keep a world.

## What it does not do

- It does not test Tauri: not the IPC, not the capabilities, not the native plugins. `core/crates/tauri/tests/dispatch_stack.rs`,
  `plain_launch.rs`, `packaging/smoke.ts` and the two tests of P3.9 do, and a person with the app on a device.
- It does not keep one app's state apart by having a process each: a world's cores share one. Rule D7 and guard G9 in
  the README are what keep them apart. The end-to-end scenarios run a process per person (P3.8).
- It does not move time (spike S3).
- It is not a server for anything but a test or a developer on the same machine.
