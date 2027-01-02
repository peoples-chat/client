# Voice messages

`src/features/voice/` records a voice message in the composer and plays one in a bubble. It sends through the attachments
([attach.md](attach.md), [uploads.md](uploads.md)): a recording becomes a voice note in MDK's draft (`voice: true`, with its length
and 36 heights of waveform).

| File | What it holds |
| --- | --- |
| `rules.ts` | The hold (lock 78 px up, cancel 90 px left, 260 ms), ten minutes at most, the level meter, waveforms, the speeds, the times |
| `recorder.ts` | One recording: pressing, recording, locked; cancelling; the levels; the limit. The microphone is given |
| `microphone.ts` | The web view's microphone: `getUserMedia`, `MediaRecorder` (AAC in MP4 where it can, else Opus), an analyser for the level |
| `format.ts` | What a recording really holds, read from its bytes; the types asked for. What each platform records: [voice-formats.md](voice-formats.md) |
| `model.ts` | A recording into the draft through the core's composer (`conversation/composer/voice.rs`), which puts it in place of the text and of an earlier sound and says whether the hold that ended it sends it |
| `useVoice.tsx` | All of it for a conversation's composer |
| `Recording.tsx` | The mic, the bubble under the thumb, the lock, the recording's field, the voice note in the draft |
| `VoiceMessage.tsx` | A sound in a bubble; `MediaAttachments` draws every sound with it |
| `usePlayback.ts`, `analysis.ts`, `Waveform.tsx` | Playing, the waveform of a sound that came (decoded here), the bars |
| `fixtures.ts` | A microphone and voice messages for tests |

## Using it

```tsx
const attachments = useAttachments({ composing, scopeId, groupIdHex });
const voice = useVoice({ composing, attachments, scopeId, editing, onSent: () => timeline.current?.showLatest() });
<Composer composing={composing} leading={attachments.button} attachments={attachments.composer}
  trailing={voice.trailing} idle={voice.idle} takeover={voice.takeover} />
```

`idle` is the mic of a phone, `trailing` that of a desktop, and `takeover` what takes the composer's place while a recording is
made or a voice note waits in the draft. The whole of it is put together in `tests/browser/voice/voice.tsx`.

## Rules

From White Noise iOS (`VoiceMessageRecorder`, `HoldToRecordChrome`, `ComposerBar`, `ConversationView`, `MessageBubble`), and from the
Mac for a desktop (`MessengerShellView`, `ComposerViews`, `Core/Media/*`).

- A phone holds the mic. After 260 ms it records; a release before that records nothing. While it is held, the field shows the time
  and "Slide to cancel", a red bubble under the thumb swells with the voice, and a lock floats above it.
- Slid 90 px to the left, the recording is thrown away. Slid 78 px up, it locks: it goes on without the finger, the field shows the
  live waveform, and Send ends and sends it. A trash button throws it away at any time.
- Letting go sends the recording at once, unless the composer changed during the hold: then it waits in the draft.
- A desktop clicks the mic, as the Mac does: the recording shows its live waveform, and Finish recording puts it in the draft.
  The mic is there only while nothing else is written ("A voice message is sent on its own"). A key on the mic records anywhere
  without holding.
- A voice note goes alone: its text goes, and it takes the place of the voice note before it. The others stay; ten in all at most.
- In the draft the voice note takes the place of the text: it can be listened to, removed and sent. A failed upload offers a retry.
- Ten minutes at most: a recording that reaches it waits in the draft. Leaving the conversation or starting an edit throws a
  recording away; a composer that goes away keeps it in the draft.
- "Couldn't record audio": "Microphone access is needed to record voice messages." or "Voice recording could not start." Where the
  conversation takes no media: "Media is not available in this group".
- A sound in a bubble: play and pause, its waveform with what was played, the time left, and 1x, 1.5x, 2x for each bubble. It
  starts again from the beginning at its end. Bubbles do not stop one another. What scrolls away stops.
- The message carries no waveform or length: both are decoded here once the sound is (16 MiB at most, the last 128 kept), else the
  standing shape is shown. A sound downloads by itself where the user lets the app; else Play downloads it. A failed download
  offers to try again; a message on its way shows "Sending…".

## Tests

`rules.test.ts`, `recorder.test.ts` and `model.test.ts` need no screen. `tests/browser/voice.spec.ts` runs `tests/browser/voice/` with
a fake microphone at both widths, light and dark, and saves its screenshots to `evidence/238/`.
