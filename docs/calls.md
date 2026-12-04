# Calls: the media engine (spike #992)

Status: **spike done on macOS and the iOS simulator; Android built, not run; Windows and Linux not built.** The spike
is the crate in `calls-spike/`, outside the app: nothing of it is linked into peoples.chat yet. #993 (signalling) and
#995 (call screens) build on it.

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

## Signalling: Pika's envelope, extended

Pika (`~/factory/repos/pika` at `dd226e2`, MIT) sends call signals as Marmot application messages of kind 10
(`CALL_SIGNAL_KIND_NUM`, `crates/pika-marmot-runtime/src/message.rs`). The envelope is `CallEnvelope` in
`crates/pika-marmot-runtime/src/call.rs`:

```json
{"v":1,"ns":"pika.call","type":"call.invite","call_id":"…","ts_ms":1764800000000,"from":"…","body":{…}}
```

The message type travels as `type` (the Rust field is `message_type`, renamed for the wire); `ts_ms` is the sending
time and `from` is optional. A signal with another `v` or `ns`, or of an unknown type, is not a call signal and is
ignored (`parse_call_signal`).

Pika has `call.invite`, `call.accept`, `call.reject` and `call.end`; reject and end carry `{"reason": …}` with reasons
such as `user_hangup`, `timeout`, `declined`, `runtime_error` and `auth_failed`. Pika carries media over MoQ relays, so
invite and accept carry MoQ session parameters and there is no SDP. The spike adds three types in the same envelope
(`calls-spike/src/signal.rs`), for #993 to take over:

| type | body | When |
|---|---|---|
| `call.offer` | `{"sdp": "…", "candidates": [{"mid", "mline", "candidate"}]}` | Caller, once gathering is complete |
| `call.answer` | the same | Callee, once gathering is complete |
| `call.candidates` | `{"candidates": […]}` | At most once more per side, for late candidates. No trickle per candidate. |

In every run above one offer and one answer were enough: all candidates were gathered before they went out.

The MLS group authenticates the sender, so the fingerprint in the offer is trusted. Each side checks that the DTLS
certificate on the connection has it (`check_connection` in `calls-spike/src/engine.rs`); libwebrtc itself refuses the
handshake when they differ, which the forged-fingerprint test shows. Signals older than 60 seconds, or of another call,
are ignored; #993 settles the age and keeps signals out of the timeline and the chat list.

## Not done here

- Android run on the emulator (needs `adb`), Windows and Linux builds (no engine for them on this Mac).
- STUN: the calls above used host candidates on one machine. The command line takes `--stun stun:host:port`; no run
  used an outside server, as factory runs use no outside services.
- Microphone, camera and background behaviour in the app (above).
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
   per target to every CI build. Behind a cargo feature until calls ship, or straight in?
