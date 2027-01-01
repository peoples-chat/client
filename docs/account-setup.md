# Account setup

Signing in with a private key: the checks an account goes through before it can chat, their repairs and their recovery.
MDK keeps the setup on disk, so it goes on after a restart. The welcome and creating a profile are in
[onboarding.md](onboarding.md).

| File | What it holds |
| --- | --- |
| `core/crates/domain/src/identity/onboarding/mod.rs` | The commands' work, what is done without a screen, and the subscription |
| `core/crates/domain/src/identity/onboarding/types.rs` | What crosses the boundary |
| `src/backend/fake/onboarding.ts` | The fake's saved setups |

## Commands

`accountRef` is a label, a hex id or an `npub`. All fail with an `OpenError`. `OnboardingActionUnavailable` means the setup
does not offer that, or not any more: show the latest snapshot. Commands without an answer below give the new
`OnboardingSnapshot`.

| Command | What it does |
| --- | --- |
| `listOnboarding()` | The accounts that cannot be used yet: `unfinished` with their snapshot, `recoveryRequired`, or `unreadable` this time |
| `beginOnboarding(nsec)` | Signs in and makes the account the active one: `{ account, scope, snapshot }`. Nothing is published yet. Without a snapshot there is no setup to show |
| `signIn(nsec, answer)` | The same for the key form. What the user has to decide comes back as `{ type: "asks", question }`: `removeUnlinked` (another device unlinked this one) or `recover` (the setup here cannot be read). Sign in again with the question as `answer` to go on: the core removes the account here and begins again, or resets the setup (`{ type: "recovered", signedIn }`). Otherwise `{ type: "begun", begun }` |
| `onboardingSnapshot(accountRef)` | The saved setup, or `null` |
| `onboardingRecoveryRequired(accountRef)` | Whether it cannot be read: a boolean |
| `openOnboarding(scopeId, channel)` | A subscription to the active account's `OnboardingSnapshot`. Open it only when there is a setup |
| `advanceOnboarding(accountRef, acknowledgeSingleDevice)` | Runs the checks as far as they go without the user |
| `runOnboarding(accountRef)` | Runs the pending checks only |
| `retryOnboardingStep(accountRef, step)` | Checks a step and those after it again, or finishes an approved publication |
| `continueOnboardingWithout(accountRef, step)` | Skips `profile` or `follows` |
| `setOnboardingDiscoveryRelays(accountRef, discoveryRelays)` | Looks for the account's settings on these 1 to 16 relays only. Publishes nothing |
| `searchOnboardingDefaultRelays(accountRef)` | The same on the app's relays |
| `proposeOnboardingRecommendedRelays(accountRef, step)` | Proposes the recommended relays beside those that are there |
| `proposeOnboardingRelays(accountRef, step, readRelays, writeRelays)` | Proposes an edited list of at most 16 relays. Inbox relays are `readRelays`, with no `writeRelays` |
| `proposeOnboardingRelayRepair(accountRef, step)` | Proposes the smallest repair. A `manualReview` cannot be approved |
| `proposeOnboardingProfile(accountRef, profile)`, `proposeOnboardingFollows(accountRef, follows)` | Propose a profile, or the hex ids of the people followed |
| `useOnboardingRecommendedRelays(accountRef, step)`, `saveOnboardingProfile(accountRef, profile)` | Propose and approve in one press |
| `approveOnboardingRepair(accountRef, revision, recoveryEpoch, acceptInconclusiveCheck)` | Publishes the proposal |
| `cancelOnboardingRepair(accountRef)` | Withdraws a proposal that was not approved |
| `acknowledgeOnboardingSingleDevice(accountRef, revision, recoveryEpoch)` | Continue anyway, for the notice about this device |
| `cancelOnboarding(accountRef)` | Cancels the sign-in at any step: `{ next }`. The account stays here, signed out |
| `openAccountSetup(scopeId, linksDevices, channel)` | Follows the active account's setup as its screens show it (`SetupView`), and goes on with it: the checks run as far as they go without the user. Again after the updates were lost |
| `sendAccountSetup(accountIdHex, command)` | A `SetupCommand` for the setup that is followed, with the checks after it: `{ done, view }`. Not done while something runs, nothing follows the setup, or the sign-in was cancelled |
| `cancelAccountSetup(accountIdHex)` | Cancels the sign-in, unless something runs: `{ next, view }`, `next` being `null` when it was not cancelled |
| `refreshAccountSetup(accountIdHex)` | Reads the setup again, also while nothing follows it: a `SetupView`, or `null` when there is none |
| `recoverOnboarding(accountRef, acknowledgeLatestOnlyEvidence)` | Resets a setup that cannot be read: `{ recoveryEpoch, next }`. The account is signed out and needs its key again |
| `enteredRelay(text)` | The relay address the user typed, as it is proposed, with its host: a `ShownRelay`, or `null` when it is not one public relay's. Never fails |
| `checkRelayDraft(step, draft)` | What the list of relays the user edited proposes (`{ type: "selection", reads, writes }`), or the first thing wrong with it, with the entry's `index` where there is one. Never fails |
| `recoveryProfiles()` | The profiles to show before the key form: `broken` (the setup cannot be read) and `ready` (signed out, they need only their key; also one reset here that could not be listed since), each `{ account, name, address }` with what its owner published |
| `recoverProfile(accountIdHex)` | Resets a broken profile's setup: it is signed out here and moves to `ready` |
| `removeBrokenProfile(accountIdHex)` | Removes a broken profile from this device. A signed-in one is reset first, so nothing published changes. `OnboardingActionUnavailable` when its setup can be read again; refused for the account in use and one without its key here |

`next` and the events are those of [accounts.md](accounts.md). `accountsChanged` also comes when a setup is finished.

## Rules

- A snapshot's `steps` are in the order they are checked. Offer only the `actions` of a step.
- The screens follow the setup with `openAccountSetup` and send it commands with `sendAccountSetup`. The core runs
  `advanceOnboarding` when a screen connects and after each other command that did not finish it, one command at a time.
  That goes on with what a restart interrupted, skips the people the user follows (nobody is asked about them while
  signing in) and, with `linksDevices`, acknowledges the notice about chats on this device. Pass that only where the user
  can link devices after the setup.
- A `SetupView` has the latest `snapshot`, the `settled` one a running command started from, what is `running`, the
  `failure`, whether it `waitsForPerson` and whether it `canFinish`, the step to `review` and whether it `needsCheckAgain`.
  Its `version` counts its changes: show no older one. Whether the updates reach the screen, and the step the user is
  reviewing, are the screen's.
- Show a step as its `check` says, and a step without a form of its own that `failed` with its `lines`, not its raw
  findings. The profile's screen offers what the snapshot's `profilePlan` says. The notice about this device names the
  day another installation published with `otherPublishedAt`, when there is one.
- An approval and an acknowledgement take the `revision` and the `recoveryEpoch` (`null` too) of the snapshot the user saw.
  MDK refuses any other.
- Show a relay step's lists as the snapshot has them, not the raw addresses: a proposal's `relays` (each once, with
  `reads` and `writes`), whether it is `valid`, and its `draft` to edit; a `relayRepair`'s `rows`, whether it is
  `approvable`, its `draft`, and whether replacing it with the defaults `differsFromDefaults`; the snapshot's
  `defaultRelays`. Each relay is a `ShownRelay`: its `shown` text, its host as `name`, and whether it is `invalid`.
- A relay step offers and says what its `relayPlan` has: the `offers` (the `primary` action and the `secondary` ones),
  those that are `asksFirst`, whether it is `stuck` or `editsDirectly`, its `status`, `title`, `explanation` and
  `findings`, what its action publishes (`publication`), the `lists` to show and whether the proposal is `inconclusive`.
  After the screen's own edit failed, or its editor's draft did, offer `editFirst` instead and tell of the failure.
- A proposal that is `inconclusive` is never published in one press. Ask the user to accept the risk, then approve it with
  `acceptInconclusiveCheck`.
- Revisions are decimal text, ordered within one `recoveryEpoch`. Over the subscription comes a newer one only. A command's
  answer can be older than what came meanwhile: ignore one with a lower revision in the same epoch.
- A setup with `cancellationPending` takes nothing but `cancelOnboarding` again: a screen that finds one cancels it with
  `cancelAccountSetup`.
- `cancelOnboarding` and `recoverOnboarding` leave the account first, so its scope and subscription are closed. One that fails
  comes back in a new scope (`accountScopeChanged`), if the account is still signed in. `cancelOnboarding` also works on a
  finished setup, and signs the account out: do not offer it for an account in use.
- After `beginOnboarding` failed, read `listOnboarding`: the account may need a recovery. `AccountUnlinked` means it has to be
  removed here first, `DuplicateIdentity` that it is signed in already, `AccountSetupRecoveryRequired` that
  `loginRecoveringIncompleteSetup` is the way on. `signIn` asks about the first and the last, and takes those steps.
- Once the setup is ready, open the chats without a press if nobody was asked anything while it was shown: no step to
  review, no failure, no "Check Again" (`opensByItself`, UI spec U28). Otherwise wait for **Open Chats**.
- Commands on one account run one after the other in MDK, and one can take a minute. Disable the buttons while something
  is `running`, and keep a step's screen on the `settled` snapshot: MDK passes through states that look like failures.

## Privacy

The key is zeroized in Rust once it is used; empty its field however the call ends. Snapshots hold relays, profiles and the
names other apps gave themselves (`client`: plain text, to be trusted for nothing). None of it is logged, and `{:?}` shows
type names only.

## The fake

Checks in the fake find everything in order and stop at the notice about this device. `setOnboarding(accountIdHex, setup)`
shows any other setup and tells who follows it; `"recoveryRequired"` is one that cannot be read. `fakeOnboarding(id,
{ relays: "needsInput" })`, `fakeOnboardingStep` and `fakeOnboardingProposal` make them. A key is for the account whose setup
was cancelled or reset, or else for a new one.
