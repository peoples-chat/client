# Onboarding

`src/features/onboarding/`: the welcome, creating a profile with a name, a text and a photo, and signing in with a key.

| File | What it holds |
| --- | --- |
| `Onboarding.tsx` | The welcome, and what it opens. "I already have an account" is there with a `SignInProvider`, or with a `SignIn` of its own |
| `link/LinkThisDevice.tsx`, `link/computer.ts` | Linking without the key. On a computer (a desktop build, at any width) it is the welcome itself, after any terms: the code at once, with "I am new here" and "Use my profile key" (#413). It opens a session on a relay, which ends when another way is picked and stops renewing after ten minutes without a scan |
| `CreateProfile.tsx`, `ProfilePhotoField.tsx`, `CropEditor.tsx` | The form |
| `createIdentity.ts` | The form's state and its submission |
| `signUp.ts` | The sign-up as the app keeps it: longer than the screen, and over a restart |
| `signUpDraft.ts` | A submission that did not finish, in the device's storage. Never a key |
| `photo.ts`, `cropper.ts`, `sanitize.ts` | The photo (a 1024 px JPEG without metadata), and what is published of what was typed |
| `service.ts` | What it needs from the back end |
| `fakeService.ts` | That in memory, for tests and `tests/browser/onboarding/` |
| `terms.ts` | The documents to agree to. `null`: there are none, and the step is not shown |
| `setup/signIn.ts` | The sign-in as the app keeps it: the import of a key, the setup under way, and which accounts are held back |
| `setup/accountSetup.ts` | One account's setup: its commands, its subscription, and what a step's screen stays on meanwhile |
| `setup/presentation.ts`, `setup/plans.ts` | What the checklist and the steps say and offer for a snapshot |
| `setup/StepLayout.tsx` | What the screens of the steps have in common |
| `relays/plan.ts`, `relays/findings.ts` | What a relay step offers and says |
| `relays/repair.ts`, `relays/draft.ts`, `relays/address.ts` | A proposal's changes entry by entry, the list the user edits, and which addresses may be in it |
| `relays/RelaysStep.tsx`, `RelayEditor.tsx`, `DiscoveryScreen.tsx` | The relay step, its editor, and the search on a relay the user names |
| `relays/recovery.ts`, `relays/RecoveryScreen.tsx` | The profiles that cannot be opened: their setup cannot be read, or they need their key again |
| `setup/SignInScreen.tsx`, `AccountSetupScreen.tsx`, `SetupStepScreen.tsx` | The key, the checklist, and the one step that waits for the user |
| `setup/nsec.ts`, `setup/defaultRelays.ts` | What is a private key; the default relays as they are shown (a test compares them with `deployment.rs`) |
| `BringPeople.tsx` | "Bring your people", step 2 of a sign-up on a phone (#397), and `AfterSignUp`, which shows it before the app |

## Bring your people (#397)

A profile made on a phone, by the first sign-up (not one added beside another), has two steps: Create profile says "Step 1
of 2", and "Bring your people", "Step 2 of 2", follows it. White Noise has no such step: its sign-up ends on the chat list.
"Send my invite link" makes a one-time invite and opens the share sheet in one tap (#393); "Add someone who is here" opens
that screen over the chat list (#392); "Do this later" and a link that was handed on lead to the chat list. A cancelled
share sheet stays on the step. "Start a group" waits for group links. A computer (a window two columns wide) has no step:
the list opens with its pane (#396). A profile made from an invite (#398) will have none either.

`signUp.bringPeople` (`signUpDraft.ts`, key `onboarding.bringPeople`) keeps which account owes the step. It is read once
when the app starts: a step that was owed is owed once more, and the start after that forgets it. So a restart during the
step returns to it once, and not again.

## Rules of the relay step and of recovery

- A suggestion and an edit only propose. The proposal is shown entry by entry and approved at the revision it was shown at.
- A proposal is approved only when its changes tell of every published entry, the event's content stays, and every relay in it
  is a public `wss` address. Otherwise it is edited, or discarded.
- Editing a proposal withdraws it first, after a question. A manual review has nothing to withdraw: it is edited at once.
- The editor's list stays while the step is open, also when it could not be proposed.
- A profile whose setup cannot be read is removed in two steps when it is signed in: `recoverOnboarding`, which signs it out on
  this device, then `removeAccount`. Removed at once it would leave its chats and withdraw its KeyPackages, and the question
  says that published data stays.

## Connecting it

`src/app/ConnectedApp.tsx` does, and nothing else in the app. `src/main.test.tsx` starts the app as `main.tsx` does and fails
when a screen has lost its source.

`signUp.accounts` holds back an account whose sign-up is not finished, so that it is not opened half made, and
`signIn.accounts` one whose setup is not finished, cannot be read, or whose chats the user has not opened yet. The source
they are given names accounts by what `session.setActiveAccount` takes.

`createSignIn({ backend, linksDevices: true, onSetupFinished })`, as devices can be linked after a setup: the notice about
this device is acknowledged without a screen. `onSetupFinished` tells the device store (`noteSetupFinished`) once the chats
of an account set up here are opened; while MDK's first sign-in check finds an earlier sign-in and this device has no device
group, the chat list then asks "Signed in on another device?" and Link This Device opens the link flow and starts it, as
White Noise's `ChatsListView` does. A setup that was under way when the app ended is shown again when it starts.

`backendService.ts` is the `IdentityService` over these commands. Each call throws what `unwrap` throws.

| Call | Command |
| --- | --- |
| `listAccounts`, `removeAccount`, `createIdentity`, `readiness` | #213: `listAccounts`, `removeAccount` (throw when `removed` is false), `createIdentity`, `accountSetupReadiness` |
| `waitForSetup` | `waitForReadiness(() => readiness(accountRef), { signal })`. With `retry`, `resumeAccountSetup` first: MDK's bounded tries may have ended, and its start resumes the journaled setup (#943) |
| `suggestName` | `randomProfilePseudonym` |
| `loadProfile`, `uploadPhoto`, `publishProfile` | `personProfile` (its `profile`), `uploadProfileImage`, `publishUserProfile`: see [people.md](people.md) |

Another profile beside those there are: `<Onboarding addingProfile={{ onClose, onDone }} />`.
