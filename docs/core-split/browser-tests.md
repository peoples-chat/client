# What today's browser tests start from

The list [dev-host.md](dev-host.md#scenarios) asks of P3.3: every state a test of `tests/browser/` puts the fake in, and
what gives a test that state when the fake is gone. Read from the tests on 2026-12-29: 138 spec files with 830 `test(`
calls. P3.4 (the controls) and P3.5 (moving the tests) work from this list, and correct it where a test turns out to
need something else.

## What was found

1. **Few tests load the app.** 24 files (78 tests) load only `/` with the fake as its address makes it. The other 114
   load a page of their own under `tests/browser/<folder>/`, 31 folders, which mounts the app, or a part of it, over a
   fake that the page itself made and filled: its own accounts, its own chats, messages of any shape.
2. **Much of what those pages show is a state the core is in only by accident**: a setup that stands at one of 28
   steps, a group whose end is blocked, a device group that stalled, a download whose key is missing, a remote signer
   that wants a permission reviewed. The fake is told "be in this state". A world of real cores cannot be told that.
3. **The fake's people are not `default`'s.** On `/` the device has five profiles (Ava Lind, Bo Marsh, Cleo Hart,
   Dani Roe, Eli Stone), who are also the people one can start a chat with, and the chats' members write as Ana, Ben,
   Carla, Dan and Ella. Most pages replace the profiles with "Emil Dahl" and, for the chat list, the chats with the
   design's (Astrid Holm, Familien, Jonas Kjær). `default` has two profiles, Ava and Bo Marsh, and three other
   people. A test that moves keeps what it checks and changes the names.
4. **No test compares a picture** (`toHaveScreenshot` is nowhere). The 61 files that fix the page's time do it for the
   words on the screen ("Yesterday", "in 4 days") and for the evidence screenshots.

## Five ways a test gets its state

| | Way | For | Package |
| --- | --- | --- | --- |
| S | A scenario: a state that people's apps made with the core's commands, kept as a snapshot | accounts, chats, members and their roles, what was sent, what is unread | P3.3 |
| C | A control: another person's app, or a double of a port, does something while the test runs | a message that arrives, a vote, somebody leaves, a call, a radio that is pulled, the app goes to the background | P3.4 |
| I | `intercept.ts`, in the page: hold, fail or refuse a command, answer it with what the test gives, and say what was called | every `hold`, `fail`, `refuse`, `calls`, and a command a test replaces | P3.4 |
| F | The stub with fixtures: the page's back end answers what the test gives and has no behaviour | a state the core is in only by accident (finding 2), and a size no scenario should build (500 chats) | P3.6 |
| N | Nothing: the page has no back end, or what it shows is the front end's own | the gallery, a render error, a microphone | stays |

A state belongs to S or C when a person's app can cause it with a few commands, and to F when only an error, a race or
another device's long history can. **F is therefore not the fallback the plan has it as (section 10, spike S2), but the
road of a large part of the suite**: most of `onboarding/setup.html` and `devices/` and parts of ten more folders,
about 200 tests by a rough count. Its fixtures are written by hand where no scenario reaches
the state, so the rule "a fixture cannot show a state the core cannot be in" holds for those only as far as the types
go: a Rust test reads every fixture into the type it is a value of.

## The pages

"Tests" counts a file for every page it loads, so the column adds up to more than 830.

| Page | Files, tests | What the page makes today | Way |
| --- | --- | --- | --- |
| `/`, `/?new` and the platform's options | 24 files alone (78), about 20 more beside a page of their own | the fake's first state, or a new install | S: `default`, `new`. A few tests need more than one profile on the device (S: `profiles`) |
| `onboarding/setup.html` | 14, 92 (with `index.html`) | one of 28 setup snapshots (`setup=relays-attention`, `device-rate-limited`, …), profiles whose setup cannot be read, a remote signer that asks or refuses, a link by code whose other device scans after a set time | F for the snapshots. S+C for the link by code: a second core of the same account (`host.devices`) in place of `linkTiming`. I for the commands held or failed |
| `onboarding/index.html` | (in the 92) | a sign-up over the front end's own fake identity service, whose calls are held or failed | S: `new`, with I on the commands under that service. What the service is over the real back end is to be read in P3.5 |
| `settings/` | 21, 89 | 1 to 5 profiles; a profile without its key, read-only, or with a remote signer in each state; a radio on another preset, above the power limit, none; a push server; what removing a profile leaves behind | S: `profiles` with an option for how many. Options of the world for the radios, as P3.2m has them. F for the signer's states and the removal's outcomes. I |
| `devices/` | 7, 78 | linked devices, sign-ins, a request to link, and the warnings: compromise, stalled, overdue, moves, progress, history arriving | S+C for devices that link, sign in and unlink (`host.devices`). F for the warnings |
| `calls/` | 12, 65 | the design's chats, one of the fake's calls, the design's call log, 120 old calls | S: `default` and the call scenarios (P3.3c). C: `world.as("Ana").call()`, `.answer()`, `.hangUp()`, `.join()`, `.leave()`, `.camera()`; the phone's call screen. F for a call log with dates. Time: below |
| `chats/` | 9, 50 | the design's chats; 500 and 501; none; all archived; three profiles with pictures; a paired radio and contacts heard 5 and 9 minutes ago | S: `default`, `new`, and `radio`. F for 500 chats and for pictures, which a world cannot have ([dev-host.md](dev-host.md#the-platform)) |
| `actions/`, `composer/`, `timeline/`, `threads/` | 7, 87 | the fake's chats; messages that arrive, are removed, fail to send; Weekend trip's 260 messages, 40 unread | S: `default`, whose Weekend trip then needs its history. C: `world.as("Ana").send()`, `.delete()`, `.react()`; `host.network.failNext("publish")`. I. F for the few rows no world makes (a message nine people reacted to) |
| `messages/`, `media/`, `polls/`, `emoji/`, `voice/`, `previews/`, `search/` | 17, 112 | Book club or Ana's chat filled from a feature's hand-made events: every Markdown form, every state of a message, pictures, albums, films, GIFs, files, three polls with votes, stickers, voice notes, links | S where people can send it: `media`, `polls`, `stickers`, `voice`, `texts`, each a state of its own on top of `default`. C: `host.network.hold("downloads")`, a vote. F for the states of a message and of a download (rejected, no key). N for the microphone |
| `group-details/`, `groups/`, `group-lifecycle/`, `people/`, `safety/`, `profile/` | 19, 140 | the fake's groups with the roles a test wants; people without a key package; an invitation; a request; reports; blocked people; 12 members, 200 people; a group that is ending, blocked, parked, quarantined | S: `default` has most roles; a person without a key package and a request are states of it. C: `world.as("Ben").leave()`, `.report()`, `host.as("me").block()`. F for the lifecycle's states, 200 people and a search that runs or fails. I |
| `system-settings/` | 7, 39 | one profile, or two; a relay that is unreachable; a relay list that is not published; key packages of another device; what is kept of attachments; the updater's download at a moment | S: `default`. C: `host.relay.stop()`, `host.platform.updater`. F for storage that is being migrated. Options of the world for the rest, which P3.2 has |
| `lock/` | 7, 36 | three profiles; the phone's or computer's lock; the link the app was opened with; a stranger who opens the invite link; the app going to the background | S: `profiles`. Options (P3.2). C: `host.platform.scene("background")`, `world.as("a stranger").open(invite)`, a camera's film as today |
| `attach/`, `share/` | 6, 28 | the fake's chats on a device with a picker, a library, a share sheet; what another app shared in | S: `default` with the options of P3.2i and P3.2j; an option for what was shared in. I. C: `host.network.hold("uploads")` |
| `background/`, `push/` | 2, 4 | one row of the settings, and an event from the phone | Options (P3.2c, P3.2l). C: the double raises the event |
| `shell/` | 2, 13 | the shell around stand-in lists; the runtime's state held or refused | I. N for the stand-ins |
| `gallery/`, `render-failure/` | 4, 32 | every component in its states; a part of the screen that throws | N. `render-failure` needs one message to arrive: C |

## The fake's controls

[dev-host.md](dev-host.md#controls) has the table. What the reading adds to it:

- **A test replaces a command** (`fake.commands.messageReactions = …`, `pollVotes` with pages of two, `takeOpenedLink`,
  `authenticateOwner`): seven files, and an eighth wraps two commands to time them. `intercept.ts` needs "answer this command with …", beside hold, fail and refuse.
- **`fake.receiveEvent` takes a row of any shape**, and seven pages fill a chat with it at the start. Where the row is
  what a person's app sends, it is a control (`world.as("Ana").send(…)` with a picture, a poll, a reply in a thread).
  Where it is a state (failed to publish, expires in five minutes, rejected), it is F.
- **`fake.emit`** is used for eight events. `scenePhaseChanged`, `linkOpened`, `pushRegistrationFailed` and
  `backgroundConnectionChanged` are a port's, and its double raises them. `groupStateUpdated` and `devicesChanged`
  follow from what a person does. `codeLinkChanged` and `groupNoticeRaised` are states of F.
- **`linkTiming`** (how long the fake's other device takes to scan and to approve) becomes a second core that the test
  tells when to scan and when to approve.
- **Pages keep their own hooks** (`window.group`, `window.people`, `window.pressed`, `window.mic`): the fixture's
  answer when a world is made has the people, and a test asks the chat list for a group's ID.

## Time

MDK reads the system's clock, and a world's messages are from the minute its snapshot was built. Playwright moves the
page's clock only. Read against that:

| What the tests do | Files | With the dev host |
| --- | --- | --- |
| Fix the page's time, for the words on the screen | 61 | Since P3.5c a time a test fixes is, against the dev host, the moment it fixes it, stopped (`tests/browser/either.ts`): the page is then never months from the core, and a mute for an hour lasts an hour. Still to come, for the tests that name a day: the moment the world's state was made, which the dev host says when it makes the world, plus what the test adds. "2 March 2026" in a test becomes "the day the state is from" |
| Stop the clock so that a toast stays | 6 | As today: the toast is the page's |
| Move the page's time to see a label change (a day's heading, a poll that closes, a link code after ten minutes, a toast that goes) | 5 | As today: each of these is counted in the page |
| Step through the fake's own timers (the other person answers after 2 s, the connection is up 1 s later) | 11, all of calls | A control in place of the timer: the test says when Ana answers. `call-answered` and `call-failed` (P3.3c) play it in real seconds. A call's own timer ("4:12") is the page's, and is moved as today |
| Wait for a time the core counts: a call nobody takes ends after 30 s (`call-entry`, `calls`), a message disappears (`app`, `timeline`) | 4 | A Rust test has the rule (`pc-calls`' machine, with Tokio's clock). In the browser the test waits the real time once, or a scenario has the state after it |

No browser test needs the core's clock moved. Spike S3 is answered by this table; what it leaves is the first row's
"says when its state was made".

## The first files

P3.5a tried the fourteen files that load the whole app and call nothing of the fake against the dev host, each with the
address it loads as the world it asks for (`tests/browser/either.ts`). Nine pass against both back ends, 31 tests:
`composer-focus`, `computer-welcome`, `danish`, `desktop-look`, `keyboard`, `languages`, `location`, `sign-out-sheet`
and `typing`. One line of them changed: `languages` found "Loading…" by its role and text, which the page beside the
version says too for the moment the real core takes to answer.

Four of the other five followed in P3.5c, with what each waited for:

| File | What it waited for | What gave it |
| --- | --- | --- |
| `backend-states` | "Switch profile": a world with more than one profile | `default` has a second profile on Ava's device, Bo Marsh's |
| `chat-details` | Ana's checked Nostr address. A world has no internet | A world has one domain for Nostr addresses, which the dev host answers for from the profiles on the world's relay ([dev-host.md](dev-host.md#the-platform)). The same test then muted the chat for an hour of a clock fixed in March: see [Time](#time) |
| `first-run`, `note-to-self` | a sign-up that logs no error. A new profile's picture cannot be uploaded in a world ([dev-host.md](dev-host.md#the-platform)), which the page logs as it does on a device | `watch` in `tests/browser/either.ts` is the tests' list of the page's errors, and leaves that one line out against the dev host |

One still waits:

| File | Tests that fail | What it waits for |
| --- | --- | --- |
| `contact-share` | 2 of 2 | the fake's people by name (Cleo Hart, Dani Roe, Bo Marsh) and their pictures. `default` has Ana, Ben and Carla, and no pictures: it changes its names when it moves for good |

P3.5b tried the ten files that load the app in some tests and a page of their own in others, and call nothing of the
fake. Eight pass against both: `back-up-profile`, `calls-off`, `camera-capture`, `sent-word`, `settings`, `shell`,
`viewer-actions` and `words-on-the-way-in`. Of their 46 tests, ten load the app and so run against the real core:
among them the shell's loading, failed and ready with the runtime's own commands held and refused. The other tests of
these files load a page of their own, which makes its own fake whichever run it is: they run in both, and move when
their folder does.

| File | Tests that fail | What it waits for |
| --- | --- | --- |
| `mdk-upgrade` | none since P3.5c | About names the MDK the app links, "0.24.0". The dev host's build script now reads it from the workspace's lock, as the app's does |
| `wall` | 3 of 5 | the profile wall, which has no back end but the fake's (`/?wall` is no option of a world) |

## What this changes in the plan

- **P3.3** owes these states beside `default`, `new` and the calls: `profiles` (how many is an option), Weekend trip's
  history in `default`, `radio`, `media`, `polls`, `stickers`, `voice`, `texts`, a person without a key package, a
  request. Each is asked for when the first folder that needs it moves, not before.
- **P3.4**'s `intercept.ts` also answers a command with what the test gives.
- **P3.6**, the stub and its fixtures, is needed by P3.5 and comes before it. Its acceptance, "a Rust test fails when a
  fixture is stale", covers a hand-written fixture by reading it into its type.
- **P3.5**'s acceptance, "all tests pass against the dev host", reads: against the dev host or, for the states of F,
  the stub.
