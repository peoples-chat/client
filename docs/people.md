# People

`core/crates/domain/src/chats/people/` finds people, knows who the account has chats with, reads, fetches and publishes profiles, follows
and unfollows, and serves pictures.

| File | What it holds |
| --- | --- |
| `recipient.rs`, `nip05.rs` | Who is meant by what was typed; Nostr addresses (NIP-05) |
| `fetch.rs`, and `address.rs` of the crate `pc-rules` (`core/crates/rules/src/`) | Fetching from addresses other people chose, and which of them may be used |
| `search.rs` | The live search |
| `directory.rs` | The people of the account's chats, and the chats shared with one of them |
| `types.rs`, `refresh.rs` | Profiles, cached identities, follow availability; fetching a profile |
| `pictures.rs` | The scheme `avatar` |
| `src/backend/people.ts` | For the screens: matching and merging lists, addresses of pictures, waiting times |

## Commands

`memberRef` is a hex id, an `npub` or an `nprofile`, alone or in a link; a bad one is `InvalidIdentity`. Those with a
`scopeId` fail with `scopeClosed` once the account is no longer the active one. All but `normalizeMemberRef`,
`resolveRecipient` and `verifyNip05` (a `CommandError`) fail with an `OpenError`; `setUserSearchFollowStatus` and
`randomProfilePseudonym` do not fail.

| Command | What it does |
| --- | --- |
| `normalizeMemberRef(memberRef)` | `{ memberRef, accountIdHex, npub }` |
| `resolveRecipient(text)` | Who is meant: `none` (search for it), `resolved`, `noProfile`, `failed`, `invalid`. Asks a domain for an address |
| `verifyNip05(declaredAddress, memberRef)` | `verified`, `mismatch`, or `lookupFailed`, which may be tried again |
| `openUserSearch(scopeId, query, channel)` | A subscription to `UserSearchState` |
| `setUserSearchFollowStatus(subId, accountIdHex, isFollowing)` | Moves somebody in an open search. Call it after a follow or unfollow |
| `searchCachedUsers(scopeId, query, limit)` | The same without the network |
| `knownPeople(scopeId)` | The people of the account's chats, the latest first, with their cached profiles |
| `contacts(scopeId)` | Whom a picker lists before anything is typed, in its order, each with `followed`: those followed first (of the chats by their latest activity, then the others by name), then the rest of the chats |
| `groupsWithPerson(scopeId, memberRef)` | `{ shared, addable, conversations, directChatGroupIdHex }` |
| `personProfile(memberRef)` | What this device knows: `{ displayName, pseudonym, profile, pictureUrl, website, … }` |
| `cachedIdentities(accountIdsHex)` | One row for each of at most 100 ids (`InvalidCachedIdentityPage`), in their order. A bad id is a row without `accountIdHex` |
| `refreshProfile(memberRef)` | Fetches the profile from the person's known relays and the active account's (the runtime's without one), then from those the person's relay list names. Answers as `personProfile`. Fails when they could not be asked; `NoUsableRelay`: there is none to ask |
| `randomProfilePseudonym()` | A made-up name for a new profile |
| `publishUserProfile(accountRef, profile)` | Replaces the profile. Pass on what the form does not show (`banner`, `lud16`): a field that is none is removed |
| `uploadProfileImage(accountRef, data, mediaType)` | Uploads a public picture (base64) and answers with its address, which `publishUserProfile` takes |
| `isFollowing(scopeId, memberRef)` | As last known here |
| `followUser(scopeId, memberRef)`, `unfollowUser(…)` | Answer with everybody who is followed afterwards |
| `followAvailabilityPage(scopeId, after, limit)`, `refreshFollowAvailability(scopeId)`, `followAvailabilityStatus(scopeId)`, `cancelFollowAvailability(scopeId, operationId)` | Which of the followed can be invited |
| `requestAvatarAssets(scopeId, targets)` | Asks MDK for at most 16 pictures that are on screen (`InvalidMediaReference` for more). They come with a later update of their row |
| `clearAvatarCache(scopeId)` | Forgets the pictures MDK and this area keep |

The area has no events.

## Rules

- Wait until the typing stops: `SEARCH_DEBOUNCE_MS` before a search, `RESOLVE_DEBOUNCE_MS` before `resolveRecipient`. Ignore
  the answer when the text changed meanwhile.
- A state of a search replaces the last one. It is over when `isSearching` is false, and stays open until it is closed.
  `isIncomplete` and `didFail` go with results that are right.
- The searcher is never found. `isFollowedBySearcher` says who is followed; `radius` 1 does not.
- What a search finds is not kept: a stranger is not in the directory.
- Text that begins as a private key, alone or after `nostr:`, is never searched for (`InvalidIdentity`).
- A resolved Nostr address is shown as verified only when the profile declares the same one. Do not ask again after
  `verified` or `mismatch`; ask again after `lookupFailed`.
- Offer no follow for one of this device's accounts. `FollowListUnavailable` changed nothing, and can be tried again.
- A load of `personProfile` that failed is not "no profile": do not publish then, it would replace what is there.
- `directChatGroupIdHex` is an open chat of two without a name, the only kind a tap on a person opens again.
- `profile.picture` is as somebody published it. `pictureUrl` is the same when it may be fetched from, else none.

## Fetching

Addresses in profiles and Nostr addresses are other people's, so `fetch.rs`:

- takes HTTPS on port 443 of a public host only, no user name, no IP address of a private or special network in any spelling;
- resolves a host name once, refuses all answers when one is not public, and connects to an address it checked while TLS
  authenticates the name. 198.18.0.0/15 may be resolved to (VPNs make such addresses up) but not named;
- checks each of at most 5 redirects as a new address, and has 60 seconds for all of it;
- looks up at most 6 hosts at a time, and fails at once beyond that;
- has limits: 32 KiB and 8 seconds an address for a Nostr address, 2 MiB and 12 seconds for a picture.

Errors name no address, and nothing here is logged.

## Pictures

The web view asks nobody but Rust, over the scheme `avatar` (`http://avatar.localhost` on Windows and Android):

```tsx
<img src={avatarSrc(backend, scopeId, row.avatarAsset) ?? undefined} />
<img src={profilePictureSrc(backend, scopeId, person.pictureUrl) ?? undefined} />
```

- `avatarSrc` is a picture MDK keeps, for chats and their members. `profilePictureSrc` is one that a profile names, for
  people who are in none. It is fetched once, kept in memory (20 MiB), and not tried again for a minute after a failure.
- Show a placeholder on the image's `error` event. Whatever is wrong is a 404.
- Pictures are told by their bytes: PNG, JPEG, GIF, WebP, AVIF, HEIC. Drawings (SVG) are refused.

Screens do not build these addresses for chats and their people themselves: the avatar store does
(`src/backend/avatars.ts`, one per scope, after White Noise's `AvatarAssetStore`).

| For | Use | Which picture |
| --- | --- | --- |
| A chat (list, header, search, share) | `ChatAvatar`, over `useAvatarSrc(scopeId, row.avatarAsset, remote address)` | The one MDK keeps, else the address the presentation names, else initials or the group's icon |
| A person a row only has the id of (members, reactions, votes, mentions) | `PersonAvatar`, over `usePersonAvatarSrc` | The one the open conversation has for them, else their direct chat's, else initials. One's own is the profile's |
| A profile of this device (own avatar, settings, switcher) | `AccountAvatar`, over `profilePictureSrc` | The address its profile names. Without an active account (the list of profiles to choose from) initials |

- MDK fetches a person's picture only when something on screen asks. The store asks for a picture when a row that is
  drawn carries one that is `missing` or `stale` and that nothing asked for (`acquisition` none or `idle`): the rows of
  one screen in one call, sorted, 16 targets a call, each state of a target once. A call that fails is asked again when
  the row is next drawn.
- The newest picture of a target wins, whoever brought it (a row, a conversation's header, MDK's answer); an older
  answer is dropped.
- An open conversation tells the store whose pictures its window carries (`useConversationAvatars`); they are asked for
  when a row shows the person.
- After `clearAvatarCache` call `avatarStore(backend, scopeId).clear()`, as the storage page does.

## The fake

Everybody in `fakePeople` but the last has a profile and an address such as `bo@example.com`. Searches are over at once; for
other states use `sendUpdate(subId, state)`. Nobody is followed at first. Pictures are drawn portraits in plain colours.
