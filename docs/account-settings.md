# Settings: account and appearance

`src/features/settings/account/`: the settings home, switching profiles, keys, signing out, wiping, erasing, appearance and
language.

| File | What it holds |
| --- | --- |
| `SettingsHome.tsx`, `pages.ts` | The list of the settings section, and its pages. Another feature adds its page to `pages.ts` |
| `Profiles.tsx` | The profile's name and key, the switcher, and "Choose a profile" |
| `AccountPage.tsx`, `Keys.tsx` | The account page, and reading and exporting keys |
| `AppearancePage.tsx`, `density.ts` | Theme, density, language. The chat list and the timeline read `useDensity().metrics` |
| `exit.ts` | Leaving an account, switching and erasing: longer than the screen that started it |
| `AccountOverlay.tsx` | What `exit.ts` shows, over every root screen (`Screens.Overlay`) |
| `wipeReport.ts` | What a wipe left behind |
| `rules.ts` | Names, marks, confirmations, and `backendAccounts` |
| `useAccounts.ts` | The account list and what is unread |

## Connecting it

The screens show accounts once the app's session has a source of them. `docs/onboarding.md` has the sign-up around it:

```tsx
<SignUpProvider signUp={signUp}>
  <App accounts={signUp.accounts(backendAccounts(backend))} />
</SignUpProvider>
```

Until then the account page says "No active account." `tests/browser/settings/` connects it to the fake.

## Rules

- After signing out or wiping, the user chooses the next profile, even when there is only one and the back end has made it
  active already. It is remembered over a restart.
- An account is left only when the back end says that it is signed out (`signOut`) or gone (`removed`).
- `reason` of an outcome is never kept or shown.
- A key that arrives when its screen is gone is dropped. Passwords are emptied however the export ends.
- While a profile is still to be chosen, the report of a wipe closes by its button only.
- Erasing is noted before it begins and until it is finished. A start in between shows Retry, and nothing else.
- Erasing signs each account out and then removes it, which is local: no group is left. An account whose cleanup did not
  finish fails the erasure, even if it is gone.
- The back end removes no signed-in account that cannot sign (`SecretNotFound`). Erasing is not offered while there is one,
  and an erasure that meets one ends, so that the app is not kept from its user. When `remove` in
  `src-tauri/src/accounts/mod.rs` takes MDK's local removal for such an account, `canErase` can go.
