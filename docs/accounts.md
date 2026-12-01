# Accounts

`src-tauri/src/accounts/` lists the accounts on this device, adds them, signs them in and out, removes them, exports their
keys and counts what is unread. Which account is active is the session's: see [subscriptions.md](subscriptions.md).

| File | What it holds |
| --- | --- |
| `mod.rs` | `Accounts`: the commands' work, and where the app goes after it |
| `roster.rs` | The one owner of the account list |
| `attention.rs` | Unread counts and the app icon's badge |
| `types.rs` | What crosses the boundary |

## Commands

All fail with an `OpenError`. `accountRef` is a label, a hex id or an `npub`. `scope` is none when the user switched to
another account meanwhile, or the page was replaced.

| Command | What it does |
| --- | --- |
| `listAccounts()` | `{ revision, accounts }` |
| `restoreAccount(preferredAccountIdHex)` | Activates the account the app was left with, or the first that is signed in: `{ list, next }`. Call it when a page starts. The active account stays active |
| `createIdentity(profile)` | A new identity with that profile, or one MDK makes up: `{ account, scope, profile, readiness }`. MDK publishes it in the background |
| `accountSetupReadiness(accountRef)` | How far that is. Only `networkReady` can be invited |
| `login(nsec)` | Signs in without the interactive setup: `{ account, scope }`. Private keys only. With it: [account-setup.md](account-setup.md) |
| `loginRecoveringIncompleteSetup(nsec, acknowledge)` | The same after `AccountSetupRecoveryRequired`, with the user's consent |
| `signInAccount(accountRef)` | Signs a signed-out account in again: `{ account, scope }` |
| `signOut(accountRef)` | Signs out and keeps the data: `{ outcome, next }` |
| `removeAccount(accountRef)` | Removes the account and its data: `{ removed, outcome, next }`. Can take a minute. Ask the user first |
| `revealNsec(accountRef)` | The raw private key. Ask the user first: MDK marks the key as handled insecurely for good |
| `exportEncryptedSecretKey(accountRef, passphrase)` | The private key encrypted with a password (NIP-49). `EmptyPassphrase` without one |
| `openAccountAttention(channel)` | A subscription to `AccountAttention`. It belongs to no account |

`next` says where the app goes:

| `next.type` | Meaning |
| --- | --- |
| `stay` | The active account is signed in: the same one as before, or one the user switched to meanwhile |
| `switched` | `next.scope` is the active account now: it is the only one left |
| `choose` | None is active; several are signed in |
| `onboarding` | None is signed in |

## Events

| Event | Payload | When |
| --- | --- | --- |
| `accountsChanged` | `{ list }` | An account was added, removed, signed in or signed out |
| `accountScopeChanged` | `{ scope }` | A command above or an unlink changed the active account. Not sent for `restoreAccount`, `activateAccountScope` and `deactivateAccountScope`, which answer their caller |

## Rules

- Ignore a list whose revision is lower than that of one already shown. Revisions are decimal text: compare them as
  `BigInt`.
- One change runs at a time, the next waits. Switching accounts does not wait, and a switch during a change stands if its
  account is signed in when the change ends. The account that was signed out or removed is left, also if the user or a new
  page activated it again meanwhile. With one account left, a switch that is still under way then fails with `scopeClosed`,
  and `accountScopeChanged` brings that account.
- `listAccounts` leaves an active account that is not signed in: one that another device unlinked, or that a switch made
  active just as it was signed out or removed. While a change runs it leaves an unlinked one only.
- An account's scope closes before MDK signs it out or removes it. If that fails, it is activated again in a new scope,
  which `accountScopeChanged` brings.
- What MDK did stands even when the list cannot be read afterwards.
- `removed` is false when MDK stopped before the data was gone, as when a phone suspends the app. Show that it is still
  here and can be tried again. Otherwise the account is gone even if `outcome.localCleanup.completed` is false.
- A signed-out account cannot be activated (`UnknownAccount`), an unlinked one neither that nor signed in
  (`AccountUnlinked`): it can only be removed.
- A new account becomes the active one only once the runtime has brought it online.
- `createIdentity` answers `AccountSetupRetryRequired` when MDK resumed an earlier identity that is still being published.
- The front end keeps the active account's id on the device, for `restoreAccount`.
- `displayName` is none when only the key is known. `pictureUrl` is the profile's, so not to be trusted.

## Secrets

Private keys and passwords are zeroized in Rust once they are used. The JSON they cross the boundary in is not: show a key
for a moment and let go of it, and empty the fields however a call ends. `reason` in an outcome is for diagnostics, never
for the screen or a log.

## Unread counts

An account is `ready` with its counts or `unavailable`, which is not zero. `badgeCount` is its own badge;
`applicationBadgeCount` is the app icon's, with the last known total of an account that is unavailable, or none when that
was never known.

## The fake

`setAccounts([])` is a new install, `fakeAccount(id, npub, name)` makes an account, and `unlinkAccount(id)` unlinks one, as
nobody has heard yet: the next `listAccounts` leaves it. Its keys are not keys.
