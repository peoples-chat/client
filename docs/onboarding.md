# Onboarding

`src/features/onboarding/`: the welcome, creating a profile with a name, a text and a photo, and signing in with a key.

| File | What it holds |
| --- | --- |
| `Onboarding.tsx` | The welcome, and what it opens. "I already have an account" is there with a `SignInProvider`, or with a `SignIn` of its own |
| `link/LinkThisDevice.tsx`, `link/computer.ts` | Linking without the key. On a computer (a desktop build, at any width) the welcome's "I already have a profile" opens it: the code at once, with "I am new here" and "Use my profile key" (#413). It opens a session on a relay, which ends when another way is picked and stops renewing after ten minutes without a scan |
| `CreateProfile.tsx`, `ProfilePhotoField.tsx`, `CropEditor.tsx` | The form |
| `createIdentity.ts` | The form as the screen uses it: the core's view of the sign-up, the field's text, and the photos this page chose |
| `signUp.ts` | The sign-up as the app keeps it: longer than the screen. The core runs it and keeps its journal (`identity/sign_up/`) |
| `bringPeopleStep.ts` | Which account owes "Bring your people" |
| `photo.ts`, `cropper.ts`, `sanitize.ts` | The photo (a 1024 px JPEG without metadata), and what is published of what was typed |
| `service.ts` | The account and profile types the form shares with the app |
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

`signUp.bringPeople` (`bringPeopleStep.ts`, key `onboarding.bringPeople`) keeps which account owes the step. It is read once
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

The core's root (`core/crates/domain/src/session/root/`) holds back an account whose sign-up is not finished, so that it
is not opened half made, and one whose setup is not finished, cannot be read, or whose chats the user has not opened yet.
It chooses the setup the sign-in shows, which `createSignIn` follows through the session; opening the chats sends it
`Enter`. `signUp.restore` runs before the root reads anything, so the form shows at once after a restart.

`createSignIn({ backend, linksDevices: true })`, as devices can be linked: the notice about this device is acknowledged
without a screen. `onSetupFinished` is called once the chats of an account set up here are opened. White Noise's
`ChatsListView` then asks "Signed in on another device?" and links by MDK's emoji comparison; devices link by QR code only
(`docs/ui-decisions.md` item 131), so the app passes no `onSetupFinished` and asks nothing. A setup that was under way when the app ended is shown again when it starts.

The sign-up runs in the core (`core/crates/domain/src/identity/sign_up/`), with its journal in a file of the device's
folder. The page follows it and sends it what the user does:

| Command | What it does |
| --- | --- |
| `openSignUp` | The sign-up's view, and each change of it |
| `restoreSignUp` | Reads what an earlier run left, once, before the accounts are shown. A transient failure is an error, and the next read asks again |
| `sendSignUp` | What the user did: an edit, a photo, a submission, starting over, discarding a journal that cannot be read, holding an invite. The answer has the view, and the account to open once a submission finished |
| `signUpPhoto` | The photo the view's `photo` stands for, which the page did not choose in this run |

The core takes the steps with MDK: `createIdentity`, `resumeAccountSetup` and `accountSetupReadiness` (every 250 ms, up to
60 s), `uploadProfileImage`, `publishUserProfile`, and the note to self. The fake's copy of it (`src/backend/fake/signUp.ts`)
sends through the fake's commands, so a test holds, refuses and counts each.

Another profile beside those there are: `<Onboarding addingProfile={{ onClose, onDone }} />`.
