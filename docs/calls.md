# Calls: the media engine (spike #992)

Status: **spike done on macOS and the iOS simulator; Android built, not run; Windows and Linux not built.** The spike
is the crate in `calls-spike/`. **Signalling (#993) is in the app**: `src-tauri/src/calls/`, specified under
[Signalling](#signalling-the-protocol-993) below. #995 (call screens) builds on both. **Media (#996) is in the app**
behind the cargo feature `calls-media`, off by default: see [Media](#media-996).

## Decision (Brian, 2026-12-03)

- Google's libwebrtc runs inside the shared Rust core, not in the web view. That gives one engine with the same
  echo cancellation, noise suppression, codecs and bandwidth handling on macOS, Windows, Linux, iOS and Android.
- There's no signalling server. Signals travel as short-lived encrypted messages in the Marmot chat
  (`send_custom_event`), in Pika's envelope (below).
- STUN for the direct path. TURN comes later, together with an "always relay calls" setting.
- Groups of up to four use a mesh. Larger groups come later, through a forwarding server with SFrame (RFC 9605).

## Results

Each run sets up a call the way the app will: the caller gathers all its ICE candidates, then sends one `call.offer`
with its SDP and the candidates; the callee answers with one `call.answer`. Each side then checks that the DTLS
certificate on the connection has the fingerprint the other side's SDP announced. Media is a 440 Hz tone at -10 dBFS
and a moving 320×240 test picture for three seconds each way, so no microphone or camera is needed. The audio source has
libwebrtc's echo cancellation, noise suppression and gain control on.

| | macOS, Darwin 27.2 (arm64) | iOS 27.2 simulator (arm64) | Android (arm64) | Windows | Linux |
|---|---|---|---|---|---|
| Loopback call (one process) | passed | passed | built, not run | not built | not built |
| Call between two processes | passed | passed | built, not run | not built | not built |
| Audio codec, level received | Opus, -13 dBFS | Opus, -13 dBFS | | | |
| Video codec, frames received in 3 s | VP8, 89–90 | VP8, 89–91 | | | |
| Signals to set up the call | 1 each way | 1 each way | | | |
| DTLS fingerprint checked against the SDP | matches | matches | | | |
| A forged fingerprint in the offer | no connection | no connection | | | |
| Echo canceller (AEC3), echo reduced by | 56.7 dB | 56.7 dB | | | |
| Clean build of the spike, debug / release | 41 s / 112 s | 77 s / 65 s | 60 s / 54 s | | |
| Stripped release binary | 14.2 MiB | 11.8 MiB | 13.4 MiB | | |
| Prebuilt `libwebrtc.a` (what is downloaded) | 707 MiB | 472 MiB | 51 MiB | | |

Notes on the numbers:
- Build times are for the spike crate from scratch with the engine already unpacked: compiling webrtc-sys's C++
  bridge and the Rust crates, not Google's engine itself. The release build uses the app's profile (thin LTO, one
  codegen unit) and strips. They were taken on the factory's shared Mac with other builds running, so read them as
  "about a minute or two", not to the second.
- The stripped binary holds the part of libwebrtc that is used plus tokio, serde and the spike. That is roughly what the
  engine will add to the app per architecture. The `.a` files are big because they hold every object and their
  symbols; the linker keeps only what is called.
- The echo figure is the echo return loss enhancement over the last three seconds of eight, for an echo that is the
  far end's audio 40 ms later at half the level (`calls-spike/src/echo.rs`). With the canceller off it is 0.0 dB. A real
  room's echo is harder than this one; the figure shows that the canceller is there and works on the platform, not how
  well it does in a room.
- iOS ran inside the simulator: `xcrun simctl spawn` started the spike's binaries (and its test binaries) built for
  `aarch64-apple-ios-sim`. The outputs are in `evidence/992/`.
- Android: running the binary needs `adb push` to the emulator, which factory runs may not use. The build links, which
  shows the NDK toolchain and the prebuilt engine fit together.
- Windows and Linux: the prebuilt engines for them are not on the factory's Mac, and neither can be built from it. The
  release workflow can try them (Linux needs clang 21 or newer, see below).

How to run it:

```sh
npm run calls-spike -- test                                      # the tests below, on this machine
npm run calls-spike -- run -- loopback                           # prints a JSON report
npm run calls-spike -- build --target aarch64-apple-ios-sim      # then: xcrun simctl spawn <device> <binary> loopback
npm run calls-spike -- build --release --target aarch64-linux-android
# two processes (or two machines sharing the folder):
calls-spike call callee --dir /tmp/call &  calls-spike call caller --dir /tmp/call
```

The tests (`calls-spike/tests/spike.rs`, and unit tests in `src/signal.rs` and `src/sdp.rs`):
- `a_loopback_call_carries_audio_and_video_with_echo_cancellation_on`
- `two_processes_call_each_other`
- `the_echo_canceller_takes_out_the_echo`
- `a_call_whose_offer_names_another_certificate_does_not_connect`
- `stale_and_foreign_signals_are_ignored`
- the envelope's round trip, Pika's own `call.end`, other namespaces and versions, and expiry; the fingerprint parser.

They are not part of `npm run verify`: they need the prebuilt engine, which CI would download (about 700 MiB on a
Mac). `src/calls-spike.test.ts`, which is in verify, checks the build script.

### How a build gets the engine

webrtc-sys's build script (`webrtc-sys` 0.3.55 `build.rs`) links LiveKit's prebuilt libwebrtc for the target:
- If `LK_CUSTOM_WEBRTC` is set, it uses that folder.
- Otherwise it downloads
  `https://github.com/livekit/rust-sdks/releases/download/webrtc-a545de4/webrtc-<triple>.zip` during the build. That
  is what CI does.
- `scripts/calls-spike.ts` sets `LK_CUSTOM_WEBRTC` from `PC_WEBRTC_PREBUILT` when that is set: the folder that holds
  `webrtc-a545de4/<triple>-release/` (the factory's Mac has them unpacked). The path is read from the environment and
  is in no committed file.

`<triple>` is webrtc-sys-build's `{mac|ios-device|ios-simulator|android|win|linux}-{arm64|x64}-release`; the script's
`webrtcTriple` maps Rust targets to it.

## Chosen crate: LiveKit's `libwebrtc` over `webrtc-sys`

| Crate | Version | Licence | What it is |
|---|---|---|---|
| `livekit` | 0.12.2 | Apache-2.0 | LiveKit room client. **Not used**: it needs a LiveKit server. |
| `libwebrtc` | 0.4.2 | Apache-2.0 | Safe Rust API: peer connection factory, peer connections, tracks, data channels, audio processing |
| `webrtc-sys` | 0.3.55 | Apache-2.0 | `cxx` bridge to Google's C++ libwebrtc |
| `webrtc-sys-build` | 0.3.21 | Apache-2.0 | Build helper that finds or downloads the prebuilt libwebrtc per target |
| Google libwebrtc (prebuilt) | tag `webrtc-a545de4` | BSD-3-Clause, with third-party parts | The engine itself, as a static library |

Why this one:
- It is Google's engine, not a reimplementation. The pure-Rust `webrtc` crate (webrtc-rs) has no echo canceller,
  noise suppressor or platform audio device module, and those are the reason for the decision above.
- It worked from Rust on the first try on macOS and in the iOS simulator, and builds for Android, with no Chromium
  toolchain: the engine comes prebuilt for every target the app ships.
- `webrtc-sys` exposes what a call needs from Rust: the platform audio device module (choose devices, start and stop
  recording and playout, `enable_builtin_aec`/`_agc`/`_ns` where the OS has them), the audio processing module
  (`AudioProcessingModule`, used for the echo test), frame encryption (`frame_cryptor`, for the later SFrame step) and
  desktop capture (desktop targets only).
- The prebuilt engine's `LICENSE.md` lists webrtc (BSD-3-Clause) and its third-party parts: abseil-cpp, boringssl,
  dav1d, ffmpeg, fft, fiat, g711, g722, libaom, libc++, libjpeg_turbo, libsrtp, libvpx, libyuv, ooura, openh264, opus,
  perfetto, pffft, portaudio, protobuf, rnnoise, spl_sqrt_floor, zlib. All are permissive or LGPL (ffmpeg); Apache-2.0
  and BSD are compatible with AGPL-3.0. See the open questions for ffmpeg and H.264.

## What the app needs from this (for #993 and #995)

- **Link flag on Apple platforms.** libwebrtc's Objective-C code adds categories, which a static library only links
  with `-ObjC`. webrtc-sys asks for it, but a dependency's `rustc-link-arg` does not reach the final binary, so without
  it the peer connection factory throws "unrecognized selector `stringForStdString:`" as it starts. The spike's
  `build.rs` adds it; the app's `build.rs` must too.
- **Android start-up.** The engine needs the JVM and the app's context:
  `libwebrtc::android::initialize_android_context(vm, context)` before the first factory, and `libwebrtc.jar` (in
  the prebuilt folder) in the Android project for the Java side of the audio device module.
- **Microphone and loudspeaker.** The spike pushes its own audio. A call uses the platform audio device module:
  `create_device_audio_track` and `acquire_platform_adm`. On iOS that is Apple's voice-processing audio unit, whose
  built-in echo canceller `enable_builtin_aec` turns on; elsewhere WebRTC's own AEC3, measured above. Not exercised yet:
  the simulator and the factory's runs have no microphone.
- **Camera.** The crate has no camera capture. The app captures frames itself (AVFoundation on Apple platforms,
  CameraX on Android, a capture crate on computers) and pushes them into a `NativeVideoSource`, as the spike pushes its
  test picture. The permission entries come with that: iOS has `NSCameraUsageDescription` already; the Mac needs
  `NSCameraUsageDescription` in `Info.macos.plist` and the `com.apple.security.device.camera` entitlement; Android has
  `CAMERA`.
- **Background.** Not measured: a process started with `simctl spawn` has no app lifecycle. From the platforms' rules:
  iOS keeps call audio running in the background only with the `audio` (and for CallKit `voip`) background modes and an
  active `playAndRecord` audio session; Android needs a foreground service of type `microphone` (and `camera` for
  video) while a call is up; computers keep running. #995 measures it in the app.
- **Size.** About 12–14 MiB per architecture (above).
- **Linux builds** need clang 21 or newer and the glib/gio headers; GCC breaks the C++ ABI silently
  (webrtc-sys `build.rs`, `configure_hermetic_libcxx`).

## Signalling: the protocol (#993)

No server. Every signal is a Marmot application message in the call's own chat, sent with MDK's `send_custom_event`, so
the chat's MLS group encrypts it and authenticates its sender. The code is `src-tauri/src/calls/`: `signal.rs` (the
envelope), `machine.rs` (the state machine, without I/O or clocks), `mod.rs` (MDK in and out) and
`commands/calls.rs`. Translated from Pika (`~/factory/repos/pika` at `dd226e2`, MIT): `rust/src/core/call_control.rs`,
`crates/pika-marmot-runtime/src/call.rs`, `call_runtime.rs` and `message.rs`. White Noise has no calls.

### Kind and envelope

- **Kind 10**, Pika's `CALL_SIGNAL_KIND_NUM` (`crates/pika-marmot-runtime/src/message.rs`). MDK reserves no kind 10;
  Brian allowed new event kinds for calls (2026-12-02). No tags.
- **Content**: Pika's `CallEnvelope` (`crates/pika-marmot-runtime/src/call.rs`), as JSON:

```json
{"v":1,"ns":"pika.call","type":"call.offer","call_id":"0b7c…","ts_ms":1764800000000,"body":{…}}
```

| Field | Meaning |
|---|---|
| `v` | 1. Another version is not a call signal. |
| `ns` | `"pika.call"`. Another namespace is not a call signal. |
| `type` | One of the types below (the Rust field is `message_type`, renamed for the wire). An unknown type is ignored, so a newer app's types do no harm. |
| `call_id` | Chosen by the caller: a random UUID (version 4), as Pika makes them. Every signal of a call carries it. Not empty. |
| `ts_ms` | When the signal was sent, in milliseconds since the Unix epoch, by the sender's clock. |
| `from` | Optional in Pika. This app never sends it, and ignores it: the MLS group says who sent a message. |
| `body` | Per type, below. |

| type | body | Sent by | When |
|---|---|---|---|
| `call.invite` | `{"video": false}` | caller | to ring. Pika's body holds MoQ session parameters instead; ours has no `video` there, so a Pika invite reads as an audio call. |
| `call.accept` | `{}` | callee | the user took the call |
| `call.reject` | `{"reason": "…"}` | callee | the call is refused: `declined`, `busy`, `unsupported_group` |
| `call.end` | `{"reason": "…"}` | either | the call is over: `user_hangup`, `timeout` |
| `call.offer` | `{"sdp": "…", "candidates": [{"mid", "mline", "candidate"}]}` | caller | after the accept, once ICE gathering is complete |
| `call.answer` | the same | callee | after the offer, once gathering is complete |
| `call.candidates` | `{"candidates": […]}` | either | at most once per side, after its offer or answer, for candidates found late |

`call.invite` to `call.end` and their reasons are Pika's. **`call.offer`, `call.answer` and `call.candidates` are ours**:
Pika carries media over MoQ relays and has no SDP. Candidates are gathered first and travel with the SDP, then at most
once more, so a call needs one or two messages per side for the media, never one per candidate. In every spike run one
offer and one answer were enough.

### States

Pika's `CallStatus` without `Active`, which the media engine will say (#995):

| State | Means |
|---|---|
| `offering` | outgoing: the invite went out, nobody answered |
| `ringing` | incoming: it rings here |
| `connecting` | accepted: offer, answer and candidates go between the two |
| `ended` with a `reason` | over. The reason is one of the wire's, or one this device notes: `answered_elsewhere`, `declined_elsewhere`, `glare`, `publish_failed` |

```
caller                                        callee
start  ── call.invite ─────────────────────▶  ringing
offering                                      accept
connecting ◀─────────────────── call.accept ─ connecting
call.offer (SDP + all candidates) ─────────▶  remote SDP
remote SDP ◀── call.answer (SDP + candidates)
(call.candidates, at most once each way)
end ── call.end {user_hangup} ─────────────▶  ended
```

### Rules

- **One live call per account.** Starting one while another is live is refused (`Call`, problem `busy`), as Pika's
  "Already in a call".
- **Two people only.** A call is in a chat of exactly two members; `startCall` elsewhere is refused (`notOneToOne`), and
  an invite in a larger group is answered `call.reject {unsupported_group}` and rings nowhere, as Pika does. Groups up to
  four come as a mesh (#1013).
- **Ring timeout: 30 seconds**, Pika's offer timeout (`rust/src/core/mod.rs`, `CallOfferTimeout`), counted from the
  invite's `ts_ms` (or its arrival, if earlier). A call still `offering` or `ringing` then ends with `timeout` on each
  side, and each side sends `call.end {timeout}`, as Pika's `handle_call_offer_timeout`. An invite that arrives late
  rings for what is left; one whose time is up never rings.
- **Expiry: 60 seconds.** A signal whose `ts_ms` is more than 60 s away from this device's clock, before or after, is
  ignored: it belongs to a call that has rung out or ended, or it comes from a wrong clock. MDK also delivers older
  signals when an app catches up after being away; they ring nothing.
- **Busy.** An invite while another call is live is answered `call.reject {busy}`, and nothing rings, as Pika's inbound
  policy. The caller's call ends with `busy`.
- **Glare** (Pika has no rule; theirs end both calls `busy`). When an invite arrives from the person this device is
  calling in the same chat, while its own call is still `offering`, both sides keep the call whose `call_id` sorts
  first (bytewise). The side whose call sorts later ends its own call with `glare` and accepts the other at once, so the
  two connect without anyone pressing anything; the other side ignores the later invite. Both sides apply the same
  rule, so they agree without another message.
- **Answered on another device** (Pika drops its own account's signals). The account's devices all receive the invite
  and all ring. A `call.accept` from the account itself, for a call that rings here, ends it here with
  `answered_elsewhere`; a `call.reject` ends it with `declined_elsewhere`. This device's own signals coming back change
  nothing, because its call is no longer `ringing`. If two devices accept at the same moment, before either hears the
  other, both answer the caller's offer; the caller keeps the first answer it gets, and the other device's media never
  connects (it ends when the caller hangs up).
- **Who speaks for a call.** Only the other person, in the call's chat. Signals of unknown calls, from anyone else, in
  another chat, or out of turn (an answer before the accept, an offer to the caller, a second SDP) are ignored.
- **Duplicates.** A second invite with a known `call_id`, or one of a call that ended here, is ignored.
- **Publishing.** A call whose invite could not be published ends with `publish_failed`, as Pika's; an accept that could
  not be published leaves the call ringing. Signals go out one after another, in order.
- **The fingerprint.** The MLS group authenticates the sender, so the DTLS fingerprint in the offer is trusted. Each
  side checks that the DTLS certificate on the connection has it (`check_connection` in `calls-spike/src/engine.rs`);
  libwebrtc itself refuses the handshake when they differ, which the forged-fingerprint test shows. That check comes
  with the engine (#995).

### Out of the chat

Call signals never show in the chat, its preview or its unread count, as Pika's `classify_message` keeps kind 10 out
(`is_chat_visible`, `increments_unread`). MDK stores them as custom events. It does not let them change the chat list's
preview, activity or unread count, or notify; it does show them as rows of the conversation window, so the app leaves
every kind 10 out of the window (`calls::is_call_signal`, in `conversation/window.rs`). Search reads chat messages
only. MDK keeps the stored signals: there is no way to send a message that expires by itself without the chat's
disappearing-messages setting.

### Commands and the subscription

All name the scope, as every scoped command does. Refusals are `CommandError` `Call` with a `problem`: `busy`,
`notFound`, `wrongState`, `notOneToOne`.

| Command | What it does |
|---|---|
| `startCall(scopeId, groupIdHex, video)` | Rings the other person of the chat. Answers with the call, `offering`, once the invite was published. |
| `acceptCall(scopeId, callId)` | Takes a call that rings here; `connecting` once the accept was published |
| `declineCall(scopeId, callId)` | Declines a call that rings here: `ended` `declined` at once, then the caller is told |
| `endCall(scopeId, callId)` | Hangs up a live call in any state: `ended` `user_hangup` at once, then the other side is told |
| `sendCallSignal(scopeId, callId, signal)` | `{type: "offer" \| "answer", sdp, candidates}` or `{type: "candidates", candidates}`, in turn |
| `openCallChanges(scopeId, channel)` | The `callChanged` subscription: `{ calls }`, the live call and those that ended in the last minute, each with `remote` (the other side's SDP and candidates). Every update is the whole list. |

The account's calls start on the first of these and stop with the account's scope. Since the call screens (#995) the
app follows the active account's calls (`openCallChanges`) as soon as the account is open, so that a call can ring.
Waking a sleeping phone for an invite needs the push server (later).

## The front end's call machine (#994)

`src/features/calls/machine.ts` is what the call screens (#995, boards 1.7.2 and 1.7.3) show, as a pure function
`reduce(machine, event)`: no clock, no I/O; every event carries its time. `useCall(scopeId)` (`useCall.ts`) feeds it
the `callChanged` lists, the answer to `startCall` and the media engine's word, and sends the user's actions.

| Phase | Comes from |
|---|---|
| `idle` | no live call, or the screen of one that is over was closed |
| `ringingOut` | `offering` |
| `ringingIn` | `ringing` |
| `connecting` | `connecting` |
| `connected` | the media engine says the connection is up. The back end has no such state (Pika's `Active` is the engine's), and a later `connecting` does not take it back. The timer runs from here. |
| `ended` | `user_hangup` once taken, or one's own call stopped while ringing out; `answered_elsewhere` |
| `missed` | `timeout` either way; an incoming call whose caller stopped (`user_hangup`) before it was taken |
| `declined` | `declined`, `busy`, `declined_elsewhere` |
| `failed` | `publish_failed`, `unsupported_group`, a reason this app does not know, or `media_failed`: the engine could not connect. Then the app ends the call with `endCall`, so the other side is told, and the screen keeps "failed". |

A machine shows one call. A live call that the list shows takes the place of none or of one that is over; a second live
call does not replace the one shown. In glare the machine follows the other person's call that took the place of its
own. A list without the call shown is older than the answer to `startCall` and changes nothing. Once over, a call stays
as it ended until it is dismissed. `actionsOf` gives each board's buttons: Decline, Message, Accept while it rings here;
Minimise, Speaker, Turn camera on, Mute, End call from the moment it is placed or taken.

**The fake** (`src/backend/fake/areas/calls.ts`, `fake.calling`) plays the other person: `ring`, `answer`, `reject`,
`hangUp`, `failMedia`, and three scenarios, also from the browser build's address:
- `/?call=incoming`: Ana calls; it rings until taken, declined or 30 s are up.
- `/?call=answered`: a voice call to Ana, answered after 2 s; it connects 1 s later.
- `/?call=failed`: the same call, whose connection fails 1 s after the answer.

The fake also plays the media engine: a call that was taken says `media: "connected"` 1 s later, or `"failed"` when it
was told to fail. `useCall` turns each call's `media` into the machine's `media` events (see [Media](#media-996)).

## The call screens (#995)

`src/features/calls/CallScreen.tsx` draws the machine over the whole app (`CallOverlay`, in the screens' overlay), always
dark, at every width:
- `ringingIn`: board 1.7.2, Decline, Message and Accept. **Message** declines the call and opens the chat with the
  caller.
- `ringingOut`, `connecting`, `connected`: board 1.7.3, with "Ringing…", "Connecting…" or the timer under the name.
  Minimise turns the screen into a bar over the app (the app moves down under it); the bar opens the call again and
  has End call.
- Over: a call this user declined or hung up closes at once; one the other side ended, that was missed, refused or
  failed says so ("Call ended", "Missed call", "Call declined", "Call failed") for two seconds, then closes.
- Speaker, Turn camera on and Mute go on and off on screen. Mute turns the microphone off in the engine (#996); Speaker
  waits for the phone call plugin's audio routing (#1000), the camera for video (#998).

`tests/browser/calls/` is the app with the design's chats, where Astrid Holm calls; `calls.spec.ts` plays each case.

## Media (#996)

The back end sets up the media of a call that was taken by itself; the front end only shows how far it got. The code is
`src-tauri/src/calls/`: `media.rs` (the engine trait and `connect`), `webrtc.rs` (Google's libwebrtc, feature
`calls-media`), `sdp.rs` (the fingerprint), `fake_media.rs` (a fake engine for tests), and `mod.rs`, which follows the
call list. Translated from the spike (`calls-spike/src/engine.rs`); Pika and White Noise have nothing to follow here.

### How a call connects

- When a call becomes `connecting` (the callee took it, or glare took it at once), the account's call service opens a
  peer connection for it on the engine, and closes it when the call ends or leaves the list.
- **Caller:** creates the offer, waits until every candidate is gathered (at most 10 s, then sends what it found), and
  sends one `call.offer` with the SDP and the candidates. It waits for `call.answer` and applies it with its candidates.
- **Callee:** waits for `call.offer`, applies it with its candidates, answers once gathering is complete, and sends one
  `call.answer`.
- Candidates that arrive later in `call.candidates` are added while the connection is made. This side never sends
  `call.candidates`: it gathers everything first (no trickle per candidate, as Brian decided on 2026-12-03, where the
  design audit's card said "trickle ICE").
- **The fingerprint.** Once the connection is up, each side reads the fingerprint of the DTLS certificate the other side
  showed (libwebrtc's statistics: the transport's remote certificate) and checks it against the one `a=fingerprint` line
  of the other side's SDP, which came in an MLS-authenticated message. Another certificate, or an SDP with two
  different fingerprints or none, fails the call. libwebrtc itself refuses a handshake whose certificate differs from
  the SDP (the spike's forged-fingerprint test); the app's check makes the rule its own and does not depend on that.
- **Time limit: 30 s** from the moment the call was taken to the checked connection. Then the call fails.
- A connection that was up and is lost (libwebrtc's `failed` or `closed`) fails the call.
- **STUN:** `stun:stun.l.google.com:19302` (`media::STUN_SERVERS`), so that a direct path is found across home routers.
  TURN comes later with an "always relay calls" setting (Brian, 2026-12-03), so the design audit's "TURN from
  configuration" and its command are not built. Tests use no STUN: host candidates are enough on one machine.
- **Audio:** the platform's audio device module, microphone and loudspeaker, with libwebrtc's echo cancellation, noise
  suppression and gain control (Apple's voice-processing unit on iOS). Audio only: video is #998.
- **Mute** (`setCallMuted(scopeId, callId, muted)`): the microphone track is disabled, so the other side hears silence;
  the connection stays. A call muted while it still rings starts muted. `Call` `notFound` for a call that is over.

### What the front end sees

Each `Call` in the list has `media`: `waiting` (not taken, or offer, answer and connection on their way), `connected`
(the connection is up and its certificate checked), or `failed` (it could not be made, the certificate was another, the
30 s ran out, the build has no engine, or the connection was lost). `connected` is Pika's `Active`. Only a call that is
`connecting` changes it; a call that is over keeps what it had. `useCall` turns `connected` into the machine's
`connected` phase (the timer runs from then, also for a screen opened later), and `failed` into `failed` with
`media_failed`: it ends the call with `endCall` once, so the other side hears `user_hangup`.

### Sounds

`src/features/calls/sounds.ts` plays two tones with the Web Audio API, so the app ships no sound files. Neither White
Noise nor the design has call sounds.
- **Ringtone**, while a call rings here: 440 Hz and 480 Hz together, 1.5 s on and 2.5 s off.
- **Ringback**, while a call rings at the other end: the European tone, 425 Hz, 1 s on and 4 s off.
- They stop as soon as the call is taken, declined, missed or hung up. They play only while the app runs; the system's
  ringing of a phone is #1000.

### The feature `calls-media`

The engine is linked only with the cargo feature `calls-media` (`src-tauri/Cargo.toml`), off by default until Brian
answers open questions 2 and 4. A build without it uses `NoEngine`: a call can ring and be taken, and then fails at once
("Call failed"). With it, `src-tauri/build.rs` adds `-ObjC` on Apple platforms (see above); and today the app aborts as
it opens an account (below).

### Tests

- `src-tauri/src/calls/media_tests.rs`: `connect` between two fake peer connections: one signal each way, a forged
  certificate refused on the side that checks it, late candidates added, a call that ends or a signal that cannot be
  sent stops it. `sdp.rs`: the fingerprint parser.
- `src-tauri/tests/call_media.rs` (two clients and a relay on this machine, fake engine, in `npm run verify`): a voice call
  connects by itself with one offer and one answer, Mute reaches the other side as silence and back, hang-up closes both
  connections; a call muted while ringing starts muted; a forged certificate fails the call; no microphone, or a lost
  connection, fails it.
- `src-tauri/tests/call_media_webrtc.rs`, on Google's libwebrtc with a tone instead of the microphone. Run with
  `npm run test:calls-media`, which builds the back end with the feature and finds the engine as the spike's script
  does (`PC_WEBRTC_PREBUILT` or the download). Not in `npm run verify`, for the engine's download (open question 2).
  - Two of the app's peer connections set up by `media::connect`, the signals passed between two call lists: one offer
    and one answer, the certificate checked on both sides, audio both ways at about -13 dBFS (the tone is -10), Mute
    makes it silence and back, a closed connection is seen as lost on the other side. **Passes.**
  - An offer whose fingerprint was changed on its way does not connect. **Passes.**
  - The same call between two installations over a relay, through MDK. **Aborts** as the first account opens its
    database: see open question 4.

### Blocked: the engine and the app's database cannot be linked together yet

With `calls-media`, every binary of the back end links two copies of the same C library: libwebrtc's BoringSSL (inside
the prebuilt `libwebrtc.a`, through `webrtc-sys`) and OpenSSL's libcrypto, which MDK's database brings
(`storage-sqlite` → `rusqlite` feature `bundled-sqlcipher-vendored-openssl` → `openssl-sys`/`openssl-src`). The linker
reports 2237 duplicate symbols (`BIO_new`, `EVP_MD_CTX_get0_md`, `EC_KEY_new_by_curve_name`, …), keeps one copy of each,
and SQLCipher then calls BoringSSL's functions with OpenSSL's structures: the process aborts (SIGABRT) as soon as an
account's database is opened. The engine alone works (the two tests above). So **the feature must stay off** until this
is solved, and the app has no real media in any build yet. See open question 4.
- `src/features/calls/useCall.test.tsx`, `sounds.test.tsx`, and `tests/browser/call-media.spec.ts`: the screens follow
  `media`, Mute reaches the back end, the ringtone and the ringback play and stop.

## Not done here

- Android run on the emulator (needs `adb`), Windows and Linux builds (no engine for them on this Mac).
- STUN: the calls above used host candidates on one machine. The command line takes `--stun stun:host:port`; no run
  used an outside server, as factory runs use no outside services. The app's STUN server is untested for the same
  reason.
- Microphone, camera and background behaviour in the app (above): the factory's machines have no microphone, so the
  app's device audio (`AudioInput::Device`) has not been heard; the tests send a tone (`AudioInput::Tone`).
- A call between two machines across the internet, and TURN.
- The web-view test page of the design audit (boards 1.7.2–1.7.4, 2.1.5): it was to test `RTCPeerConnection`,
  `getDisplayMedia` and encoded transforms in the web views, which the decision of 2026-12-03 replaces. The same
  questions are answered from Rust above. The call screens themselves are #995.

## Open questions for Brian

1. **H.264 and ffmpeg in the engine.** The prebuilt libwebrtc contains openh264 and ffmpeg. H.264 is covered by
   patents, and Cisco's patent licence covers only Cisco's own openh264 binaries, not ones compiled into ours. Should
   the app offer only VP8/VP9/AV1 and Opus (the spike's calls negotiated VP8 and Opus by themselves), or keep H.264
   for hardware encoding on phones? ffmpeg is LGPL; linked statically into an AGPL app whose source is public, that is
   allowed, but it adds a licence to the app's notices.
2. **When the engine goes into the app.** Linking it adds about 12–14 MiB per architecture and a download of 50–700 MiB
   per target to every CI build. Behind a cargo feature until calls ship, or straight in? (#996 put it behind
   `calls-media`, off, so nothing changes for builds until this is answered.)
3. **Which public STUN server.** A STUN server learns the public address of everyone who calls. #996 uses Google's
   (`stun:stun.l.google.com:19302`), the one most WebRTC apps use; another operator, or our own later, is one line in
   `media::STUN_SERVERS`.
4. **BoringSSL in libwebrtc against OpenSSL in SQLCipher** (above). Which way out?
   - **a. The engine in its own dynamic library** (a small crate of ours that links libwebrtc and exports only a narrow C
     interface, its BoringSSL hidden inside). Works on every platform without changing MDK; costs a C interface
     between the app and the engine, and packaging per platform (a framework embedded in the iOS app, a `.dylib`,
     `.so` or `.dll` beside the app elsewhere), which touches the native projects.
   - **b. Rename BoringSSL's symbols in the prebuilt engine** (`llvm-objcopy --redefine-syms` over `libwebrtc.a`, as a
     build step per target). No change to the app's shape; needs llvm-objcopy in every build (not on the factory's
     Mac) and a step that must follow every new engine release.
   - **c. Ask MDK** for SQLCipher on the system's crypto (CommonCrypto on Apple platforms) instead of vendored OpenSSL.
     Solves Apple platforms only; Android, Windows and Linux would still need a or b.
   - **d. Build libwebrtc ourselves** with `BORINGSSL_PREFIX` or against OpenSSL. The spike chose the prebuilt engine to
     avoid Chromium's toolchain; this brings it back.
   I'd recommend a: it is the only one that needs neither upstream nor a patched archive, and the engine's interface is
   already narrow (`MediaEngine`/`MediaSession` in `media.rs`).
