# Remote signer (NIP-46)

An account can sign with a remote signer: an app or service that holds the key and signs on request, over relays. MDK
owns all of it: the session, its transport, its credentials and the grants it asks for. `core/crates/domain/src/api/nip46.rs`
has the commands, `core/crates/domain/src/identity/nip46/` their types and the pairings under way.

| File | What it holds |
| --- | --- |
| `nip46/mod.rs` | What crosses the boundary, the pairings under way, and an account's status as White Noise shows it |
| `nip46/flow.rs` | The pairing a screen shows (`RemoteSignerPairing.kt`, `RemoteSignerApproval.kt`): choose, link, review, connecting or code, browser check, signing in, failed. MDK's reasons as the user is told them, and the grants by group |
| `nip46/flow_tests.rs` | The flow with MDK's steps scripted |
| `api/nip46_flow.rs` | The flow over the pairing commands below |
| `nip46/tests.rs` | Over a real runtime, with a fake signer on a relay in the test process |
| `core/crates/tauri/src/ipc_tests/nip46.rs` | The commands on the wire, through Tauri |

Translated from White Noise for Android (`state/RemoteSignerStatus.kt`, `RemoteSignerAccounts.kt`,
`AppStateRemoteSigners.kt`, `AppStateExternalSigners.kt`; `ui/onboarding/remotesigner/RemoteSignerPairing.kt`,
`RemoteSignerApproval.kt`) and MDK v0.19.0's `crates/marmot-uniffi/src/nip46.rs`.

## Pairing

A pairing is an MDK session that no account has yet. Its id is of this run of the app only.

The screen follows one flow, `openRemoteSignerFlow(repair, link)`, and sends it what the user does,
`sendRemoteSignerFlow(command)`: `choose`, `submitLink`, `linkEdited`, `approve`, `retry`, `approvalFinished`, `back`.
Opening it again begins a new one and ends the pairing of the one before; letting the subscription go ends its pairing,
unless it is signing in. `repair` is the account that pairs again: a signer for another account is refused before it is
given the pairing. `link` is a bunker link from the key field, which goes straight to its review. The flow reads the
status every half second while it connects, for a browser check, and keeps a check the user finished from coming back.
The view's `linkField` changes when the screen empties the link's field: going back from it, or when a link was spent.
The steps below are what the flow does; no screen calls them.

1. `startRemoteSignerPairing(method)` with `{ type: "bunkerLink", link }` (a `bunker://` link from the signer) or
   `{ type: "connectionCode" }` (a `nostrconnect://` code this app makes). Offline. Answers `{ pairingId, permissions }`.
2. Show `permissions` (MDK's 15 grants, version 1), then `approveRemoteSignerPairing(pairingId, permissions)` with exactly
   them.
3. For a connection code, `remoteSignerPairingOffer(pairingId)`: the link to show as a QR code. MDK listens before it
   answers. It holds the pairing's secret.
4. `connectRemoteSignerPairing(pairingId)`: pairs and checks the signer's account, and answers its hex id. Up to 90
   seconds. Meanwhile read `remoteSignerPairingStatus(pairingId)` every half second, as White Noise does, for a browser
   check (`approval`).
5. `signInWithRemoteSigner(pairingId)` makes the account (or brings it back) and the active one, as a key would. Or
   `pairRemoteSignerAgain(pairingId, accountRef)` gives an existing account the new pairing in place of its old one.

`cancelRemoteSignerPairing(pairingId)` ends a pairing at any step and interrupts its `connect`. Once an account has the
session, the pairing is gone from here, and is never cancelled from here.

| Command | What it does |
| --- | --- |
| `startRemoteSignerPairing(method)` | Starts a pairing. A link that is not `bunker://`, or that MDK cannot use, is `invalid` |
| `approveRemoteSignerPairing(pairingId, permissions)` | Approves the reviewed grants. Any other set is `permissionApprovalRequired` |
| `remoteSignerPairingOffer(pairingId)` | The `nostrconnect://` link (`SecretText`). `invalid` for a bunker link |
| `connectRemoteSignerPairing(pairingId)` | Pairs; answers the account's hex id. Changes no account |
| `remoteSignerPairingStatus(pairingId)` | `Nip46Status`, read locally |
| `completeRemoteSignerPairingApproval(pairingId, requestId)` | The user is back from the signer's page. A stale request is ignored |
| `cancelRemoteSignerPairing(pairingId)` | Ends it. One not known any more is ended already |
| `signInWithRemoteSigner(pairingId)` | `SignedInAccount`. Only for a pairing whose `connect` answered (`ready`); else `unavailable`, and it stays |
| `pairRemoteSignerAgain(pairingId, accountRef)` | Only with the account's own signer: another is `mismatch`, and changes nothing |

A pairing that is not known (ended, or handed to an account) is `Nip46` `cancelled`, as MDK says of a cancelled session.

## An account's signer

Every account with `externalSigning` signs with a remote signer: this app has no other external signer. Its session is
MDK's; the commands read it back from MDK's memory or storage (`nip46_resume`), contacting nobody.

| Command | What it does |
| --- | --- |
| `remoteSignerStatus(accountRef)` | `RemoteSignerAccountStatus`, or none for an account with a key of its own. Read it every two seconds while shown |
| `reconnectRemoteSigner(accountRef)` | Connects again. The status tells how that went |
| `reviewRemoteSignerPermissions(accountRef)` | The grants to review again, for `permissionReview`, by group (`Nip46Review`) |
| `approveRemoteSignerPermissions(accountRef, permissions)` | Approves them and reconnects |
| `completeRemoteSignerApproval(accountRef, requestId)` | The user is back from the signer's page, for `approvalNeeded` |
| `disconnectRemoteSigner(accountRef)` | Asks the signer to forget this device and erases the pairing here, whether or not the signer answered. The account stays; `pairingEnded` |
| `removeRemoteSigner(accountRef)` | Erases the pairing here without asking the signer. The account and its history stay |

`RemoteSignerAccountStatus` is `{ health, needsAttention, canDisconnect, approval, actions, generation }`. `health` is White
Noise's projection of MDK's status:

| `health` | When |
| --- | --- |
| `paired` | Ready, or idle without an error: it connects on the next signing request |
| `connecting`, `reconnecting` | Under way (a browser check without page or request counts as connecting) |
| `approvalNeeded` | The signer asks for a check in the browser; `approval` has its page |
| `permissionReview` | The grants changed; review and approve them again |
| `unreachable` | The signer or its relays did not answer, or the session could not be read back |
| `declined` | The signer declined the last request |
| `disconnected` | The connection was interrupted, or the signer answered for another account |
| `pairingEnded` | Disconnected, signed out, or cancelled: pair again |

`needsAttention` is all but `paired`, `connecting` and `reconnecting`; `canDisconnect` all but `pairingEnded`. `actions`
is what the settings offer, as White Noise's `RemoteSignerAccountActions`: the way back that fits the state (Retry, the
check's page and "I've finished", Review, Pair again), then Disconnect when there is a pairing. A check whose page is not
https offers Retry. The page shows "I've finished" only once it opened the check's page.

## Browser checks

`approval` is `{ url, host, requestId }`. `host` is the page's host for an `https` page, and null for anything else: such
a page is never opened (White Noise ends the pairing with "unsupported"). The URL can carry a token: it is not logged.

## Events

None. MDK says nothing when a session's status changes; the screens read the status while they show it, as White
Noise's do (`AppStateRemoteSigners.kt`, `RemoteSignerApproval.kt`). An account signed in or paired again is announced
with `accountsChanged` and `accountScopeChanged`, as any other.

## Errors

`Nip46` with MDK's reason (see [ipc.md](ipc.md)); `UnknownAccount`; the runtime's errors. Nothing of a session is
logged: `Debug` of every type here shows its name only, links and offers are `Zeroizing` or `SecretText`.

## Secrets

MDK stores a session's connection key and record through the account secret store (#911): files in debug builds on
computers, the platform keychain otherwise. Nothing here writes them.

## Screens

Translated from White Noise for Android's `ui/onboarding/remotesigner/` and `ui/settings/RemoteSignerAccountSection.kt`.

| File | What it holds |
| --- | --- |
| `src/features/onboarding/remoteSigner/failure.ts` | Why a pairing stopped, in the user's words (`RemoteSignerFailure.kt`) |
| `src/features/onboarding/remoteSigner/grants.ts` | The groups and grants in plain words; one not known is shown as it is, under Other |
| `src/features/onboarding/remoteSigner/RemoteSignerFlow.tsx` | The screen over the core's flow. Its way in is "Use a remote signer" under the key field, or a `bunker://` link put in it: from the start and from adding a profile alike. It keeps the link's text, and opens the app with the account the flow signed in with |
| `src/features/settings/account/RemoteSigner.tsx` | In place of the private key in Account: who holds the key, the signer's status (read every two seconds while shown) and the way back that fits it |

A browser check's page is opened only when it is `https`, and "I've finished" is offered only once it was opened. A link
that was used leaves the clipboard, and a copied connection code leaves it after a minute.

## Left out

- Amber (NIP-55, the Android signer app): decided not yet.
- Scanning a bunker link with the camera, and the connection code as a QR code: the app's scanner reads profiles only,
  and its QR code holds up to 180 bytes, where a connection code has several hundred. The code is copied instead.
- The account switcher's "Remote signer needs attention".
- White Noise's list of accounts that signed in with a remote signer (`rememberedRemoteSignerAccounts`): it keeps an
  Amber account apart from a remote-signer one. Without Amber every external account is a remote-signer one, so an
  account without a session is `pairingEnded`.
