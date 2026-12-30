# Link previews and Nostr event cards

A card above a message's text for the first web link in it (the page's host, title, summary and picture), and one for the
first public Nostr event it names (`note`, `nevent`, `naddr`). Both only while **Show Link Previews** is on (Settings ›
Privacy), which is **off until the user turns it on**, as in White Noise: loading a preview tells the linked website, the hosts
of its pictures and the relays of the post the user's IP address, and that they are reading the chat now.

| File | What it holds | White Noise source |
| --- | --- | --- |
| `core/crates/domain/src/conversation/link_previews/mod.rs` | The page fetch, its cache, three loads at a time, the setting in memory | `ios/Conversation/LinkPreviewLoader.swift`, `mac/Core/LinkPreview/LinkPreviewLoader.swift` |
| `core/crates/domain/src/conversation/link_previews/metadata.rs` | Title, summary and picture out of the page's `<head>` | `ios/Conversation/LinkPreviewMetadata.swift`, `mac/Core/LinkPreview/LinkPreviewMetadata.swift` |
| `core/crates/rules/src/preview_text.rs` (`pc-rules`), as `link_previews::text` | Text from others made one safe, bounded line | `ios-shared/ContentSanitizer.swift`, `mac/Core/PeerDisplayText.swift` |
| `core/crates/domain/src/conversation/link_previews/nostr.rs` | The card of a signed event MDK hands back | `mac/Core/LinkPreview/NostrEventPreview.swift` |
| `core/crates/domain/src/conversation/link_previews/settings.rs` | `link-preview-preferences.json` beside MDK's folder | `mac/Core/LinkPreview/LinkPreviewPreference.swift`, `ios/Conversation/LinkPreviewSettingsStore.swift` |
| `core/crates/domain/src/chats/people/fetch.rs` | The pinned HTTPS fetch every address somebody else chose goes through | `ios-shared/PinnedHTTPSFetcher.swift` |
| `core/crates/domain/src/api/link_previews.rs` | The commands | `mac/Features/Conversation/NostrEventPreviewStore.swift` |
| `src/features/conversation/previews/` | Which link and event a message previews, the cards, the switch | `ios/Conversation/LinkPreviewCard*.swift`, `mac/Views/LinkPreviewCard.swift`, `mac/Views/NostrEventPreviewCard.swift`, `mac/Views/Settings/PrivacySecuritySettingsView.swift` |

`ios/` is `whitenoise-ios/whitenoise-ios/`, `ios-shared/` is `whitenoise-ios/Shared/`, `mac/` is `whitenoise-mac/whitenoise-mac/`.

## Commands

| Command | What it does |
| --- | --- |
| `linkPreviewSettings()` | `{ enabled }`. Off when the file is not there or cannot be read |
| `setLinkPreviewsEnabled(enabled)` | `{ enabled }`. Errors: `unavailable` (no folder for the app's files), `unwritable` (nothing changed) |
| `linkPreview(links)` | The preview of the first of a message's web links (in the order it shows them, 64 read) that may be fetched: `{ type: "loaded", preview: { url, host, title, summary, imageUrl } }`, `nothing` (no link may be fetched, or the page has nothing to show), `failed` (the network; asked again next time), `off` (nothing was fetched) |
| `cachedNostrEventPreviews(scopeId, references)` | What this device keeps of at most 16 events, without the network: `{ reference, state, card }` each, in order. `state` is `present`, `deleted`, `missing` or `unsupported`; `card` is set only for a `present` event that can be read |
| `resolveNostrEventPreview(scopeId, reference)` | MDK's `resolve_public_event_preview`: fetches the event when it is missing or stale (an event id is not fetched again once every relay answered; an `naddr` after 30 minutes; never twice in 30 seconds), and answers what is kept. While previews are off it answers what is kept, without the network |

A `card` is `{ authorIdHex, createdAt, body }`: `createdAt` in Unix seconds (an article's `published_at`, else the event's);
`body` is `{ type: "note", text }`, `{ type: "article", title, summary, imageUrl }` or `{ type: "other" }`.

No event. Erase App Data deletes the file and forgets every page kept, so previews are off again.

## Rules (as White Noise's)

- **Which link.** The first link of the message's Markdown, in reading order (paragraphs, headings, quotes, lists, tables), never
  one in code and never a picture's address. The back end takes the first that may be fetched: `https`, no user name or password,
  the usual port, a public host, at most 2048 bytes. A mail address or a `nostr:` profile is no link to preview.
- **Which event.** The first `note1…`, `nevent1…` or `naddr1…` the message names, as `nostr:…` or as a link to `nostr:…`, in
  bech32's letters only. It opens on `https://njump.me/<reference>`.
- **Which messages.** Not a deleted one, not one without text, not one with files, not a GIF. A message can have both cards.
- **The fetch** (Rust only; the web view loads nothing from the network). One `GET` with
  `Accept: text/html,application/xhtml+xml;q=0.9,*/*;q=0.1`, no cookie (the client keeps none), no `Referer`, no proxy, no cache.
  The host is resolved once and every address has to be public; the connection goes to a checked address and TLS checks the
  name. At most 5 redirects, each checked again; 12 seconds for each address, 60 for the whole; at most 2 MiB, else it fails;
  at most six lookups at once in the whole app. Only `text/html` and `application/xhtml+xml` are read: anything else has nothing
  to show.
- **What is read.** Of the `<head>` only (the text before `</head>`, of the first 2 MiB): the title from `og:title`,
  `twitter:title`, else `<title>`, at most 200 characters; the summary from `og:description`, `twitter:description`,
  `description`, at most 400; the picture from `og:image:secure_url`, `og:image`, `og:image:url`, `twitter:image`,
  `twitter:image:src`, against the address the redirects ended at, and only one that may be fetched. HTML entities are decoded;
  control, direction and invisible characters are removed, and whitespace made single spaces. A page with none of the three has
  nothing to show. The host is shown without `www.`, at most 64 characters.
- **The cache.** The answers for 300 pages, also "nothing to show"; a failure is not kept. Messages that link one page share one
  fetch. At most three pages load at once.
- **The cards** load once their message is on screen, and draw nothing until there is something: while loading, after a failure,
  and for a page with nothing to show the message is plain text. A picture's place is kept from the start (1.91:1); a picture that
  does not load leaves the card without it. Pictures go through the `avatar` scheme's `picture` path, as a profile's picture
  does.
- **A note** is drawn in full up to 600 characters (`…` after), at most eight lines, with its newlines (at most one empty line in a
  row), every `nostr:` reference shortened (`npub1abcde...wxyz`), and nothing invisible. **An article** shows its title (200),
  summary (300), picture and author. **Any other kind** says "Nostr event". Each names its author (from what this device knows:
  asking relays would tell them whose post was opened) and the date, and `njump.me`.
- **Blocked people.** The post of somebody blocked is never drawn.
- **Opening** a card asks first, as a link in the text does (the same sheet: open, copy, cancel), also with Enter. Holding it
  copies its address.
