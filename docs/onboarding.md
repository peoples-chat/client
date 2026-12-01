# Onboarding

`src/features/onboarding/`: the welcome, and creating a profile with a name, a text and a photo.

| File | What it holds |
| --- | --- |
| `Onboarding.tsx` | The welcome, and what it opens. `SignIn` is what "I already have an account" opens; without one the button is not there |
| `CreateProfile.tsx`, `ProfilePhotoField.tsx`, `CropEditor.tsx` | The form |
| `createIdentity.ts` | The form's state and its submission |
| `signUp.ts` | The sign-up as the app keeps it: longer than the screen, and over a restart |
| `signUpDraft.ts` | A submission that did not finish, in the device's storage. Never a key |
| `photo.ts`, `cropper.ts`, `sanitize.ts` | The photo (a 1024 px JPEG without metadata), and what is published of what was typed |
| `service.ts` | What it needs from the back end |
| `fakeService.ts` | That in memory, for tests and `tests/browser/onboarding/` |
| `terms.ts` | The documents to agree to. `null`: there are none, and the step is not shown |

## Connecting it

```tsx
const signUp = createSignUp({ service });
<SignUpProvider signUp={signUp}>
  <App accounts={signUp.accounts(source)} />
</SignUpProvider>
```

`signUp.accounts` holds back an account whose sign-up is not finished, so that it is not opened half made. The app shows
the onboarding once it has a source of accounts; until then it goes to the chats.

`service` is an `IdentityService` over these commands. Each call throws what `unwrap` throws.

| Call | Command |
| --- | --- |
| `listAccounts`, `removeAccount`, `createIdentity`, `readiness` | #213: `listAccounts`, `removeAccount` (throw when `removed` is false), `createIdentity`, `accountSetupReadiness` |
| `waitForSetup` | `waitForReadiness(() => readiness(accountRef), { signal })`. With `retry`, MDK's setup may have to be resumed first |
| `suggestName` | `random_profile_pseudonym` of MDK |
| `loadProfile`, `uploadPhoto`, `publishProfile` | `user_profile`, `upload_profile_image`, `publish_user_profile_using_account_relays` of MDK |

Another profile beside those there are: `<Onboarding addingProfile={{ onClose, onDone }} />`.
