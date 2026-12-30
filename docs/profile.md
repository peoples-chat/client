# Profiles

`src/features/profile/`: somebody's profile, the own one and its editing, nicknames, and the own code and link. The back
end's side is [people.md](people.md).

| File | What it holds |
| --- | --- |
| `ProfileSheet.tsx`, `Identity.tsx`, `Groups.tsx`, `useProfile.ts` | Somebody's profile: who they are, message, nickname, groups in common, adding to a group, following |
| `OwnProfilePage.tsx`, `useProfileEditor.ts` | The own profile, a page of the settings |
| `ShareProfile.tsx`, `share.ts`, `qrCode.ts` | The own code, link and picture, and the New chat button with them |
| `nicknames.ts` | Names an account gives to others |
| `rules.ts` | Addresses, the link, and what is published of what was typed |

The photo is chosen and cropped with `ProfilePhotoField` of [onboarding](onboarding.md).

## Opening a profile

`useApp().navigation.presentProfile(reference)` from anywhere: an `npub`, an `nprofile` or hex, alone or in a link. It is a
sheet over what is there. The title of a chat with one person does that.

## Nicknames

- Somebody is shown under one name: the account's nickname for them, else the name the core chose
  (`displayName`, `resolvedName`; `shown_name` in `core/crates/domain/src/chats/people/types.rs`: the profile's display
  name, its name, this device's label, made safe, never a key), else a short key. `shownName(accountIdHex, chosen)` is
  that order on the page. Never put a nickname into anything that is sent. The whole app is drawn again when one changes (`useNicknameAccounts` in `App.tsx`); what is kept in a `useMemo` needs
  `useNicknames()` among its dependencies.
- They are the account's, kept by the core on this device (`chats/people/nicknames.rs`; the page has a copy to draw
  from), and go when the account leaves the device. Signing out keeps them. Notifications name a sender by them.
- This device's own accounts have none.

## Rules of the own profile

- It is edited only when it could be read, as publishing replaces all of it. "No profile" is an answer, a failure is none.
- What the form does not show (`banner`, `lud16`) is published again as it was. `name` and `displayName` are the one name.
- A photo is uploaded when it was cropped, and published with Done. Cancel leaves what was uploaded where it is.
- The shown profile has the photo's camera button too (the design's `m-profile`): a photo chosen, taken or removed there is
  published at once with the rest as it was. When that cannot be published (no name, a wrong address), the form opens with
  the photo in it.
- Take photo is offered where the pointer is coarse (`hasCamera`: phones and tablets): the web view's file field with
  `capture="user"`. Android's web view (Tauri's `RustWebChromeClient`) asks for the camera and opens the system camera;
  iOS's opens the camera after its own question, with `NSCameraUsageDescription`. A computer has no camera row: Choose
  opens the system's panel of files.
- A wrong address is said when its field is left or the form is sent, and until it is right.
- Leaving the page while editing discards what was typed.

## The code

`qrCode.ts` makes versions 1 to 6 at level M, up to 106 bytes; longer text has none. It is black on white in both themes. The
link is `marmot://profile/<npub>` for every app of the network.

`tests/browser/profile/` shows it all: see the top of `profile.tsx` there.
