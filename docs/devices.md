# Linked devices

`core/crates/domain/src/api/devices.rs` has the commands, `core/crates/domain/src/identity/devices/` their types and what watches. MDK owns all of
it: the code, the account's device group, the sign-ins, the warning.

| File | What it holds |
| --- | --- |
| `devices/mod.rs` | What crosses the boundary |
| `devices/events.rs` | What MDK says about devices, and leaving an account that was unlinked |
| `devices/requests.rs` | The requests to be linked, of every signed-in account |
| `devices/chats.rs` | Chat by chat, whether the account's devices are in it, and why not |

## Commands

All but `deviceLinkRequests` take the scope's id. They fail with an `OpenError`.

| Command | What it does |
| --- | --- |
| `deviceLinkSnapshot(scopeId)` | Linking as this device shows it: its own link, the requests of others, moves, progress |
| `deviceLinkRequests()` | `[{ accountIdHex, promptIds }]`: the signed-in accounts with requests that wait for the user |
| `startDeviceLink(scopeId)` | On a new device: asks to be linked. Publishes a key package first when MDK needs one. No screen calls it (below) |
| `confirmDeviceLinkMatch(scopeId)` | On the new device: the emoji are the same. No screen calls it (below) |
| `cancelDeviceLink(scopeId)` | On the new device: cancels, also when the emoji differ. No screen calls it (below) |
| `linkDevice(scopeId, promptId, { label, addToAllChats, bringHistory })` | On a device that is signed in: links the one that asked. No screen calls it (below) |
| `declineDeviceLink(scopeId, promptId)` | Not now. The sign-in stays listed |
| `dismissDeviceGroupMoveSibling(scopeId, moveId, slotIdHex)` | Stops showing an old device of a move, here only |
| `resetDeviceGroupForRepair(scopeId)` | When `deviceGroupStalled`: discards this device's copy and publishes a key package. Linking again is the user's next step |
| `linkedDevices(scopeId)` | The account's devices, this one first. Empty until it is linked |
| `renameLinkedDevice(scopeId, slotIdHex, label)` | At most 64 bytes; blank takes the name away. The device group answers before others see it |
| `updateLinkedDeviceSettings(scopeId, slotIdHex, settings)` | `addToAllChats`, `bringHistory`, `keepWhileInactive`. What is absent stays |
| `removeLinkedDevice(scopeId, slotIdHex)` | Removes another device. `removalPending` until the device group takes it |
| `removedDeviceLeftoverChats(scopeId)` | How many chats still hold a device that was removed |
| `chatsClosedToLinkedDevices(scopeId)` | How many chats take no other device |
| `linkedDeviceChats(scopeId)` | Chat by chat: `arrived`, `waiting`, or `closed` with its reason; and how many of each |
| `checkLinkedDeviceChats(scopeId)` | The same after asking the relays now for what the account missed |
| `accountDevicesActivation(scopeId, groupIdHex)` | What turning linked devices on in one chat waits on: the chat's reason, the account's own, and for an admin who holds it back |
| `keyPackageRefreshOverdue(scopeId)` | Whether to warn that this device may soon not be added to chats |
| `unrecognizedSignIns(scopeId)` | The sign-ins this device does not know, the earliest first |
| `checkSignIns(scopeId)` | The same after looking now. Fails when no relay was reached |
| `answerSignIn(scopeId, slotIdHex, response)` | `notNow`, `reject` (it was not the user), `dismiss` (another device answered) |
| `startFresh(scopeId)`, `startedFresh(scopeId)` | Goes on without the devices that were there before; whether it did, and is not linked since |
| `chatHistoryImports(scopeId)` | The chats whose history another device brings, or brought |
| `compromiseWarning(scopeId)`, `dismissCompromiseWarning(scopeId)` | What says that somebody else has the key; closing that here |

Reads do not bring a suspended runtime back, what the user does brings it back.

**MDK's pairing is the back end's, not a screen's.** Devices link by QR code only (Brian, 10 December 2026): a link by
code, and a join of a device that signed in with the key (spike #474), make MDK's request, check its emoji with the other
device and confirm or link it in `core/crates/domain/src/identity/linking/device.rs` (6.7 step 4 of
[device-linking-protocol.md](device-linking-protocol.md)). So no screen calls `startDeviceLink`, `confirmDeviceLinkMatch`,
`cancelDeviceLink` or `linkDevice`, and nobody is asked to compare emoji; the commands are still there, as MDK has them.
A request that comes from outside a link by code (White Noise, an
older peoples.chat) is shown as a sign-in to review, and is linked only by scanning its code. The new device's ways in are
`showJoinCode` and `scanJoinCode` (`core/crates/domain/src/api/linking.rs`); `tests/e2e/linking.spec.ts` runs them end to end, with a third
device (#485).

## Events

| Event | Payload | When |
| --- | --- | --- |
| `devicesChanged` | `{ accountIdHex, part }` | Read `part` again: `link`, `devices`, `signIns`, `compromise`, `keyPackage`, `historyImports` or `chats` |
| `deviceUnlinked` | `{ accountIdHex }` | Another device removed this one. The account is signed out for good, and was left before this comes |

Both are of any account. `devicesChanged` names no device, comes for every part when an account goes online, and can come
without a visible change. Listen before the first read.

## Rules

- Show what is read after a command, not what the command answered: an event may have brought something newer.
- A read that fails says nothing. Keep what was shown.
- `removedDeviceLeftoverChats` and `startedFresh` have no event: read them with the devices.
- MDK sends no event for the chats a linked device is in. As White Noise's `ClosedChatsViewModel`, `chats` is told when a
  chat is joined or changes (`GroupJoined`, `GroupStateUpdated`) and when the devices change (after `devices`). It comes
  often: read `linkedDeviceChats` and `chatsClosedToLinkedDevices` again then, one read at a time.
- What `linkedDeviceChats` can say, and what not:
  - `closed` is MDK's list, with its `reason` (`accountDevicesOff`, `chatRelays`, `deviceLimitReached`) and the chat's
    `activation`. MDK says an empty list does not mean a new device reaches every chat: a chat whose requirements its key
    packages do not meet is not listed.
  - `arrived` and `waiting` are counted here: a chat has arrived when it holds as many of the account's devices
    (`devicesHere`) as the account has active devices that are not being removed (`devices`). MDK says neither which device
    is in a chat nor why one is not: `waiting` has no reason. It may still be added (for a week after the link, by the
    device that approved it), be offline, or not meet the chat's requirements. Do not claim which.
  - Chats the account left, was removed from, has not accepted yet, or that were disbanded are not listed, nor one whose
    members cannot be read now.
- MDK has no signal that another device has to come online, and no way to ask one. `checkLinkedDeviceChats` asks the
  relays only. The counts after a link that the new device shows are `chatProgress` of `deviceLinkSnapshot`.
- Read `deviceLinkRequests` when the app starts, after `accountsChanged`, and after `devicesChanged` with `link`. An account
  that cannot be read keeps the requests it had. Its requests are compared and answered in its own scope: switch to it.
- A prompt's id is of this run of the app. MDK keeps a finished one listed, but not a declined one.
- Send both choices of `linkDevice` on, without asking; they can be changed on the device's page. The approval asks for no
  name: the new device is "New device" until it is renamed. Names are trimmed here.
- An event of an unlink comes once. Afterwards `unlinked` in the account list says it ([accounts.md](accounts.md)): remind the
  user of it at each start. `removeAccount` is what is left to do.
- `beforeThisDevice`: ask whether the user still has that device, not whether it was them.
- Never say that the account's devices stopped whoever `compromiseWarning` is about.

## Refusals

MDK's refusals are `Runtime` with `device group refused: <reason>`. `deviceGroupRefusal(error)` gives the reason and
`userFacingError` the text (`src/i18n/userFacingError.ts`). `device_group_busy` passes: try again later.

## Privacy

Types with ids, names or the code have a `Debug` that shows their name only, and nothing here is logged.

## Screens

`src/features/devices/` shows all of it, translated from White Noise iOS's `Devices/` and the Mac's `Features/Devices/`.

| File | What it holds |
| --- | --- |
| `presentation.ts` | What the screens say from what MDK says: names, states, which request presents itself, the banner |
| `store.ts`, `useDeviceLinks.ts` | The app's one store: the open account's parts, the sheet on screen, other profiles' requests, unlinked notices |
| `DevicesOverlay.tsx` | Over every screen (`Overlay` in `screens.tsx`): follows the open account, presents the sheets, says an unlink |
| `DevicesPage.tsx`, `DeviceDetailSheet.tsx` | Settings → Devices, and one device |
| `CodeLinkSheet.tsx`, `codeLink.ts`, `CodeLinkParts.tsx` | Link a new device, by QR code ([device-linking-protocol.md](device-linking-protocol.md)) |
| `JoinLinkSheet.tsx` | Link this device, on a device that signed in with the key: a join by code, from the screen after the setup, the chat list's card or Linked devices |
| `NewDeviceOffer.tsx` | After a sign-in with the key: "Your chats are on your other device", once, in place of the chats (#422); then the chat list's card "Bring your chats over" while the device is not linked |
| `ApprovalSheet.tsx` | A request from outside a link by code: a sign-in to review, with "Scan its code", This was not me and Not now |
| `DeviceBanner.tsx` | The one item above the chat list, the most urgent first |
| `ImportedHistory.tsx` | The rule over the first live message after imported history, and the note while it comes |

Devices link by QR code only (Brian, 10 December 2026; `docs/ui-decisions.md` item 131). White Noise's screens that link by
MDK's emoji comparison (`NewDeviceLinkView.swift`, the comparison of `DeviceLinkApprovalView.swift`, `AddDeviceView.swift`,
the comparison behind "Signed in on another device?") are not built; the link by code and the join run MDK's pairing in
the back end. The offer after the setup, a screen here (#422), opens Link this device instead (#484).

- A request presents itself wherever the user is, unless another sheet is open. Closing it puts it away: it stays in the
  list and the banner, and presents itself again only when asked.
- Read what a command changed again after it; a read that fails keeps what was shown, and only a first failure is said.
- The unlinked notice comes once for each event, once each start, and at each change of the accounts for a profile still
  here that had no notice in this launch. Delete Everything removes the profile as the back end lists it then. When it does
  not go (an error, or `removed: false`), a toast says why and the notice comes back; when it goes, the wipe's report shows
  what was left undone (whitenoise-mac `ContentView.swift` onRemove).
- The conversation pane places `ImportedHistoryDivider` with `importBoundary(rows)` and shows `ChatHistoryReceivingNotice`
  above the messages.

## The fake

`setDevices(accountIdHex, change)` sets what an account's devices are and emits `devicesChanged`; `hearUnlink(accountIdHex)`
unlinks this device as MDK tells it. `fakeLinkedDevice`, `fakeSignIn` and `fakeLinkCode` make the parts. Nobody answers a link
on their own: tests say when it goes on. `chats` holds each chat's `devicesHere` and, when closed, its reason; the fake
counts them against `linkedDevices` as Rust does. `chatsAfterCheck` is what `checkLinkedDeviceChats` brings, and
`readiness` each chat's answer to `accountDevicesActivation`.
