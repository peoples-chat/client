# Settings: account and appearance

`src/features/settings/account/`: the settings home, switching profiles, keys, signing out, wiping, erasing, appearance and
language.

| File | What it holds |
| --- | --- |
| `SettingsHome.tsx`, `pages.ts` | The list of the settings section, and its pages. Another feature adds its page to `pages.ts` |
| `pageIds.ts` | Where a page's row is: on the home, on the profile (`keys`), or under More settings (`more`) |
| `MoreSettingsPage.tsx` | More settings: Notifications, Chats and storage, then "Advanced" with Erase last |
| `Profiles.tsx` | The profile's name and key, the switcher, and "Choose a profile" |
| `ProfileKeyPage.tsx`, `Keys.tsx` | The profile key page, and reading and exporting keys |

## Where things are (the revised 1.8.1, 1.8.2 and 2.1.1, #1001)

- The home's top row opens the profile; its QR icon opens the code. The profile page ends with Profile key, Sign out and
  Delete profile.
- The home's last row, More settings, holds Notifications and Chats and storage, then "Advanced": Relays, Quarantined
  groups, Developer tools and Erase app data. Diagnostics, which the task also puts there, is not offered (#1021).
- A page reached from another page is opened with `navigation.select(id, parent)` (or `openSettingsPage`): back leads to the
  parent, on a phone's stack and in the pane beside the list.
- On a computer the rail has no settings icon: the avatar opens the settings, and is ringed while they are open.
| `AppearancePage.tsx`, `density.ts` | Theme, density, language. The chat list and the timeline read `useDensity().metrics` |
| `exit.ts` | Leaving an account, switching and erasing: longer than the screen that started it |
| `AccountOverlay.tsx` | What `exit.ts` shows, over every root screen (`Screens.Overlay`) |
| `wipeReport.ts` | What a wipe left behind |
| `rules.ts` | Names, marks, confirmations, and `backendAccounts` |
| `useAccounts.ts` | The account list and what is unread |

## Connecting it

`src/app/ConnectedApp.tsx` gives the session `backendAccounts`, with the onboarding around it (`docs/onboarding.md`).

## Rules

- After signing out or wiping, the user chooses the next profile, even when there is only one and the back end has made it
  active already. It is remembered over a restart.
- An account is left only when the back end says that it is signed out (`signOut`) or gone (`removed`).
- `reason` of an outcome is never kept or shown.
- A key that arrives when its screen is gone is dropped. Passwords are emptied however the export ends.
- Exporting the key: see [key-export](key-export.md).
- While a profile is still to be chosen, the report of a wipe closes by its button only.
- Erasing is noted before it begins and until it is finished. A start in between shows Retry, and nothing else.
- Erasing signs each account out and then removes it, which is local: no group is left. An account whose cleanup did not
  finish fails the erasure, even if it is gone.
- The back end removes no signed-in account that cannot sign (`SecretNotFound`). Erasing is not offered while there is one,
  and an erasure that meets one ends, so that the app is not kept from its user. When `remove` in
  `src-tauri/src/accounts/mod.rs` takes MDK's local removal for such an account, `canErase` can go.
