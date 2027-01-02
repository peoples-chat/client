# Media

`src/features/media/` draws the attachments of a message, GIFs, and the viewer. What reads attachments is in
[attachments.md](attachments.md); here is what the screen does with it.

| File | What it holds |
| --- | --- |
| `useMedia.tsx` | The media of an open conversation, for the screen |
| `MediaAttachments.tsx` | The attachments in a bubble: one picture or film, an album, GIFs, files, rejected ones |
| `DocumentRow.tsx` | A file, and what is in it when the app can read it: text and contacts |
| `Gif.tsx` | Attached GIFs, and GIFs at GIPHY |
| `Viewer.tsx`, `ZoomImage.tsx` | The viewer: paging, zoom, films, saving |
| `useAttachment.ts` | One attachment for one place on the screen |
| `gallery.ts` | What the viewer pages through: the core's pictures and films of the chat, and what is not sent yet |
| `rules.ts`, `admission.ts`, `giphy.ts`, `thumbhash.ts`, `zoom.ts` | The rules, without a screen |

What an attachment is, the core says on its reference: `kind` (picture, film, sound, document or none of these; SVG is no
picture), `isGif`, `extension` (the name's own when it is safe, else the type's) and `documentFormat` (text or a contact,
which the app reads; `core/crates/domain/src/conversation/media.rs`, `media/read/document.rs`). A draft's attachment, one
on its way and one the storage settings list say their `kind` too.
| `fixtures.ts` | Messages with attachments of every kind, for tests |

## Using it

```tsx
const media = useMedia({ open: acting.open, scopeId, accountIdHex, groupIdHex, blocked, showMessage: (id) => timeline.current?.showMessage(id) });
<Message … parts={{ attachments: media.attachments, text: media.text }} />
{media.layer}
```

- `open` is what the timeline gets: without what is hidden. `blocked` is #244's, in lower case.
- `parts.text` takes the place of the text of a message that is a GIF at GIPHY.
- The whole of it is put together in `tests/browser/media/media.tsx`.

## Rules

- Pictures and films are a gallery; one is as large as its shape allows in 236 px (280 on a desktop), several are an
  album of five at most, the last saying how many more there are. GIFs, audio and files are rows of their own.
- A picture or film on the screen is asked for as `automatic`: it downloads only where the user lets the app. Where it
  does not, a press downloads it and opens nothing; the next opens it. A press that failed says Retry, and the retry downloads
  it again. What is too large or cannot be read says so. A message that is not delivered has nothing to press.
- Until a picture is there, its blurred picture (ThumbHash) is shown, if the sender gave one.
- The last thing pressed opens: one that took longer does not open over it.
- An attached GIF plays where it is, six at most at once, only while it is on the screen, the app is in front and motion is
  not reduced; else it is still. It plays only when its blocks are within the limits: 10 MiB, 1,000 frames, 4,096 px a side,
  32 million pixels in all. A press plays it again.
- A GIF at GIPHY is text: its address and a credit. Its address is never shown, also not in quotes and the chat list ("GIF via
  GIPHY"). It is loaded when the reader presses Load GIF, when it is their own, or when they chose to load all of them
  (a setting of the device the core keeps, off; #248 has the switch). A press counts until the app is closed. It is shown only when
  it is a whole GIF of 5 MiB at most, 4 million pixels, and the limits above. Films and WebP of older apps need GIPHY's search
  service: "This GIF isn't supported."
- Text files of 64 KiB and contacts of 256 KiB at most are shown in the app; a contact's row has the person's name. Other files
  are saved.
- The viewer pages through the pictures and films of the chat, oldest first, and then what is not sent yet. The core reads
  them from the newest through the one opened and a page older (`mediaGallery`, `core/crates/domain/src/media/read/gallery.rs`);
  until it answers, the viewer has those of the loaded messages. Reaching the first reads the next older page. What was
  hidden or sent by somebody blocked is left out. When anything changed, the core reads them again around the one shown;
  when that is gone, the viewer goes back to the last one of the loaded messages, or closes.
- The picture that was pressed is asked for; one paged to only as `automatic`, with "Tap to download" where it waits.
- Zoom: 1 to 5 times, by two fingers, the wheel, a double press (twice), `+` and `-`, and the menu. Zoomed, the arrows and a
  drag move it, and nothing pages. A drag down closes, one to the side pages. A press takes the bars away; the keyboard brings
  them back.
- A film plays when it was pressed or Play was; it starts again at the end.
- Save is there once the picture or film is: it checks that the attachment is still kept and may be seen, and then saves.
  Otherwise "Media unavailable". On a phone it reads "Save to phone" and goes through the share sheet (below).
- The bottom bar is Save and Delete (5.2.31, #989); Delete closes the viewer and opens the message's delete sheet, where the
  message menu would offer Delete. More holds only "Go to message". Newer media are read by themselves, older ones while the
  oldest is shown.

## What is not there yet

- In the app, a GIF at GIPHY is fetched by the back end's `remote_gif` (`core/crates/domain/src/media/giphy.rs`): only a `.gif` at
  GIPHY's media hosts, through the pinned fetch of profile pictures, 12 s, 5 MiB, `image/gif` or `application/octet-stream`,
  no key of GIPHY's. What is wrong with the GIF (gone, too large, another type, a private address) says "This GIF isn't
  supported."; a failure of the network offers Retry. GIF search needs GIPHY's key and stays off.
- On phones Share hands the picture, film or file to the system's share sheet instead of saving
  ([share](../plugins/share/README.md)).
- PDF has no reader in the web view that the app may use. It is saved.
