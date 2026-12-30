# History backups as White Noise does them: study and plan (#406, UI spec E2)

What White Noise does with MDK's history backups, what our back end needs, the screens, the cards to build it, and what
Brian must decide. Nothing here is built: this is the plan only. [scope.md](scope.md) still lists backups under "later",
and stays as it is until Brian says otherwise.

**In short**

- **MDK v0.22.0, which we link since #402, has the whole feature**: twelve recovery words made by the device, a daily
  encrypted backup to Blossom servers that one of the account's devices writes, and a restore that brings history into
  the chats this device is already in. The app shows the words once, collects two of them back, tells MDK whether the
  device is on Wi-Fi and charging, and shows what MDK reports. MDK keeps the keys and the schedule, and does the uploads.
- **MDK refuses an account without a device group** (`roster_unsupported`). Our runtime has device groups on
  (`core/crates/marmot/src/runtime/config.rs:87`), so that condition, which the review saw as a blocker, is met since #402.
- **Only White Noise Android has backups.** The iPhone app has no backup screen and no background task (part 1). So the
  screens follow Android: one page "History backups" under Data & storage, with the words, the confirmation, turning
  off, new words, restore and a hint in Chat info. The daily pass on Android is a WorkManager job every 12 hours, only
  while charging on an unmetered network.
- **Who keeps the backups is undecided.** MDK uploads them to the deployment's chat-media servers, which today are
  `blossom.divine.video` and `blossom.ditto.pub`: not ours (#328). That is **Brian's decision 2**.
- **A closed iPhone and the computers have no White Noise answer** for "once a day". On an iPhone it takes a
  `BGProcessingTask` (ours, not White Noise's), and on a computer the app has to say what counts as "charging on
  Wi-Fi". Those are **decisions 3 and 4**.

## Sources

Read from the factory's reference checkouts (`~/factory/repos/marmot-protocol/`) and from the MDK release we link, at
these commits. A source below is written `repo: path:line` and is at
`https://github.com/marmot-protocol/<repo>/blob/<commit>/<path>`.

| Short name | Repository | Commit | Committed |
| --- | --- | --- | --- |
| `android` | `whitenoise-android` | `9540ef6c2db8d19c6fee1cded4c44b9bae7be830` | 2026-12-07 |
| `ios` | `whitenoise-ios` | `6208912cfb7878c28cdeb6a41de8b55aa53c6b30` | 2026-12-06 |
| `mdk` | `mdk`, tag `v0.22.0`, the release we link (`~/.cargo/git/checkouts/mdk-*/6ef5a34/`) | `6ef5a3480b93e1f7ba7ab2f12b997b6ce535b91b` | 2026-12 |
| `mdk-next` | `mdk`, the nightly checkout, newer than `v0.22.0` | `37f31a67588cda4f11360cce5bda41eb3138a15c` | 2026-12-09 |
| `marmot` | `marmot` (the spec) | `487afcd1a8e32a7a256a3f701fba23275f381f5f` | 2026-12-09 |
| `design` | `~/factory/design/` (INVENTORY.md, WHITENOISE-MAP.md, `project/`) | not a repository | 2026-12-01 |
| `ours` | this repository | `3aaaa76685d1309d86a89e564f1c9170e50edcbd` | 2026-12-11 |

`android: J/…` stands for `app/src/main/java/dev/ipf/whitenoise/android/…`. Where a statement is a conclusion and not
something a file says, it is marked *(inferred)*; what this run could not open is marked *(to check)*. The card names
`docs/ui-review/peoples-chat-ui-spec.md` E2 as its first reading; that file is not in this repository, so this plan rests
on the card's own text.

## 1. How White Noise does it

### What MDK does (all platforms)

The spec is `marmot: features/account-sync.md`, "Backups" (`:675-679`): "A backup keeps an account's history for when every
device that holds it is gone. Backups are sealed to the account's recovery key, which is separate from the account's
signing key."

| Part | What `v0.22.0` does | Source |
| --- | --- | --- |
| Words | 12 words of BIP-39's English list, from 16 random bytes; "Shown once: MDK keeps them in memory only until they are confirmed or cancelled" | `mdk: crates/marmot-app/src/client/backups.rs:46-60` |
| Confirmation | The user types back **two** words, at 1-based positions MDK picks, ascending; case and spaces do not count. A wrong answer keeps the words for another try | `mdk: crates/marmot-app/src/client/backups.rs:49-50`, `mdk: crates/marmot-uniffi/src/commands/backups.rs:28-39` |
| Who writes | One device: the device group's `backup_writer`. The first to confirm becomes it; new words keep it. Another device takes over when the writer leaves, or after it wrote nothing for 7 days | `mdk: crates/marmot-app/src/client/backup_writer.rs:88-89` |
| When | A pass is due 24 hours after the newest backup listed, no jitter; a failed pass is tried again after 60 s, doubling to an hour | `mdk: crates/marmot-app/src/client/backup_writer.rs:86-87`, `:99-112` |
| Conditions | MDK admits a background pass only when the host has said `wifi && charging`; both are false until it does, and "a new runtime is closed" | `mdk: crates/marmot-uniffi/src/commands/backups.rs:55-66` |
| Where | The deployment's `new_group_media_endpoints`, in order, the first that takes it: **not** the account's own Blossom list. A pointer of kind 30078 on the account's NIP-65 write relays lists the backups | `mdk: crates/marmot-app/src/client/backup_writer.rs:84-85`, `:804-819` |
| What | Every chat this device holds, its messages and the keys of its attachments; not the files, not the account key, not MLS state | `marmot: features/account-sync.md:958-965` |
| Kept | The newest backups, at most 16 in the pointer; a dropped blob is deleted an hour or more later, tried for 7 days | `mdk: crates/marmot-app/src/client/backup_writer.rs:92-98` |
| Restore | Into chats this device belongs to with its own MLS leaf, only. It "never changes the current recovery key or joins/re-adds a chat". Progress through a watch: Discovering, Restoring, Complete, Partial, Unavailable, Cancelled, with counts | `mdk: crates/marmot-uniffi/src/commands/backups.rs:92-143` |
| Later | A chat joined after a restore: MDK may tell that "a backup may hold history and that the user can supply the corresponding words again"; nothing comes in by itself | `marmot: features/account-sync.md:1239-1244`, `mdk: crates/marmot-uniffi/src/commands/backups.rs:144-158` |
| Off | `turn_off_backups`: no new backups; those written stay; turning on again needs new words | `mdk: crates/marmot-uniffi/src/commands/backups.rs:44-47` |
| Status | `backup_settings`: `enabled` and `this_device_writes`, nothing more. There is **no last-backup time and no error** for the host, and no event | `mdk: crates/marmot-uniffi/src/commands/backups.rs:48-54` |

The commands, all per account: `begin_recovery_words`, `confirm_recovery_words`, `cancel_recovery_words`,
`turn_off_backups`, `backup_settings`, `set_runtime_backup_background_conditions`, `run_due_backup_pass`,
`begin_backup_restore`, `cancel_backup_restore`, `backup_restore_status`, `watch_backup_restore`,
`backup_history_availability` (`mdk: crates/marmot-uniffi/src/commands/backups.rs:13-159`). Refusals are
`DeviceGroupRefused` codes: `roster_unsupported`, `roster_unavailable`, `device_group_busy`,
`recovery_words_not_started`, `recovery_words_mismatch`, `backup_restore_busy`, `backup_recovery_words`.

**After `v0.22.0` the words become 24.** The nightly MDK makes 24 words (Recovery Key v2, a post-quantum suite) and
restores both 12 and 24 (`mdk-next: crates/marmot-app/changelog.d/3975-recovery-key-v2.md:1-7`); the spec already asks
for v2 on new words (`marmot: features/account-sync.md:683-688`). So the screens must take the count from what MDK
returns, never write "12" into code or copy.

### Android

| Step | What White Noise does | Source (`android:`) |
| --- | --- | --- |
| Entry | Settings, Data & storage, first row: "History backups", "Save encrypted chat history online and restore messages for chats you’re in on this device." | `J/ui/settings/DataUsageScreen.kt:106-133`; `app/src/main/res/values/history_backup_strings.xml:3-4` |
| The page | Two explainers (where backups go, what restore can do); a switch "Backups" with "On. This device saves your backups." or "On. Another of your devices saves your backups."; "Get new recovery words"; "Restore history". Screenshots blocked on the whole page | `J/ui/settings/HistoryBackupsScreen.kt:79-89`, `:133-160`, `:193-243`; strings `:5-16` |
| Turning on | The switch starts the words: a numbered grid of 12, hidden until "Show"; "I saved them" only after they were shown once; a copy that the system marks sensitive and clears | `J/ui/settings/HistoryBackupsSetup.kt:89-98`, `:157-246` |
| Confirmation | "Type word %1$d and word %2$d from your list." Each field says "Correct word" or "Incorrect word" as it is typed; a wrong pair: "Those words don’t match. Check your list and try again." The words cannot be seen again | `J/ui/settings/HistoryBackupsSetup.kt:100-136`; `J/state/HistoryBackups.kt:65-87`; strings `:25-27`, `:39`, `:48-49` |
| Turning off | "Turn off backups?" "Your account stops saving new backups. Backups already saved stay online, and your recovery words can still restore them." | `J/ui/settings/HistoryBackupsScreen.kt:163-175`; strings `:18-20` |
| Restore | One field for all the words, the button only at 12 words; one line of progress with "Cancel restore"; totals only, no list per chat. No restore in sign-up or sign-in *(inferred: the only call is on this page)* | `J/ui/settings/HistoryBackupsScreen.kt:280-384`; strings `:28-38` |
| Chat info | "A backup has older messages for this chat. To bring them in, enter the same recovery words again in Settings → Data & storage → History backups." when `backupHistoryAvailability` is not empty | `J/ui/group/ChatHistoryBackupHint.kt:18-47`; strings `:46` |
| Daily | WorkManager, unique periodic work "history_backup" every 12 hours, unmetered network, charging, battery not low; up to 8 minutes; for each signed-in account with its own key, `runDueBackupPass` | `J/state/HistoryBackupWorker.kt:42-70`; `J/state/AppStateHistoryBackups.kt:100-131` |
| Conditions | Wi-Fi and not metered, charging or full on power, told to MDK on every new runtime and on each change; "This device saves a backup about once a day while it is charging on Wi-Fi." | `J/state/HistoryBackupConditions.kt:25-41`, `:89-129`; strings `:21` |
| Not possible | Without device groups: "Not available yet" and "This version of White Noise can’t make or restore history backups yet." | `J/state/HistoryBackups.kt:137-147`; strings `:9`, `:15` |

### iPhone and the computers: none

White Noise's iPhone app has no backups. Its settings rows are Profile, Profile Keys, Devices, Notifications,
Appearance, Privacy & Security, Data Usage, Manage Storage, Relays and a few more, none for backups
(`ios: whitenoise-ios/Settings/SettingsView.swift:4-35`). Its `Info.plist` has no `UIBackgroundModes` and no
`BGTaskSchedulerPermittedIdentifiers` (`ios: Info.plist:1-128`). Its `AGENTS.md` and `docs/manual-tests.md` mention
backups only to keep the app's folder out of iCloud backups (`ios: AGENTS.md:218-220`). This run could not search the
Swift sources, only open files by name; no file name in it has "backup" *(to check by a search)*. The design's map says
the same: "Backup/restore | Android `state/HistoryBackups*` … | Only app with it"
(`design: WHITENOISE-MAP.md:200`). The desktop apps have a settings export (`whitenoise-linux/app/backup.odin`), which is
something else.

## 2. What we have, and what the back end needs

| Piece | Ours today | What is missing |
| --- | --- | --- |
| Device group | On for every runtime (`core/crates/marmot/src/runtime/config.rs:87`) | Nothing: `roster_unsupported` should not happen. Still mapped, as Android does |
| Where backups go | `MEDIA_SERVERS` in `core/crates/marmot/src/runtime/deployment.rs:48`, which are also the chat media servers | Brian's decision 2. MDK has no separate setting for backups: changing the list changes it for new chats' media too |
| Commands | None call the backup API (`src-tauri/src/commands/` has no backups) | A module `src-tauri/src/backups/` and `commands/backups.rs`: the twelve commands of part 1, typed, with the refusal codes mapped as `core/crates/marmot/src/error.rs` does; `BackupSettings` has no `Serialize` (`design: WHITENOISE-MAP.md:537`), so it needs our own type |
| Restore progress | Nothing | A subscription on `watch_backup_restore` as an event, closed with the page, as our other watches |
| Conditions | Nothing tells MDK; so no pass ever runs | Each platform says Wi-Fi and charging (card 2) |
| Daily on a closed Android | The "Keep connected" service runs the runtime in a process without the page (`plugins/background/README.md`); WorkManager is already a dependency of the push plugin (`plugins/push/android/build.gradle.kts:36`) | A periodic job as White Noise's. It needs the runtime started in a process without the page, as the push wake does (`plugins/push/android/src/main/java/chat/peoples/push/PushWakeWorker.kt`) |
| Daily on a closed iPhone | The app closes its store in the background (`core/crates/domain/src/session/lifecycle/`) | A `BGProcessingTask` that opens the runtime, runs the pass and closes; not White Noise's (decision 3) |
| Screen privacy | `hideScreenWhileShown` exists (`plugins/phone/README.md`: Android's `FLAG_SECURE`, iOS's cover) | The words page asks for it while the words are on screen |
| Copy | `copySecretText` copies a key to the clipboard and clears it after two minutes ([key-export.md](key-export.md)) | The words use the same |
| Fake back end | Has no backups | The same commands with words, refusals and a restore that runs, so every screen runs in the browser |

Two things in the app already say "backup" and are not this: "Back up your profile" (#410) is a copy of the account key
([key-export.md](key-export.md)), and the history a linked device brings ([devices.md](devices.md)). The words never
open the account; the key never opens a backup. The copy has to keep them apart (decision 5).

## 3. The screens

They translate White Noise Android's page; where the design differs, White Noise wins and the difference is listed.

1. **Chats and storage gets a section "Backups"** between Chats and Storage, as `m-storage` draws it
   (`design: INVENTORY.md:227`; `src/features/settings/system/StoragePage.tsx:111` already leaves the place). One row
   "History backups", its value "On", "Off" or "Not available yet", opening the page. Difference: the design draws two
   rows, "Encrypted backup" with "Last backup today at 03:10" and "Recovery words / They open your backups". MDK gives no
   time of the last backup, and White Noise keeps the words on the backup page; so one row, with White Noise's status.
2. **The page "History backups"** (`android: J/ui/settings/HistoryBackupsScreen.kt:79-275`), at 390 px a page, at 1280 px the settings pane: White Noise's two explainers, the
   switch "Backups" with its status line, "Get new recovery words" while on, "Try again" after a failed read, the schedule
   line only when this device writes ("about once a day while it is charging on Wi-Fi"), and "Restore history".
3. **The words**: the numbered grid in two columns, hidden until shown, White Noise's warning, "Copy words" through
   `copySecretText`, "I saved them" only after they were shown. Screen privacy on while the grid is up. Leaving the page or
   Cancel calls `cancel_recovery_words` and forgets the words in the page.
4. **Confirmation**: "Type word 3 and word 9 from your list." with the two fields, the live "Correct word" and
   "Incorrect word", Done, Cancel. A wrong pair keeps the fields; an expired setup starts again.
5. **Turning off**: White Noise's dialog, the button in danger colour.
6. **Restore**: one field for the words, the button when the count is right (12 at `v0.22.0`, 24 later: from MDK's
   answer, part 1), one line of progress with "Cancel restore", the totals at the end. "Join the chats on this device
   first." stays as White Noise has it.
7. **Chat info hint**: White Noise's text in a card in the chat's details, when MDK has a hint for that chat; the path in
   the text is ours ("Settings → Chats and storage → History backups").

All text comes from White Noise's catalogue with "White Noise" replaced by our name, English first; the other languages
take White Noise's translations where the text is the same (`android: app/src/main/res/values-*/history_backup_strings.xml`).

"Back up my messages every day" on board 7.9.3 is U36 and is decided on its own card ([key-export.md](key-export.md)).

## 4. The cards

In order. Each is S or M. Cards 1, 3, 4 and 5 need nothing from Brian except that backups are in (decision 1); card 2
needs decision 4 for the computers, card 7 needs decision 3, card 8 needs decision 2.

| # | Card | Size | Needs | Proof |
| --- | --- | --- | --- | --- |
| 1 | **Back end: the backup commands.** `src-tauri/src/backups/` and `commands/backups.rs` over MDK's twelve calls, typed for the page; refusal codes to our errors; the restore watch as an event; the fake back end with the same. Translate the access layer of `android: J/state/AppStateHistoryBackups.kt` and the state of `J/state/HistoryBackups.kt` | M | | Rust tests on MDK's test support with a local relay and the loopback Blossom of `core/crates/domain/src/api/media_read_tests.rs` (it may need deletes added): words begin, a wrong and a right confirmation, settings on and this device writing, a pass with conditions true writes a pointer, a second device of the account in the chat restores its messages, turning off. Fake back end tests for each refusal |
| 2 | **Each platform tells MDK Wi-Fi and charging.** Android: White Noise's `HistoryBackupConditions` (unmetered Wi-Fi, charging or full), on every new runtime and each change. iPhone: `UIDevice` battery state and the network path not expensive. Computers: by decision 4 | M | 1, Brian 4 | Rust tests of the rules (same facts twice tell nothing, a new runtime is told). Simulator: plugged and on Wi-Fi, the setting reaches MDK (log in the card). Lab: Android phone on charger and Wi-Fi |
| 3 | **The page "History backups" and the row in Chats and storage.** Status, explainers, turning off with its dialog, "Try again", the schedule line; translate `android: J/ui/settings/HistoryBackupsScreen.kt` and `J/state/HistoryBackupsController.kt` | M | 1 | Browser tests with the fake back end for each status (off, on here, on another device, not available, failed read); screenshots at 390 and 1280, light and dark |
| 4 | **The recovery words and their confirmation.** Grid, show and hide, "Copy words" through `copySecretText`, screen privacy, "I saved them", two words typed back with live feedback, wrong pair, expired setup, new words; translate `android: J/ui/settings/HistoryBackupsSetup.kt` | M | 3 | Browser tests: the words cannot be reached after the confirmation, the button waits for Show, each refusal's text; leaving the page calls cancel. Screenshots of the grid and the confirmation at both widths, light and dark |
| 5 | **Restore history and the hint in Chat info.** The field, the count from MDK, the progress line, cancel, the totals; the hint from `backup_history_availability`; translate `android: J/ui/group/ChatHistoryBackupHint.kt` | S | 3 | Browser tests of every phase and of the hint shown and not shown; screenshots |
| 6 | **Android: the daily job.** White Noise's `HistoryBackupWorker`: unique periodic work every 12 hours, unmetered, charging, battery not low, 8 minutes, each signed-in account with its key on the device; the runtime started in a process without the page | M | 2 | Kotlin and Rust tests of the job's choice of accounts and its result. Emulator: `adb shell cmd jobscheduler run` on the job with the app swiped away; MDK's pointer on the local relay afterwards. Lab: a night on the charger, the pointer's time the next morning |
| 7 | **iPhone: a daily pass while the app is closed.** A `BGProcessingTask` with external power and a network, its identifier in `Info.plist`, which opens the runtime on the App Group's store, runs the pass within the time iOS gives, and closes it; when the app is open MDK runs passes by itself. Ours, not White Noise's | M | 2, Brian 3 | Simulator: `_simulateLaunchForTaskWithIdentifier` in the debugger starts the task; the pass writes to a local relay and Blossom; output in the card. Lab: a night on the charger |
| 8 | **Proof: back up on one phone, restore on another.** Both lab phones on the backup server of decision 2: backups on, a night on the charger, the second phone signs in, starts fresh, is added to the chat again and restores with the words | S | 4, 5, 6, 7, Brian 2 | Recorded: time of the pointer, size, messages restored of how many, what the second phone shows in Chat info for a chat it joins later |

Not cards: device groups (on since #402), the words' storage (MDK keeps them in memory only), the schedule (MDK's).

## 5. What Brian must decide

| # | What | Where it goes |
| --- | --- | --- |
| 1 | **Are backups in?** [scope.md](scope.md) lists them under "later". Moving this plan's cards to Ready says yes; then the line in `docs/scope.md` moves, and only then | A comment on this card, then scope.md |
| 2 | **Which server keeps the backups** (#328). MDK uploads them to the deployment's chat-media servers, today `blossom.divine.video` and `blossom.ditto.pub`, run by others; the backup is encrypted and they see its size and when. Our own Blossom server, or these, or both in an order | `MEDIA_SERVERS` in `core/crates/marmot/src/runtime/deployment.rs`, which also decides where new chats' media goes |
| 3 | **A daily backup from a closed iPhone**, which White Noise does not have: yes (card 7, a `BGProcessingTask`) or no (backups only while the app is open, charging, on Wi-Fi: in practice rarely) | Card 7 is made or dropped |
| 4 | **What counts as "charging on Wi-Fi" on a computer.** MDK only knows those two facts. A proposal: a laptop on mains power and any network not marked metered; a desktop machine always. White Noise's desktop apps have no backups | Card 2's rules for macOS, Windows and Linux |
| 5 | **The names.** White Noise says "History backups" and "recovery words"; the design "Encrypted backup" and "Recovery words"; the profile's key copy is "Back up your profile" (#410), and guardian recovery has a "Recovery passphrase". [recovery-protocol.md](recovery-protocol.md) proposes "Backup words" for these. Recommended: White Noise's "History backups" and "recovery words", which do not clash with the profile's backup | The English catalogue, cards 3 to 5 |

Not needed from Brian: keys, or a choice of word list (MDK's). An account at the Blossom server should not be needed
either: uploads are signed with the account's key *(inferred; a server that wants payment would refuse them, to check
for the server of decision 2)*.

## Proposed cards

Ready to be created, in this order. Areas and sizes as the factory writes them.

1. **History backups: the back end commands, the restore watch and the fake.** core, M.
2. **History backups: each platform tells MDK whether it is charging on Wi-Fi.** mobile, M; needs 1 and Brian 4.
3. **History backups: the page, and its row in Chats and storage.** frontend, M; needs 1.
4. **History backups: show the recovery words once and confirm two.** frontend, M; needs 3.
5. **History backups: restore, and the hint in Chat info.** frontend, S; needs 3.
6. **Android: the daily backup job, as White Noise's.** mobile, M; needs 2.
7. **iPhone: a daily backup pass while the app is closed.** mobile, M; needs 2 and Brian 3.
8. **Proof: back up on one phone, restore on the other.** foreman, S; needs 4 to 7 and Brian 2.
