# Accounts

`core/crates/domain/src/identity/accounts/` lists the accounts on this device, adds them, signs them in and out, removes them, exports their
keys and counts what is unread. Which account is active is the root's (`core/crates/domain/src/session/root/`), and only
the root's; the page shows its view (`src/app/session.ts`):
see [Who chooses the active account](#who-chooses-the-active-account) and [subscriptions.md](subscriptions.md).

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
| `createIdentity(profile)` | A new identity with that profile, or one MDK makes up: `{ account, scope, profile, readiness }`. MDK publishes it in the background |
| `accountSetupReadiness(accountRef)` | How far that is. Only `networkReady` can be invited |
| `resumeAccountSetup(accountRef)` | For a retry: starts MDK again while the setup is `localReady` or `publishing`, which resumes it after its bounded tries ended. `true` when it did |
| `loginRecoveringIncompleteSetup(nsec, acknowledge)` | Signs in with a private key after the setup answered `AccountSetupRecoveryRequired`, with the user's consent: `{ account, scope }`. Signing in is otherwise the setup's: [account-setup.md](account-setup.md) |
| `signOut(accountRef)` | Signs out and keeps the data: `{ outcome, next }` |
| `removeAccount(accountRef)` | Removes the account and its data: `{ removed, outcome, next }`. A signed-in one first leaves its groups and deletes its key packages. Can take a minute. Ask the user first |
| `removeAccountLocally(accountRef)` | Removes any account and its data from this device only, offline too: `{ removed: true, outcome: null, next }`. For an unfinished sign-up |
| `eraseAppData()` | Removes every account here only, empties the storage folder but for its lock file, deletes the notification choices, and starts the runtime again. Answers `next` (`onboarding`). Retry after a failure |
| `revealNsec(accountRef)` | The raw private key. Ask the user first: MDK marks the key as handled insecurely for good |
| `exportEncryptedSecretKey(accountRef, passphrase)` | The private key encrypted with a password (NIP-49). `EmptyPassphrase` without one |
| `openAccountAttention(channel)` | A subscription to `AccountAttention`. It belongs to no account |

`next` says where the app goes:

| `next.type` | Meaning |
| --- | --- |
| `stay` | The active account is signed in: the same one as before, or one the user switched to meanwhile |
| `choose` | None is active; one or more are signed in. The back end never moves into one, not even the only one left |
| `onboarding` | None is signed in |

## Events

| Event | Payload | When |
| --- | --- | --- |
| `accountsChanged` | `{ list }` | An account was added, removed, signed in or signed out, here or by another device |
| `accountScopeChanged` | `{ scope }` | A command above or an unlink changed the active account: a new one, the same one in a new scope after a failed change, or none when it was left. Not sent for `activateAccountScope` and `deactivateAccountScope`, which answer their caller |
| `accountRemoved` | `{ label, accountIdHex }` | An account left the device by any of the three commands. Rust has forgotten its chats' notification modes and the names it gave to others; the app root forgets the front end's keys for it (`forgetAccount`: hidden messages, developer mode) |

## Who chooses the active account

The root is the one owner, as `AccountExit.finishSigningOut` is in whitenoise-mac:

- It keeps the active account's id on the device (`settings.json`), and activates it again at the next start.
- It holds back an account whose sign-up or setup is not finished, until the user opens its chats (`Enter`).
- It follows `accountsChanged`: what is gone or signed out in that list is so for the session at once, and an active
  account that is not signed in any more is left, for the choice of a profile when one or more are signed in, else for
  onboarding. The "unlinked" notice stays over either. The back end sends that list before an `accountScopeChanged`
  without a scope, so that event needs nothing more. A new account in it waits for the flow that adds it, which reads the
  accounts once its setup is finished.
- When the user is to choose after a sign-out, it calls `deactivateAccountScope`, so that nothing the back end opened
  meanwhile stays active behind the choice.
- The back end only leaves an account that is going; it never activates another one in its place. Which account comes
  after a sign-out that leaves one is [ui-decision #23](ui-decisions.md).

## Rules

- Ignore a list whose revision is lower than that of one already shown. Revisions are decimal text: compare them as
  `BigInt`.
- One change runs at a time, the next waits. Switching accounts does not wait, and a switch during a change stands if its
  account is signed in when the change ends. The account that was signed out or removed is left, also if the user or a new
  page activated it again meanwhile.
- `listAccounts` leaves an active account that is not signed in: one that another device unlinked, or that a switch made
  active just as it was signed out or removed. While a change runs it leaves an unlinked one only.
- An account's scope closes before MDK signs it out or removes it. If that fails, it is activated again in a new scope,
  which `accountScopeChanged` brings.
- What MDK did stands even when the list cannot be read afterwards.
- `removed` is false when MDK stopped before the data was gone, as when a phone suspends the app. Show that it is still
  here and can be tried again. Otherwise the account is gone even if `outcome.localCleanup.completed` is false.
- A signed-out account cannot be activated (`UnknownAccount`); signing in with its key again brings it back. An unlinked
  one cannot be activated (`AccountUnlinked`): it can only be removed.
- A new account becomes the active one only once the runtime has brought it online.
- `createIdentity` answers `AccountSetupRetryRequired` when MDK resumed an earlier identity that is still being published.
- `displayName` is none when only the key is known. `pictureUrl` is the profile's, so not to be trusted.

## Secrets

Private keys and passwords are zeroized in Rust once they are used. The JSON they cross the boundary in is not: show a key
for a moment and let go of it, and empty the fields however a call ends. `reason` in an outcome is for diagnostics, never
for the screen or a log.

## Unread counts

An account is `ready` with its counts or `unavailable`, which is not zero. `badgeCount` is its own badge;
`applicationBadgeCount` is the app icon's, with the last known total of an account that is unavailable, or none when that
was never known.

Where the badge is written, always in Rust and never for a total that is not known:

| System | Where | What |
| --- | --- | --- |
| macOS | `desktop/shell.rs`, when the core says (`session/desktop/attention.rs`) | The Dock's badge, when it changes |
| Windows, Linux | the same | The window's title, "(3) peoples.chat" |
| iOS | the core's `notify/local/badge.rs`, `setBadgeCount` of the notify plugin | The icon's number: every total as it comes, one write after the other; a refusal (badges off) is no error |
| Android | nothing | There is no number to set: the launcher marks the icon while the app has notifications, and a read takes them away |

The own avatar that leads to the settings shows what is unread in the signed-in profiles other than the active one
(`elsewhere` of the core's attention, told again when another profile is active), as White Noise's profile switcher does
while it is closed; each row of the switcher has its count (`rowCount`). `setAccountUnread(accountIdHex, count)` of the
fake sets it.

Which profiles the switcher lists, the active one first, which are the "other profiles", which only their key brings back,
and which row is marked active or read-only come with the core's root view (`profiles`, `session/root/profiles.rs`) by
their refs; the settings show them with the accounts they read.

## The fake

`setAccounts([])` is a new install, `fakeAccount(id, npub, name)` makes an account, and `unlinkAccount(id)` unlinks one, as
nobody has heard yet: the next `listAccounts` leaves it. Its keys are not keys.
