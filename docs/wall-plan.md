# The wall on a profile: what is there, and what its back end must do

**Status: the front end is written and switched off. Nothing of it shows or loads in the app until there is a back end.**
This is the plan for that back end. Brian builds it; where this document proposes something, he decides.

**What it is.** A person glues up to five things they love on their profile: music, games, art, films, books and board games.
Each is the real object: a cassette, a cartridge, a framed picture, a video tape, a book, a box. People they share a chat with
see it on their profile and in the chat's details, bring a thing closer, turn it, open its link, or glue it on their own wall.
A link to such a thing in a chat can become the object too, in place of its preview card.

## 1. See it

- `npm run dev`, then turn on **Profile wall (experimental)** under Settings → Advanced → Developer tools (or open
  `http://localhost:1420/?wall`): Ana's and Ben's walls (chat, then its details), and one's own under Settings, on the
  profile.
- `http://localhost:1420/tests/browser/previews/index.html?set=things&wall&previews`: links in a chat that are things.
- `npm run test:browser -- tests/browser/wall.spec.ts` checks both, the Developer tools toggle, and that while off there is
  nothing.

## 2. The switch

Two things keep the wall off by default:

1. **The Developer tools toggle** (`src/features/wall/enabled.ts`, mounted in `src/features/settings/system/DeveloperPage.tsx`):
   **Profile wall (experimental)** is off on every device until turned on there (`wall.enabled` in device storage, or `/?wall`
   in the browser build).
2. **`Backend.wall` in `src/backend/backend.ts`** is optional. The browser's fake sets it; `createTauriBackend` in
   `src/backend/tauri.ts` does not. When the real back end is wired up there, the wall still stays off until the Developer
   tools toggle is turned on.

| File | What it holds |
| --- | --- |
| `src/backend/wall.ts` | **The interface to build**, with what each call promises |
| `src/backend/fake/wall.ts` | A small working example of it, in memory |
| `src/features/wall/enabled.ts` | The per-device feature toggle (`wall.enabled`) |
| `src/features/wall/WallSection.tsx` | The only way in: every place in the app mounts something from here |
| `src/features/profile/ProfileSheet.tsx`, `src/features/chats/details/ChatDetails.tsx` | Where somebody's wall goes |
| `src/features/profile/OwnProfilePage.tsx` | Where one's own goes |
| `src/features/conversation/previews/usePreviewPart.tsx` | Where a link in a chat becomes a thing |
| `src/features/wall/links.ts` | The sites it knows, and which kind of thing each has |
| `src/features/wall/look.ts` | From what a link says to a piece |
| `src/features/wall/renderer.ts` | Draws the objects (WebGL), one canvas for all |
| `src/styles/objects/wall/` | The objects' shapes, light and shadows, made beforehand in Blender |

## 3. What each call must do

| Call | What it must do |
| --- | --- |
| `ownWall(scopeId)` | The person's own wall and their drawer, on all their devices. Works offline |
| `saveOwnWall(scopeId, wall)` | Keep both, then tell those who may see it. Resolve once it is kept here; reject when it is not |
| `wallOf(scopeId, accountIdHex)` | What this device has of somebody's wall, at once and offline. Empty when they hide it |
| `showsWallTo`, `setShowsWallTo` | Whether one person may see one's wall. Yes until it is turned off |
| `lookUpLink(url)` | Title, maker, kind, cover and a box's sides of what a link goes to. Null when it cannot be read |
| `onWallChanged(listener)` | Runs when a wall changed: the own one from another device, or somebody else's |

Limits to check on arrival as well as on sending: 5 pieces; title and maker 60 characters, why 110 (`longest` in `look.ts`);
links `https` only; a cover's type and size. The front end makes covers small before they are saved (`smallCover` in
`src/features/wall/covers.ts`), but what others send is theirs to choose.

## 4. Rules the back end has to keep

1. **Only people one shares a chat with see a wall**, and not somebody it is hidden from, somebody blocked or somebody who
   only sent a request. It is not part of the public profile (kind 0): that is for everybody.
2. **The drawer never leaves the person's own devices.** Nobody is told what came off.
3. **Hiding is quiet.** Whoever it is hidden from sees no wall, as if there were nothing on it. What they already have cannot
   be called back, so a hidden wall has to reach them as an empty one.
4. **Looking at a wall loads nothing from the internet.** Covers travel with the wall. A cover's address at a shop is never
   sent on or shown: it would tell the shop who looks, and when.
5. **Looking up a link does tell the site** the person's IP address. It happens only when they paste a link on the glue
   sheet, which says so, and for links in chats only while link previews are on (off by default).
6. **Sign out and Erase app data** remove walls, drawers and covers.

## 5. A way to build it

**Where.** In the core library, not in the app's shell: [core-split/README.md](core-split/README.md) is the plan for the
library. The wall is an area of `pc-domain` under `core/crates/domain/src/chats/`, and each call of section 3 is an entry of
the command table, from which `src/backend/bindings.ts` and the dev host's answers are both made. So the wall needs no
interface written by hand and no fake: `src/backend/wall.ts` and `src/backend/fake/wall.ts` go when the entries are in
the bindings. The rules of section 4 are the core's, each with a test there. The limits (five things, the longest title)
come to the front end as data. If the wall is built before the command table exists, it is built as an area of the core
all the same, with its commands moved into the table with the others.

**Sharing.** One small message per person or chat that holds the whole wall, replaced by the next one, is simplest: at most
five pieces, so there is nothing to merge. Text and covers are too much for one Nostr event, so the covers go as
encrypted media, as attachments do, and only when they changed. It must not show up as a message, count as unread or notify.
What MDK offers for this has not been looked into.

**Covers.** The web view paints them on an object, so it has to be allowed to read them back. Either:

- `data:` addresses, which work as they are and are what the front end saves; or
- a scheme like `avatar:`, which must then answer with `Access-Control-Allow-Origin`. No scheme of ours does today. The new
  one also goes in `img-src` of the CSP in `src-tauri/tauri.conf.json`.

**Looking up links.** Fetch as the core fetches a person's picture (`fetch.rs` of the area `people`), which refuses
private addresses, and read the page as the link previews do (`metadata.rs` of `link_previews`): title and picture from its
`og:` tags. JSON-LD (`byArtist`, `director`,
`author`, `creator`) names the maker. Then fetch the picture the same way. Some sites say more, or better, when asked their own way.
These worked in our mockup in December 2026; read each one's terms before it ships:

| Site | How |
| --- | --- |
| Apple Music | `itunes.apple.com/lookup?id=…`; swap the end of `artworkUrl100` for `1000x1000bb.jpg` |
| Bandcamp | Refused our fetch; the same record in `itunes.apple.com/search`, only when maker and title both match |
| Spotify | `og:description` starts with the maker |
| YouTube, SoundCloud, Vimeo | Their oEmbed addresses |
| Steam | `IStoreBrowseService/GetItems` for the tall cover; the page only has the wide one |
| Letterboxd | The poster is `image` in its JSON-LD; `og:image` is a still |
| IMDb, TMDB | `letterboxd.com/imdb/tt…` and `letterboxd.com/tmdb/…` lead to the same film |
| Open Library | `/works/….json` and `covers.openlibrary.org` |
| BoardGameGeek | Needs a registered key, see below |

When a site refuses, answer with what is known, or null. The person can write the title and choose a cover themselves. Do not
work around a refusal.

**Board games.** BoardGameGeek's [XML API](https://boardgamegeek.com/wiki/page/BGG_XML_API) has the cover, the maker and
the box's size, but wants the app registered, "Powered by BGG" shown, and a licence for commercial use. A key inside
an app anybody can open is not secret. Without it, Wikidata knows a game by its BoardGameGeek number (property P2339) and
Wikipedia often has a picture, though sometimes of the table and not the box. `sides` is null when the size is not known, and the box then
takes its cover's shape.

## 6. Not in the front end yet

- A line in the chat list or the chat when somebody glued something up. The mockup has one; it needs `onWallChanged`.
- "Tell Ana": a message about a thing on their wall, begun for you.
- Turning with the phone needs the phone's motion sensor. iPhone asks the person first, on their first tap on a thing. That
  is tested in a browser with made-up movement only, not on a phone or in the app's web view.
- The objects come from a Blender file that is not in this repository. Only what the app draws is here: to change a shape, ask
  Anton for a new export.
- A wall in the radio's look is drawn, but nothing is sent by radio, and it should stay so: covers are far too large.

## 7. Questions for Brian

1. How does a wall travel: a message in each direct chat, one in every shared group, or something of its own?
2. Does sharing a group make somebody "a person one shares a chat with", or only a direct chat? The words on the screen
   ("People you share a chat with") cover both. The switch to hide it is only shown in the details of a direct chat and on profiles.
3. Do the person's other devices get the drawer, or does it stay on the device where the thing came off?
4. Do links in chats become things for everybody with previews on, or is that a setting of its own?
5. Is BoardGameGeek's key worth it, or are Wikidata and one's own picture enough?

## 8. Turn it on

1. Build the commands in the core with their tests (section 5, "Where") and run `npm run bindings`. The front end then calls
   them as it calls every other command, and `src/backend/wall.ts` goes.
2. Set `wall` in `createTauriBackend`. The wall is then testable on real devices by turning on **Profile wall (experimental)**
   in Developer tools.
3. When it is ready for everybody, remove the Developer tools toggle (`src/features/wall/enabled.ts`), the `off` test in
   `tests/browser/wall.spec.ts`, and `src/wall-plan.test.ts` with this document.
4. Look at it on a real iPhone, an Android phone and a computer: the objects need WebGL, and five of them on a screen is the most.
5. Add the six things to "Objects" in `docs/brand.md`: they are real, as the stamp and the polaroids are.
6. Have the translations read: only English and Danish are written, the other languages show English.
