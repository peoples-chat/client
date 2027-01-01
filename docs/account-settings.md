# Settings: account and appearance

`src/features/settings/account/`: the settings home, switching profiles, keys, signing out, wiping, erasing, appearance and
language.

| File | What it holds |
| --- | --- |
| `SettingsHome.tsx`, `pages.ts` | The list of the settings section, and its pages. Another feature adds its page to `pages.ts` |
| `pageIds.ts` | Where a page's row is: on the home, or on another page, such as Blocked (`blocked`) on Privacy, or Relays and servers on Advanced |
| `AdvancedPage.tsx`, `advancedPages.ts` | Advanced: its rows, Other profiles, then Delete my profile and Erase everything |
| `Profiles.tsx` | The profile's name and key, the switcher, and "Choose a profile" |
| `ProfileKeyPage.tsx`, `Keys.tsx` | The profile key page and the signer app's page, and reading and exporting keys |

## Where things are (UI spec U13, #415)

- The home's top row opens the profile; its QR icon opens the code. The profile page ends with Back up your profile
  (#410, UI spec U8: whether the key was backed up) and Sign out, the one way out there (#428, UI spec U24).
- Sign out's sheet (board 7.9.12) has two choices in words, in place of White Noise's switch "Wipe Local Data": "Keep my
  chats on this device" (first, and chosen) signs out (`signOut`); "Remove my chats from this device" asks for the
  profile's name and removes it (`removeAccount`). Where the key is on this device and this device knows of no backup
  (`backup.ts`), it and Delete my profile's sheet warn first, with "Back up first", which closes the sheet and opens the
  backup.
- Delete my profile does what "Remove my chats" does: the profile leaves this device and every chat; nothing is
  deleted elsewhere ([ui-decision #32](ui-decisions.md)).
- Under it, while there is more than one profile, "Switch profile" (#529): with one other, its name and picture; with more,
  up to three pictures. It opens the switcher. Brian, 2026-12-12: "It needs to be very easy to switch, it should not be
  buried deep down menus." This overrides U13 for switching, which had it on Advanced only.
- The own picture on the chat list opens the same switcher, one tap from the chats (#529): the header's picture on a phone,
  a picture with the name at the top of the sidebar on a computer (White Noise's Mac `SidebarProfileSwitcherView.swift`).
  There the switcher ends with "Settings", as the Mac's menu does: on a phone it is the way to the settings.
- After a switch from any of these the chosen profile's chat list shows (#518); choosing the current profile only closes
  the switcher.
- Then the rows: Invite people (a new one-time invite, #393: the share sheet on a phone, the "Invite people" dialog on a
  computer), Linked devices, Notifications, Appearance, Privacy, Chats and storage, Radio (where a radio can be paired),
  Help, and Advanced last. A computer has Desktop too, before Help.
- Advanced is the home's last row, with the line "Most people never need to change these." (#530). Brian, 2026-12-12: "It
  makes no sense to have advanced under privacy." This overrides U13, which had it as Privacy's last row. Back from it
  leads to the home, and so does everything that opens one of its pages from elsewhere (the backup page, Developer tools
  from the Calls section, Delete my profile's "Back up first"): back to Advanced, then home.
- Advanced holds what most people never need, each row with one line: Relays and servers, Profile key
  and ID, Signer app (only where a signer app holds the key), Other profiles (add, or the switcher), Chats that could not
  be opened (White Noise's quarantined groups) and Developer tools; then Delete my profile and Erase everything.
  Diagnostics is not offered (#1021). Profile key and ID opens the same page as Back up your profile; the home's row
  that stays chosen, and where back leads, is the one it was opened from (`trail`).
- A page reached from another page is opened with `navigation.select(id, parent)` (or `openSettingsPage`): back leads to the
  parent, and on to the page that one was reached from (`trail`), on a phone's stack and in the pane beside the list.
- On a computer the rail has no settings icon: the avatar opens the settings, and is ringed while they are open. On a
  phone the settings are under the chat list's picture, in the switcher.
| `AppearancePage.tsx`, `density.ts` | Theme, density, language. The chat list and the timeline read `useDensity().metrics` |
| `exit.ts` | Leaving an account, switching and erasing: longer than the screen that started it |
| `AccountOverlay.tsx` | What `exit.ts` shows, over every root screen (`Screens.Overlay`) |
| `wipeReport.ts` | What a wipe left behind |
| `rules.ts` | Names, marks and confirmations |
| `useAccounts.ts` | The account list and what is unread |

## Connecting it

`src/app/ConnectedApp.tsx` gives the app the onboarding around it (`docs/onboarding.md`); the core's root reads the
accounts (`docs/accounts.md`).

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
  `core/crates/domain/src/identity/accounts/mod.rs` takes MDK's local removal for such an account, `canErase` can go.
