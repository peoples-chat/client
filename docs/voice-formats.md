# Voice message formats, platform by platform

What each platform really records for a voice message, and whether White Noise can play it (#420, UI spec U19). White Noise
sends AAC in MP4 everywhere it can (`voice-….m4a`, `audio/mp4`: iOS and Android), so AAC in MP4 is the goal. This app
records in the web view on every platform (`src/features/voice/microphone.ts`), asking for, in this order:
`audio/mp4;codecs=mp4a.40.2`, `audio/mp4`, `audio/webm;codecs=opus`, `audio/webm`, `audio/ogg;codecs=opus`.

Measured on 11 December 2026 on a Mac, with `scripts/voice-formats.ts`. The bytes were read with `src/features/voice/format.ts`.

## The table

| Platform | Web view | Records | How we know | This app sends it | White Noise plays it | Result | Build card |
| --- | --- | --- | --- | --- | --- | --- | --- |
| iPhone | WKWebView (iOS WebKit) | AAC-LC in MP4, 48 kHz | WebKit 27.2 measured on a Mac; not yet on an iPhone | yes | expected yes: AAC in MP4 is what White Noise itself sends | passes, engine measured | none |
| Android | Android System WebView (Chromium) | not measured | Chrome 158 on a Mac records AAC only through the Mac's own AAC encoder; Android's is a different one | AAC or Opus in MP4: yes. WebM: **no**, refused as an unsupported attachment | Android: yes, whatever it is (FFmpeg). iPhone and Mac: only if it is AAC | not measured | drafted: [Android](#android-records-aac) |
| Mac | WKWebView (macOS WebKit) | AAC-LC in MP4, 48 kHz | WebKit 27.2 measured on this Mac (Playwright's build of the WebKit in macOS 27); the app itself was not run | yes | expected yes: AAC in MP4 is what White Noise itself sends | passes, engine measured | none |
| Windows | WebView2 (Chromium, Edge) | not measured | as Android: Windows has its own AAC encoder (Media Foundation), not measured | as Android | as Android | not measured | drafted: [Windows](#windows-records-aac) |
| Linux | WebKitGTK | not measured | WebKitGTK records through GStreamer, so the result depends on the plugins installed | as Android | as Android | not measured | drafted: [Linux](#linux-records-aac) |

"passes, engine measured": the web view's engine was measured on this Mac, not the app on the device. No platform has
failed yet, so no build card is open. A drafted card is opened only if its platform's row turns out to fail.

## What was measured

**Recording.** `node scripts/voice-formats.ts record <chrome|webkit>` records two seconds of a tone with `MediaRecorder`, as
the app does (64 kbit/s, 250 ms pieces). It records once for each type the app asks for, and once with no type at all.

Chrome 158.0.8127.108, macOS 27:

| Asked for | MediaRecorder says | Really holds |
| --- | --- | --- |
| `audio/mp4;codecs=mp4a.40.2` | `audio/mp4;codecs=mp4a.40.2` | MP4, AAC-LC, 48 kHz, 2 ch |
| `audio/mp4` | `audio/mp4;codecs=opus` | MP4, **Opus**, 48 kHz, 2 ch |
| `audio/webm;codecs=opus`, `audio/webm`, nothing | `audio/webm;codecs=opus` | WebM, Opus, 48 kHz, 2 ch |
| `audio/ogg;codecs=opus` | not supported | |

WebKit 27.2 (Playwright's build), macOS 27:

| Asked for | MediaRecorder says | Really holds |
| --- | --- | --- |
| `audio/mp4;codecs=mp4a.40.2`, `audio/mp4`, nothing | `audio/mp4; codecs=mp4a.40.2` | MP4, AAC-LC, 48 kHz, 2 ch |
| `audio/webm;codecs=opus`, `audio/webm` | `audio/webm; codecs=opus` | WebM, Opus, 48 kHz, 2 ch |
| `audio/ogg;codecs=opus` | not supported | |

**The risk the card named is real.** Chromium fills a recording asked for as plain `audio/mp4` with Opus. The app asks for
`mp4a.40.2` first, so this happens only where a Chromium web view can record MP4 but has no AAC encoder. It then sends Opus
as `audio/mp4`, named `audio-….m4a`.

**Playing.** `node scripts/voice-formats.ts play <engine> <files>` tries `decodeAudioData` and an `<audio>` element on each
recording:

| Recording | WebKit 27.2: decodes / plays | Chrome 158: decodes / plays |
| --- | --- | --- |
| AAC in MP4 (Chrome's and WebKit's) | yes / yes | yes / yes |
| Opus in MP4 (Chrome's) | **no** (`EncodingError`) / yes | yes / yes |
| Opus in WebM (Chrome's and WebKit's) | yes / yes | yes / yes |

WebKit plays WebM with a parser of its own, so its `<audio>` element says nothing about White Noise. Its `decodeAudioData`
goes through Apple's AudioToolbox, and it refuses Opus in MP4.

## Who plays what

From the White Noise sources:

| App | Records | Plays a received sound with | Takes |
| --- | --- | --- | --- |
| iOS | `AVAudioRecorder`, AAC in `.m4a`, 44.1 kHz mono, sent as `audio/mp4` (`whitenoise-ios/.../Conversation/VoiceRecordingMicrophone.swift:27-34`, `MessageMediaAttachment.swift:1059-1066`) | Apple's frameworks; the waveform through `AVAudioFile` (`MessageMediaAttachment.swift:1563-1651`) | any `audio/*` gets a voice bubble; anything but AAC/MP3/WAV is not expected to play |
| Android | `MediaRecorder`, `MPEG_4` + `AAC`, 16 kHz mono, `audio/mp4` (`whitenoise-android/.../audio/VoiceRecorder.kt:80-111, 196-201`) | FFmpeg 9.0.2 in an isolated process (`audio/RawVoicePlaybackPlayer.kt:30-61`, `scripts/prepare_media_decoder.py:32-38`) | AAC, Opus, Vorbis, MP3, FLAC; MP4, Matroska/WebM, Ogg, WAV |
| Mac | `AVAudioRecorder`, `.m4a` (`whitenoise-mac/Core/MediaPlaybackTempStore.swift:99-109`) | `AVAudioPlayer(data:)`; a failure is silent: the row just stops (`Views/MessageMediaViews.swift:2315-2341`) | as iOS |
| Linux | SDL3, PCM16 WAV, 48 kHz mono, `audio/wav` (`whitenoise-linux/app/voice.odin:25, 184-225`) | mpv (`voice.odin:4-5`) | what FFmpeg takes |

So a recording that is not AAC fails only on White Noise's iPhone and Mac. It still gets a voice bubble there, but it does not
play, and on the Mac there is no error.

This app sends only the audio types White Noise's iOS app lets a user pick (`SUPPORTED_AUDIO_MEDIA_TYPES` in
`src-tauri/src/media/write/kinds.rs`, from `MessageMediaAttachment.swift:46-53`). A WebM or Ogg recording is refused before it
is sent, so on a platform that records only WebM, voice messages cannot be sent at all.

## Still to measure

Each platform without a device check: record a voice message with a debug build (`npm run dev:ios`, `dev:android`,
`dev:desktop`). The web inspector then shows `voice message: mp4 aac-lc 48000 Hz 1 ch (MediaRecorder said …)`
(`microphone.ts`, debug builds only). Then play it in White Noise on an iPhone and on a Mac, and fill in the row.

- iPhone, Mac: confirm on the device and in the app (expected to pass).
- Android, Windows, Linux: the first real measurement.

## Drafted build cards

Each is opened only when its platform's row fails.

### Android records AAC

If the Android web view records Opus or WebM: record with Android's own `MediaRecorder` (`OutputFormat.MPEG_4`,
`AudioEncoder.AAC`, as White Noise does in `VoiceRecorder.kt`) in a Tauri plugin. The level meter and the live waveform then
come from the plugin (`MediaRecorder.getMaxAmplitude`) instead of the web view's analyser.

### Windows records AAC

If WebView2 records Opus or WebM: record AAC in MP4 in Rust with Media Foundation (the AAC encoder Windows ships). The level
comes to the web view as events.

### Linux records AAC

If WebKitGTK records Opus or WebM, or nothing: record in Rust and encode AAC in MP4. Linux distributions often ship no AAC
encoder, so this card has to choose one (a bundled encoder, or GStreamer's `fdkaacenc`/`avenc_aac` as a requirement).
White Noise's own Linux app sends WAV instead (`voice.odin`), and White Noise's iPhone and Mac play WAV. That is an option
with no encoder, at twelve times the size (768 kbit/s against 64).
