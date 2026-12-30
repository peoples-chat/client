# Calls: the media engine (spike #992)

Status: **spike done on macOS and the iOS simulator; Android built, not run; Windows and Linux not built.** The spike
is the crate in `calls-spike/`. **Signalling (#993) is in the app**: the crate `pc-calls` (`core/crates/calls/`) and
`core/crates/domain/src/calls/`, specified under
[Signalling](#signalling-the-protocol-993) below. #995 (call screens) builds on both. **Media (#996) is in the app**
with the cargo feature `calls-media`, **on in every build since #1048**: see [Media](#media-996), and
[How the build separates BoringSSL from OpenSSL](#how-the-build-separates-boringssl-from-openssl-1048). **Two-person
video (#998)** goes on the same connection: see [Video](#video-998). **Group calls of up to four (#1013)** are a mesh of
such connections: see [Groups](#groups-1013).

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

webrtc-sys's build script (`webrtc-sys` 0.3.55 `build.rs`) links LiveKit's prebuilt libwebrtc for the target from the
folder `LK_CUSTOM_WEBRTC` names; without it, it would download the engine itself. Since #1048 every build sets it, to
a copy of the engine with BoringSSL's symbols renamed (next section):
- `scripts/webrtc-engine.ts` finds the engine for the target: a hand-set `LK_CUSTOM_WEBRTC`; or
  `<root>/webrtc-a545de4/<triple>/`, with `<root>` the folder `PC_WEBRTC_PREBUILT` names, or else a cache of the user's
  (`~/Library/Caches/peoples-chat/webrtc` on a Mac, `$XDG_CACHE_HOME/peoples-chat/webrtc` or
  `~/.cache/peoples-chat/webrtc` on Linux, `%LOCALAPPDATA%\peoples-chat\webrtc` on Windows). If the engine is not
  there, it downloads it from where webrtc-sys would:
  `https://github.com/livekit/rust-sdks/releases/download/webrtc-a545de4/webrtc-<triple>.zip`. That is what CI does.
- It writes the renamed copy next to the engine, as `<triple>.pc-bssl-<version>/`, once; later builds use it as it is.
- `scripts/with-tools.ts`, which every npm script and Tauri's `build.runner` (`scripts/cargo.sh`) go through, does this
  for the target cargo is given (`--target`, else `CARGO_BUILD_TARGET`, else this machine) and sets `LK_CUSTOM_WEBRTC`
  to the copy and `PC_WEBRTC_TARGET` to the target. Tauri's iOS and Android builds call the runner again with their
  `--target`, which then prepares that target's engine.
- `src-tauri/build.rs` stops a build whose `LK_CUSTOM_WEBRTC` is not a renamed copy for its target (a plain `cargo
  build` outside the npm scripts), with the command that prepares one: `node scripts/webrtc-engine.ts <target>`.

`<triple>` is webrtc-sys-build's `{mac|ios-device|ios-simulator|android|win|linux}-{arm64|x64}-release`;
`webrtcTriple` in `scripts/webrtc-engine.ts` maps Rust targets to it. Paths are read from the environment and are in no
committed file.

### How the build separates BoringSSL from OpenSSL (#1048)

The prebuilt `libwebrtc.a` contains BoringSSL, Google's OpenSSL fork, which libwebrtc uses for DTLS and SRTP. MDK's
database brings OpenSSL itself: `storage-sqlite` → `rusqlite` feature `bundled-sqlcipher-vendored-openssl` →
`openssl-sys`/`openssl-src`. Both define the same C names (2237 of them: `BIO_new`, `EVP_MD_CTX_get0_md`,
`EC_KEY_new_by_curve_name`, …). Linked as they come, the linker keeps one of each, SQLCipher calls BoringSSL's
functions with OpenSSL's structures, and the app aborts (SIGABRT) as an account's database opens. That is what #996
found.

The build renames BoringSSL's symbols inside a copy of the engine (option b of open question 4, the foreman's decision
of 2026-12-05):

1. **Which objects are BoringSSL's.** The archive keeps only file names, but the engine's `webrtc.ninja` has GN's link
   line with every object's path. An object whose file name that line gives only under `third_party/boringssl/` is
   BoringSSL's (431 on macOS). Nine file names are BoringSSL's and another library's too (`convert.o` is also libyuv's,
   whose functions webrtc-sys's bridge calls; `mem.o` also ffmpeg's and dav1d's); such an object is BoringSSL's when it
   defines a name of BoringSSL's headers (`include/third_party/boringssl/src/include/openssl/*.h`, shipped with the
   engine) or shares a symbol with the objects above.
2. **Which symbols.** Every external C symbol those objects define, from `llvm-nm --extern-only` over the archive:
   the API, the assembly routines (`sha256_block_data_order`, `OPENSSL_armcap_P`) and the internal ones; 3138 on
   macOS. C++ symbols (`bssl::`) are left alone: OpenSSL has none.
3. **The rename.** `llvm-objcopy --redefine-syms` over the whole archive, so definitions and every use inside libwebrtc
   change together: `SSL_new` becomes `PC_BSSL_SSL_new` (`_SSL_new` → `_PC_BSSL_SSL_new` on Apple platforms). The
   list is kept in the copy as `redefine-syms.txt`, and `pc-bssl-renamed.json` records the source and target.
   `llvm-nm` and `llvm-objcopy` are those of the pinned toolchain (`llvm-tools-preview` in `rust-toolchain.toml`), so
   no build needs another LLVM. On the Mac it takes about a second.

4. **iOS: the Objective-C categories.** libwebrtc's Objective-C categories (`NSString+StdString`,
   `RTCAudioSession+Configuration`, 12 objects) define no symbol anything refers to, so a linker loads them only with
   `-ObjC`; without them the factory stops at `+[NSString stringForStdString:]: unrecognized selector` (seen in the
   simulator). On macOS the app's `build.rs` passes `-ObjC`, and so do those of `pc-calls` and `pc-domain` for their own
   tests, since a build script's link argument reaches only its own crate's programs. On iOS that cannot work: Xcode does the last link, of the
   Rust library, and `-ObjC` there (as in rustc's own links for iOS) also loads every Tauri plugin's copy of Tauri's
   Swift code, which fails on 246 duplicate symbols. So for iOS targets the step moves the category objects out of the
   archive and joins them (`ld -r`) with a small object that defines `PC_WEBRTC_OBJC_CATEGORIES`, and
   `core/crates/calls/src/webrtc.rs` refers to that symbol: the linker loads the categories with it, in rustc's links and
   in Xcode's alike. The category objects are found by their local `_OBJC_$_CATEGORY_` symbols.

5. **Windows (#1076).** LiveKit's Windows engine is an MSVC library, `lib/webrtc.lib` (the one webrtc-sys links there),
   not `lib/libwebrtc.a`; `engineLibrary` in the script and `src-tauri/build.rs` name it per target. Its link line in
   `webrtc.ninja` is `build obj/webrtc.lib: alink …obj`. Chromium builds it with lld-link's `/lib`, which names the
   members by their paths (`obj/third_party/boringssl/boringssl/ssl_lib.obj`), so such a member is BoringSSL's by its
   path alone. x64 Windows puts no underscore in front of C names, and C++ names start with `?`. The same
   `llvm-objcopy --redefine-syms` renames inside the COFF library. The engine's zip is unpacked with Windows' own
   `%SystemRoot%\System32\tar.exe`, run in the folder with the zip's name only: under Git Bash a plain `tar` is GNU tar,
   which took `C:\…` for a remote host in v0.1.5's build. `src/webrtc-engine.test.ts` builds a small COFF library as
   lld-link does, renames it and links the copy with lld-link; the real engine is only on GitHub's Windows runner.

Nothing outside libwebrtc may call BoringSSL by name: webrtc-sys's bridge calls libwebrtc's C++ API and libyuv, not
BoringSSL. A call of a renamed name from outside would no longer link. The copy's folder name carries the recipe's
version (`RENAME_VERSION`), so a change to it makes a new copy; a new engine (another `WEBRTC_TAG`) is a new folder too.

Tests:
- `src-tauri/tests/ssl_symbols.rs` (in `npm run verify`): the renamed `libwebrtc.a` the build linked and the
  `libcrypto.a`/`libssl.a` openssl-src built define no external symbol in common; and in the app binary every name of
  OpenSSL's API (`SSL_`, `EVP_`, `BIO_`, `ERR_`, `CRYPTO_`, …) comes from one library only, never from BoringSSL
  unrenamed, with both libraries present. On the unrenamed engine both fail (#1048's report).
- `src/webrtc-engine.test.ts`: which engine and folder a build gets per target, how objects and symbols are chosen
  (libyuv's `convert.o` kept), and a real rename of a small archive built from three C files; for Windows, the unpack
  command, `webrtc.lib`, members named by path, and a rename of a small COFF library that lld-link then links.
- `core/crates/domain/tests/call_media_webrtc.rs`, `a_voice_call_between_two_installations_carries_audio`: two installations,
  each with its database, call each other over a relay with the engine linked: audio both ways.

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
  the prebuilt folder) in the Android project for the Java side of the audio device module. Built in #1050: see
  [Android](#android-1050).
- **Microphone and loudspeaker.** The spike pushes its own audio. A call uses the platform audio device module:
  `create_device_audio_track` and `acquire_platform_adm`. On iOS that is Apple's voice-processing audio unit, whose
  built-in echo canceller `enable_builtin_aec` turns on; elsewhere WebRTC's own AEC3, measured above. Not exercised yet:
  the simulator and the factory's runs have no microphone.
- **Camera.** The crate has no camera capture. The app captures frames itself and pushes them into a
  `NativeVideoSource`, as the spike pushes its test picture. #998 takes them from the web view's camera, one platform
  for all (see [Video](#video-998)), with the permission entries.
- **Background.** Not measured: a process started with `simctl spawn` has no app lifecycle. From the platforms' rules:
  iOS keeps call audio running in the background only with the `audio` (and for CallKit `voip`) background modes and an
  active `playAndRecord` audio session; Android needs a foreground service of type `microphone` (and `camera` for
  video) while a call is up; computers keep running. #995 measures it in the app.
- **Size.** About 12–14 MiB per architecture (above).
- **Linux builds** need clang 21 or newer and the glib/gio headers; GCC breaks the C++ ABI silently
  (webrtc-sys `build.rs`, `configure_hermetic_libcxx`).

## Signalling: the protocol (#993)

No server. Every signal is a Marmot application message in the call's own chat, sent with MDK's `send_custom_event`, so
the chat's MLS group encrypts it and authenticates its sender. The code is the crate `pc-calls`,
`core/crates/calls/src/`: `signal.rs` (the envelope) and `machine.rs` (the state machine, without I/O or clocks); and in
the app `core/crates/domain/src/calls/mod.rs` (MDK in and out) and `api/calls.rs`, which asks the system through the
port `CallScreen` (`src-tauri/src/plugins/call.rs` in the app). Translated from Pika
(`~/factory/repos/pika` at `dd226e2`, MIT): `rust/src/core/call_control.rs`,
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
| `call.invite` | `{"video": false}`, and `"group": true` in a group (#1013); in a ring again also `"in_call": [{"id", "at"}]` (#1067) | caller; in a group also one in the call | to ring. Pika's body holds MoQ session parameters instead; ours has no `video` there, so a Pika invite reads as an audio call. A ring again ([Add people](#add-people-1067)) names everyone in the call and when they joined. |
| `call.accept` | `{}` | callee | the user took the call, or joined a group call |
| `call.reject` | `{"reason": "…"}` | callee | the call is refused: `declined`, `busy` (`unsupported_group` from builds before the mesh) |
| `call.end` | `{"reason": "…"}` | either | the call is over, or in a group this member left it: `user_hangup`, `timeout`, `full` |
| `call.offer` | `{"to": "…", "sdp": "…", "candidates": [{"mid", "mline", "candidate"}]}` | the one of a pair who joined first | after the other's accept, once ICE gathering is complete |
| `call.answer` | the same | the other one | after the offer, once gathering is complete |
| `call.candidates` | `{"to": "…", "candidates": […]}` | either | at most once per side of a pair, after its offer or answer, for candidates found late |

`to` names the member a media signal is for (lowercase hex), since every member of a group receives every signal
(#1013). A call of two may leave it out, as builds before the mesh did; this app's media engine always sends it.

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
- **Two people, or a group of up to four in the call.** Pika refuses invites in groups (`unsupported_group`); since the
  mesh (#1013) this app calls in every chat with someone else in it, and a group call is a mesh of up to four: see
  [Groups](#groups-1013). `startCall` in a chat with nobody else is refused (`notOneToOne`).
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
- **Duplicates.** A second invite with a known `call_id`, or one of a call that ended here, is ignored; but a later
  invite with `in_call` of a group call is a ring again ([Add people](#add-people-1067)).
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
every kind 10 out of the window (`calls::is_call_signal`, in `conversation/window.rs`), except one row per call that is
over, which stands for the call as a line (#997, [below](#the-entry-points-and-the-line-of-a-call-997)). Search reads chat messages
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
| `ringAgain(scopeId, callId)` | In a group call this account is in: the invite again, so that the members not in it ring ([Add people](#add-people-1067)). `wrongState`, `full`, `notFound` |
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
- `/?call=video`: a video call to Ana, answered as `answered`; her camera (a drawn figure, `fakePeerPicture`) is on once
  it connects (#998).
- `/?call=incoming-video`: Ana calls with video; her camera is on once the call is taken and connects.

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
  moves a phone's sound to the loudspeaker and back (the phone call plugin, #1000, below). The camera sends video since
  #998 (see [Video](#video-998)).

`tests/browser/calls/` is the app with the design's chats, where Astrid Holm calls; `calls.spec.ts` plays each case.

## The entry points and the line of a call (#997)

Boards 1.5.1 (m-chat), 2.1.1 (d-chats), 1.6.1 (m-contact) and 2.1.2 (d-details). White Noise has no calls.

- **Where a call starts.** A chat of two has "Start a video call" and "Start a voice call" in its header, before Search
  (`src/features/calls/entry.tsx`); on a computer the details button follows them, as d-chats. On a phone the calls
  take the details button's place, as m-chat draws it, and the title opens the details. Its details have the round
  buttons Voice and Video before Mute and Search (m-contact; the board's Message is the conversation itself). A press
  asks the account's call overlay to `startCall`; a refusal (another call is live) is a toast.
- **Where it does not.** A note to self, a chat with someone blocked, an
  invitation not yet taken, a chat the user left or that is ending, and a build without a media engine.
  `callsAvailable()` says whether the build has one (`media::available`): every build with `calls-media`, Android's
  once the activity started the engine (#1050). This replaces the design audit's "where P1 found no WebRTC": since the decision of
  2026-12-03 the engine is the Rust core's, not the web view's.
- **The line.** The conversation window keeps, of each call that is over, its first `call.end` or `call.reject`, with
  a `call` (`calls/line.rs`): who rang (the sender of `call.invite`), voice or video, `answered` (with the seconds from
  `call.accept` to the end, by the senders' clocks), `declined` (`call.reject {declined}` before an accept) or
  `missed` (rang out, stopped by the caller, or `busy`). The other signals stay out. A call still live, an invite in a
  group (`unsupported_group`), or a call whose invite is not in the window, has no line. The front end draws it as a
  system line: "Voice call, 04:12"; for the callee "Missed voice call" (red, as the call log's missed calls) and
  "Declined voice call"; for the caller "Voice call, not answered" and "Voice call declined". Lines are rows of their
  own and have no actions; they do not count as unread, and the chat list's preview does not show them (MDK's).
- **Not done:** the lines of a call that spans the window's edge (its invite above the oldest row loaded) appear once
  the window pages up to the invite. The call log (P8) reads the same signals.

## Media (#996)

The back end sets up the media of a call that was taken by itself; the front end only shows how far it got. The code is
`core/crates/calls/src/`: `media.rs` (the engine trait and `connect`), `webrtc.rs` (Google's libwebrtc, feature
`calls-media`), `sdp.rs` (the fingerprint), `fake_media.rs` (a fake engine for tests), and the app's
`core/crates/domain/src/calls/mod.rs`, which follows the call list. Translated from the spike (`calls-spike/src/engine.rs`); Pika
and White Noise have nothing to follow here.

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
  suppression and gain control (Apple's voice-processing unit on iOS). Video: see [Video](#video-998).
- **One factory per call.** The process has one engine (`media::default_engine`), and each call gets a libwebrtc peer
  connection factory of its own, which goes with the call. A factory that had carried a call did not play out the next
  one: the second call's receive streams got RTP but were never pulled from, and it heard nothing (#1048, found by
  `a_second_call_on_the_same_engine_carries_audio_as_the_first`). The exact cause inside WebRTC's audio state was not
  found; LiveKit's synthetic audio device restarts its playout as it should.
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
- They stop as soon as the call is taken, declined, missed or hung up. They play only while the app runs. On a phone the
  system rings a call that rings here (#1000, below), so the app plays the ringback only (`appTone`).

## The phone's own call screen (#1000)

[plugins/call/README.md](../plugins/call/README.md) has it all. In short:
- **iOS:** CallKit. Each call is reported to a `CXProvider` (incoming, outgoing, answered, connecting, connected,
  ended, muted), and the audio session goes to libwebrtc's `RTCAudioSession` once CallKit has activated it. Speaker
  overrides the output to the loudspeaker. The `audio` background mode keeps the sound going in the background.
- **Android:** a self-managed ConnectionService. The incoming call notification has a full-screen intent and `CallStyle`,
  and rings. A foreground service of type `phoneCall` keeps the call going. A proximity lock darkens the screen at the ear.
  Speaker goes over Telecom's routes, and back to a Bluetooth headset first.
- **The back end** follows every account's call list from the moment its calls start (`calls/system.rs` and
  `calls/phone.rs` in the core, over the port `PhoneCallScreen`), so the system hears of a call while the page is away too. The system's Answer, Decline, End and
  Mute act on the calls. Where the sound went, and the system's Mute, reach the page as `callAudioChanged`.
  `setCallSpeaker(scopeId, callId, speaker)` is the page's Speaker; it changes nothing on a computer.
- Ringing a phone whose app is closed (VoIP push, PushKit) is P10.

### The feature `calls-media`

The engine is linked with the cargo feature `calls-media` (`src-tauri/Cargo.toml`), on by default since #1048, so every
build of the app has real call media. With it, `src-tauri/build.rs` adds `-ObjC` on Apple platforms (see above) and
checks that the engine is the renamed copy. **Android** starts it from the activity (next section). A build with
`--no-default-features` uses `NoEngine`: a call can ring and
be taken, and then fails at once ("Call failed"); `PC_WEBRTC_SKIP=1` then saves preparing an engine.

### Android (#1050)

- **The start.** `MainActivity.onCreate` calls `CallEngine.start(this)` (`chat.peoples.calls.CallEngine`, in the app
  module) after Tauri's own start. Its native half (`src-tauri/src/calls/android.rs`, which passes on to
  `core/crates/calls/src/android.rs`) calls
  `libwebrtc::android::initialize_android_context` with the JVM and the application context, once for the process
  (`EngineStart`): a later activity does nothing, and a start that failed is not tried again. It must run on a thread
  of Java's: libwebrtc finds `livekit.org.webrtc.*` (`WebRtcClassLoader`, `ContextUtils`) with `FindClass`, which on a
  thread started in Rust, such as the runtime's workers, sees only the system's classes.
- **No factory before it.** On Android `media::default_engine` is the libwebrtc engine behind `StartedEngine`
  (`engine_start.rs`): a call taken before the start (a process the background connection started, with no
  activity yet) fails as it connects, "the call engine was not started", without touching libwebrtc.
- **`libwebrtc.jar`** comes from the prepared engine (`android-arm64-release`, its renamed copy): `prepareEngine` in
  `scripts/webrtc-engine.ts` copies it to `src-tauri/gen/android/app/libs/` (ignored by git) for every Android build,
  also for `tauri android dev` without `--target`, since Gradle's first task needs it before the library is built.
  `app/build.gradle.kts` takes it as a dependency and stops the build when it is missing. `app/webrtc.pro` keeps its
  classes and `CallEngine` from R8: native code reaches them by name.
- **libwebrtc's JNI functions.** The jar's classes call into the engine by name (`Java_livekit_org_webrtc_…`, 224 in this engine:
  the audio device's `nativeDataIsRecorded` and the like), so the app's library must keep and export them. webrtc-sys
  prints the link arguments for that, but a dependency's `rustc-link-arg` applies to its own targets only (as `-ObjC`
  above): the library of #1048 had none of them. `prepareEngine` lists them once in the Android copy
  (`jni-symbols.txt`, as webrtc-sys's `configure_jni_symbols` finds them), and `src-tauri/build.rs` passes
  `--undefined=` for each and an anonymous version script exporting them to the link of the library
  (`rustc-link-arg-cdylib`); exact names there win over rustc's own `local: *`.
- **The call's audio.** Before each call's factory, `CallEngine.beginCall()` checks `RECORD_AUDIO` (the call fails
  without it), takes the audio focus (`AUDIOFOCUS_GAIN_TRANSIENT`, `USAGE_VOICE_COMMUNICATION`, so music pauses) and
  sets `MODE_IN_COMMUNICATION` (the phone's own echo canceller, and the earpiece). When the call closes, or its session
  goes, `endCall()` gives both back, once. A group call has a session for each other member (#1013): `beginCall()`
  runs with the first and `endCall()` with the last, so one member leaving keeps the others' audio
  (`engine_start_tests.rs` `a_group_call_holds_the_system_audio_until_its_last_session_closes`). #1000 (the phone call plugin) now reports each call to Telecom as a
  self-managed VoIP connection, which routes the speaker and Bluetooth; the engine's focus and mode stay for a call the
  system refused. The mode is the one Telecom sets for a VoIP connection; whether the second focus request is needed
  when Telecom holds the call is to be seen on the Pixel.
- **The microphone permission** is asked when a call is placed or taken (`start_call`, `accept_call`), before anything is
  sent: the phone plugin's `askMicrophone` shows Android's dialog the first time. Refused, the command answers `Call` with
  `noMicrophone` ("Calls need the microphone. Allow it in the phone's settings, then try again."); a call that rings here
  keeps ringing. iOS and computers ask by themselves when the call opens the microphone.
- **The BoringSSL rename** holds for the Android engine as for the others (`tests/ssl_symbols.rs` with the Android
  target, above).

### Tests

- `core/crates/calls/src/media_tests.rs`: `connect` between two fake peer connections: one signal each way, a forged
  certificate refused on the side that checks it, late candidates added, a call that ends or a signal that cannot be
  sent stops it. `sdp.rs`: the fingerprint parser.
- `core/crates/domain/tests/call_media.rs` (two clients and a relay on this machine, fake engine, in `npm run verify`): a voice call
  connects by itself with one offer and one answer, Mute reaches the other side as silence and back, hang-up closes both
  connections; a call muted while ringing starts muted; a forged certificate fails the call; no microphone, or a lost
  connection, fails it.
- `core/crates/domain/tests/call_media_webrtc.rs`, on Google's libwebrtc with a tone instead of the microphone, in
  `npm run verify` since #1048; `npm run test:calls-media` runs only the call tests.
  - Two of the app's peer connections set up by `media::connect`, the signals passed between two call lists: one offer
    and one answer, the certificate checked on both sides, audio both ways at about -13 dBFS (the tone is -10), Mute
    makes it silence and back, a closed connection is seen as lost on the other side. **Passes.**
  - An offer whose fingerprint was changed on its way does not connect. **Passes.**
  - Two such calls in a row on one engine, each heard both ways: the second was silent while the engine kept one
    factory for all calls (above). **Passes**, on macOS and in the iOS simulator.
  - The same call between two installations over a relay, through MDK, each with its own database: audio both ways
    above -30 dBFS. Aborted as the first database opened until #1048 separated BoringSSL from OpenSSL (above).
    **Passes.**
  - In the iOS simulator (`cargo test --no-run --target aarch64-apple-ios-sim`, then `xcrun simctl spawn` of the test
    binary) all four pass, one by one and in one process. A debug test binary there needs more stack than the default:
    on macOS the npm scripts set `RUST_MIN_STACK` (`with-tools.ts`), which `simctl spawn` does not pass on, so run
    `xcrun simctl spawn <device> launchctl setenv RUST_MIN_STACK 16777216` first (the app's own debug size,
    `executor.rs`). With the default 2 MiB, any test with two installations ends in a bus error (a stack overflow), the
    call tests without libwebrtc (`core/crates/domain/tests/calls.rs`) too.
- `src-tauri/tests/ssl_symbols.rs`: no symbol in common between the engine and OpenSSL (above).
- `src/features/calls/useCall.test.tsx`, `sounds.test.tsx`, and `tests/browser/call-media.spec.ts`: the screens follow
  `media`, Mute reaches the back end, the ringtone and the ringback play and stop.

## The call log (#999)

Boards 1.7.1 (m-calls) and 2.1.6 (d-calls). There is no store of calls of its own: the log is read from the call signals
MDK keeps (kind 10, above), so it is the same on every device of the account that has the chats, and it needs no new
event kind. White Noise has no calls; the rules follow the signals, Pika's.

### Rows (`core/crates/domain/src/calls/history.rs`)

The back end reads every kind-10 row of the account with MDK's `messages_with_query` (its `kinds` filter: the chats'
messages are never read) and makes one row per call, keyed by chat and `call_id`, from its signals:

| Field | From |
|---|---|
| `direction` | `outgoing` when the invite's sender is this account (any of its devices), else `incoming` |
| `video` | the invite's `video` (a Pika invite has none: voice) |
| `startedAtMs` | the invite's `ts_ms`; with two invites of one call, the earlier |
| `outcome` | `answered`: an accept from the callee's side (this account for an incoming call, the other person for an outgoing one). Incoming not answered: `declined` when this account sent `call.reject {declined}`, otherwise `missed` (rang out, the caller stopped, this account was busy, or nothing more is known). Outgoing not answered: `notAnswered`. |
| `durationSecs` | from the first accept to the first `call.end` after it, whole seconds; none when not answered or no end is known |
| `peerAccountIdHex` | the caller of an incoming call; for an outgoing one the first other sender of its signals, if any |

A call whose invite is not stored is left out; so are signals of other namespaces, versions and unknown types. The rows
are sorted newest first, ties by `call_id`. An invite too old to ring (expiry, above) is still a row: a missed call.
The Missed chip shows `missed` only.

### Commands

| Command | What it does |
|---|---|
| `callLog(scopeId, {groupIdHex?, missedOnly?, after?, limit?})` | A page: `{entries, next}`. 50 rows unless asked for 1 to 200. `after` is the `next` of the page before (`{startedAtMs, callId}`), so pages follow each other without gaps or repeats. `groupIdHex` gives one chat's calls (the desktop's Recent calls). |
| `openCallLogChanges(scopeId, channel)` | The `callLogChanged` subscription: `{revision}`, a count that goes up whenever a call signal of the account was stored, sent from here or received (also one that rings nothing, such as an old invite after the app was away). Then read the pages again. |

Each page reads the account's signals again (a few per call): there is no index to keep in step with MDK's store.

### Screens (`src/features/calls/log/`)

- **List** (1.7.1): Calls, New call beside the title, chips All and Missed, a row per call: the chat's picture and name,
  the arrow and "Outgoing", "Incoming", "Missed" (red, with the name), "Declined", or "… group call", the time as the chat
  list says it, and a button that calls back in the same chat, voice or video as the call was. The next page is read as
  the end of the list comes into view. **"Create a call link" is left out** (call links wait for Brian).
- **New call**: the people picker of New chat; the chosen person's direct chat is found or started
  (`startDirectConversation`), and a voice call is placed in it.
- **Pane and page** (2.1.6): the person, their address when their profile declares one, Voice call, Video call and
  Message, and the Recent calls in that chat ("Outgoing voice call", "Today 13:10", "12 min"). On a computer the pane
  shows the newest call's person until a row is chosen; on a phone a row opens it as a page with Back.
- **Placing a call** goes through `requestCall` (`src/features/calls/entry.tsx`, #997), as the chats' call buttons do:
  the call overlay places it and a refusal is its toast. `requestCall` resolves to whether the call was placed, so New
  call stays open after a refusal.
- **Which rows offer a call** (`useCallBack`): the rules of the chats' own buttons (`offersCalls`): a chat of two one can
  write in, with nobody blocked, or a group one can write in, in a build with a media engine. Without an engine
  (`callsAvailable()` false) there is no New call either. Group chats' calls are rows ("Incoming group call"); since the mesh (#1013) they
  have a call-back button, and Voice call and Video call on their page, as their chat. A group call's length runs from
  its first accept to its last end (`history.rs`). The row type's outcome is `CallLogOutcome`, beside the chat line's
  `CallOutcome` (#997).

Tests: `history_tests.rs` (the rules and paging), `core/crates/domain/tests/calls.rs`
`the_call_log_reads_every_chats_calls_from_the_stored_signals` (two chats, three installations over a relay),
`core/crates/domain/src/api/calls_tests.rs` (the wire shapes), `src/backend/callLog.test.ts` (the fake), `src/features/calls/log/*.test.ts*`, and
`tests/browser/call-log.spec.ts` (screenshots in `evidence/999/`).

## Video (#998)

Two-person video over the same peer connection. The code is `core/crates/calls/src/video.rs` (pictures),
`webrtc.rs` (the video track), `mod.rs` (`set_camera`, `send_video`, `pictures`, `CallPictures`), and in the front end
`src/features/calls/camera.ts`, `useCallVideo.ts` and the tiles in `CallScreen.tsx`. Pika and White Noise have nothing to
follow here; the looks are boards 1.7.3 ("Turn camera on"), 1.7.4 and 2.1.5 (the tiles).

### No second offer

Every call, voice or video, has a video track from its first offer and answer (`m=video`, VP8 between two of our apps).
So turning the camera on needs **no renegotiation**: no second `call.offer`/`call.answer`, and the signalling of #993
stays as it is (the machine ignores a second SDP). The design audit's card said "a renegotiation"; this does the same for
the user with one message less each way and no new rule for a second offer in glare. A call that one side made without
video (an older build of this app) still connects: its answer has no video, and neither side sees a picture.

- **Camera off** (every call starts so): the video track is disabled. libwebrtc then sends black pictures at a low rate;
  the other side leaves every all-black picture out (`is_filler`), so it shows nothing. A picture of the camera is never
  all black: the conversion gives every pixel a brightness of 16 or more. LiveKit's `RtpSender::set_track(None)` (WebRTC's
  `replaceTrack(null)`), which would send nothing at all, crashed the process (SIGSEGV) as the session started.
- **Camera on** (`setCallCamera(scopeId, callId, on)`): the track is enabled, and the pictures the web view sends go out.
  A call whose camera was turned on while it rang (a video call) starts with it on. `Call` `notFound` for a call that is
  over.
- **The other side's camera** counts as on while its pictures arrive: the screen shows none after 1.5 s without one
  (`PICTURE_STALE_MS`). No signal says "camera off"; none was needed.

### Pictures between the web view and the engine

The camera is the web view's (`getUserMedia`), as the QR scanner's: WKWebView, Android's WebView and WebView2 have it,
and the permission texts are the system's (below). libwebrtc in the back end cannot reach the web view's camera, and
LiveKit's crate has no camera capture of its own; a native capture per platform (AVFoundation, CameraX, a capture crate)
would be four implementations. So:
- The web view draws the camera into a canvas 15 times a second while the call is connected, at most 640 pixels on the
  longest side, and sends each as a JPEG (quality 0.7, about 30–60 KB) with `sendCallPicture(scopeId, callId,
  jpegBase64)`, one after the other. The back end decodes it (the `image` crate, already linked), converts it to I420
  (BT.601, limited range) and gives it to libwebrtc's `NativeVideoSource`. `badPicture` for what is not a JPEG of at most
  1280×720.
- What arrives from the other side is decoded by libwebrtc, converted to a JPEG by the back end and sent to the web view
  by the subscription `openCallPictures(scopeId, callId, channel)`: the latest picture only, at most 15 a second, one at
  a time (`IN_FLIGHT` 1), so a slow web view gets fewer pictures, not older ones. The snapshot is always `null`.
- This device's own preview is the web view's `<video>` of the camera, mirrored for the front camera; what is sent is
  not mirrored.

This costs a JPEG encode and decode per picture on each side, and the IPC of 15 pictures a second. It is the simplest
path that works on every platform today; a native capture and a native video view can replace either end later without
changing the engine or the wire.

### The screen

While either camera shows a picture, the voice call's picture and name give way to two tiles in the look of boards 1.7.4
and 2.1.5 (`#1C2721`, radius 22, the name at the bottom left): the other person and You. On a phone the other person's
tile fills the screen and You is a small tile in its corner; on a computer the two stand side by side, as on d-call.
A tile without a picture shows the person's avatar. The header has Minimise, the name with the timer under it, and
"End-to-end encrypted". The camera button is the design's: light when on, "Turn camera off" (m-call-group, d-call).
**Switch camera** (not in the design) sits on the You tile where the device has two cameras: the front camera and the one
at the back. A camera that is refused or taken away turns the button off and says why ("Camera access denied. Enable it
in Settings to use video in calls.", and the scanner's sentences for the rest).

A video call (`video: true`) starts with the camera on: the caller's while it rings, the callee's once taken. Minimised,
the camera goes on sending.

### Permission texts

- iOS (`gen/apple/project.yml`, `Info.plist`, `InfoPlist.xcstrings`): the camera "…, and show you in encrypted video
  calls."; the microphone "…, and for encrypted calls.".
- macOS (`Info.macos.plist`): `NSCameraUsageDescription` "peoples.chat needs camera access to show you in video calls on
  this Mac.", the microphone "…and for calls…"; `com.apple.security.device.camera` in both entitlement files (the
  hardened runtime and the sandbox give no camera without it).
- Android: `CAMERA` was already declared; Tauri's `RustWebChromeClient` asks for it when the web view wants the camera.

### Tests

- `core/crates/calls/src/video.rs`: colours through I420 and back, odd sizes, strides, JPEG in and out, what is refused.
- `core/crates/domain/src/api/calls_tests.rs`: the pictures' subscription sends only its call's, as JPEGs, at most 15 a second.
- `core/crates/domain/tests/call_media.rs`, `the_camera_s_pictures_reach_the_other_side_once_the_call_is_connected` (two
  installations over a relay, fake engine): a picture while it rings goes nowhere, one once connected arrives, Off stops
  them, bad pictures and ended calls are refused.
- `core/crates/domain/tests/call_media_webrtc.rs`, `the_camera_s_pictures_go_both_ways_on_the_video_track_without_a_new_offer`
  (libwebrtc): with the cameras off nothing arrives; on, a red picture arrives red and a blue one blue, each way, with the
  first offer and answer only; off again, nothing more arrives.
- `src/features/calls/useCallVideo.test.tsx` and `tests/browser/call-video.spec.ts` (the browser's fake camera, two of
  them): the screens, the button, switching, refusal, an incoming video call, the other side's camera on and off.

## Groups (#1013)

A group call for up to four people as a mesh: each of them holds a direct connection to every other, set up exactly as
a call of two, with the same signals and the group call's id; no forwarding server. The code is `machine.rs`
(who is in the call), the app's `calls/mod.rs` (a connection per member), `media.rs` (`connect` for one pair) and
`line.rs`; in the front end `CallScreen.tsx` (`GroupCall`), `CallBanner.tsx` and the fake's `areas/calls.ts`.
Pika carries group calls over MoQ relays and White Noise has no calls, so there is nothing to translate here; the looks
are boards 1.7.4 (m-call-group), 2.1.5 (d-call), 1.5.7 (m-group-chat) and 2.1.3 (d-group).

### Who is in the call, and who offers

- Everyone who rang or took the call is in it, each with the time they joined: the invite's `ts_ms` for the caller,
  their `call.accept`'s for the others. **The first four** by (time, account id) are in the call
  (`machine::MAX_IN_CALL`); one who joined later is not.
- **Of each pair, the one who joined first offers**, the other answers. Both sides compare the same two values, so they
  agree without another message, and a pair never offers both ways at once. A joiner's time is after everyone it
  already knows to be in the call, whatever its own clock says (`join_time`), so a phone whose clock is behind does not
  answer someone who answers it too.
- Someone who joins late (after it stopped ringing for them, or after declining or leaving) sends `call.accept` too:
  each of those in the call offers to them, and they answer each.
- Media signals carry `to`: each member takes only those addressed to them, from someone in the call, in turn.
- Every pair is a connection of its own on the engine (`MediaEngine::session(call, peer)`): three connections each for
  four people. With the microphone, a call's connections share one libwebrtc factory, so that one audio device module
  feeds them all the microphone and plays what they all send (`webrtc.rs`). Each connection's certificate is checked
  against its member's SDP, as in a call of two. Mute and the camera apply to all of a call's connections.
- The call's `media` is `connected` while any of its connections is, and `failed` when all of them failed; each
  participant has the `media` of its own connection.

### A fifth person

The back end refuses `acceptCall` of a call that has four in it: `Call` `full`, "This call is full. Up to four people
can be in a call." The banner says "The call is full" and its Join is off. Two who join at the same moment, before
either hears the other, make five: the one who joined later sees that four were first, ends with `full`, and sends
`call.end {full}` so that nobody waits for them; the others never connect with them.

### Joining late, leaving, being removed

- **`joinable`**: a group call that goes on without this account, which can still join it: it rang out here (`timeout`),
  this account declined it (`declined`), or left it (`user_hangup`). It is not live (another call can ring), the call
  screen treats it as over, and the chat shows **"Call in progress … Join"** with who is talking (first names, as the
  boards: "Astrid and Mor are talking"). Join is `acceptCall`. It ends when the last of the others leaves.
- **Leaving** (End call, "Leave call" in a group) sends `call.end {user_hangup}`: the others drop the leaver's
  connection and go on. Whoever is left alone once nobody else can answer any more (everyone else declined or left, or
  it stopped ringing) ends the call and says so with `call.end`, so that those it still rings for stop.
- A member who rings out in a group sends nothing: the others are not waiting for them.
- **Removed from the group mid-call**: the calls service follows the group's state changes (MDK's `GroupStateUpdated`,
  epoch and state events) for every chat with a call, reads the roster again, and drops a removed member from the call
  (their connection closes). The removed account's own call ends with `removed`.
- Only members of the call's chat speak for it; an invite is read against the chat's roster as it is when it arrives.

### The line in the chat

A group call is over once everyone who was in it left: its line stands at the `call.end` that made it so (the caller's
and each joiner's), answered when anyone took it, declined when the caller ended it because everyone declined, missed
otherwise. The invite's `"group": true` tells the window so; a call of two keeps its line at its first end.

### The screens

- **The call** (`GroupCall`, boards 1.7.4 and 2.1.5): Minimise, the group's name and "3 people in the call" (or "Ringing…"
  and "Connecting…" while nobody else is in it), "End-to-end encrypted" on a computer as d-call; a tile for each of the
  others (their camera, or their picture) and You; camera, Mute, Speaker, Leave call. On a phone two columns, the last
  tile across both when the count is odd; on a computer side by side. A group call starts with video, from the group's
  one call button "Start a group call" (m-group-chat); the group's details have Voice and Video (m-group-details).
- **The banner** (`CallBanner`, boards 1.5.7 and 2.1.3): under the chat's header, primary-soft, video icon, "Call in
  progress", who is talking, Join.
- **Pictures**: `openCallPictures` sends each member's latest picture in turn, at most 15 a second each, with
  `accountIdHex`; the tiles show each member's own.
- **The fake** plays `/?call=group` (two members join after 2 s, cameras on), `/?call=group-joinable` and
  `/?call=group-full`, and `fake.calling.join` / `leave`.

### Tests

- `core/crates/calls/src/mesh_tests.rs`: three, four and five machines passing each other's signals: one offer per pair,
  media signals for their member only, a late joiner after it rang out, the fifth refused, two joining at once with the
  later one out, leaving, declining and joining again, everyone declining, a caller left alone, a removed member, a
  ringing call whose caller stopped, a joiner whose clock is behind.
- `core/crates/domain/tests/call_mesh.rs` (three and four installations over a relay on this machine, fake engine, no public
  relays): three connect each to each with three offers and three answers and no late candidates, hear each other, one
  mutes, the caller leaves and the other two go on, the last leaving ends it for everyone; four with one who declines and
  joins late (twelve connections), then one removed from the group mid-call, dropped by the others, whose own call ends.
- `core/crates/domain/tests/call_media_webrtc.rs`, `a_group_call_of_three_installations_carries_audio_each_to_each`: the same on
  Google's libwebrtc, each hears each of the others' tone.
- `core/crates/calls/src/line.rs`, `signal.rs`, `core/crates/domain/src/api/calls_tests.rs` (each camera's turn), `src/features/calls/*.test.*`,
  `src/backend/calls.test.ts`, and `tests/browser/call-group.spec.ts` (the screenshots in `evidence/1013/`).

### Not done here

- A crashed member who never sends `call.end` stays in the call for the others until they leave; signals of a call
  older than a minute are not heard, so an app opened later does not see a call that is going on (no banner).
- A shared screen (#1068) goes to each of the others' connections, as the camera does. "Add people" is
  [below](#add-people-1067).
- Larger groups through a forwarding server with SFrame (RFC 9605), as Brian decided on 2026-12-03, come later.
- The removed member's line: they cannot send `call.end`, so a call they were in has no line until the others' ends.

### Add people (#1067)

Boards 1.7.4 (m-call-group) and 2.1.5 (d-call) have "Add people" at the end of the call's header; design audit P6. White
Noise has no calls; the members, who may add more, and Add members are White Noise's (the group's details, #924).

- **The sheet** (`src/features/calls/AddPeopleSheet.tsx`) lists the group's members who are not in the call: who
  declined, let it ring out or left, and members added since. **Ring again** rings them; it is off while nobody is out
  ("Everyone in the group is in the call.") and when four are in the call ("The call is full"). After it, "Ringing them
  again." An admin also has **Add members**, the group's own sheet; whom it adds show in the list, and ring with Ring
  again.
- **A call of two has no Add people** (`actionsOf`): there is nobody else in its chat, and a third person would make a
  new group, which is the call links' question. Recorded as item 128 of `docs/ui-decisions.md`.
- **Ring again** (`ringAgain`, `Machine::ring_again`) sends `call.invite` again under the call's id, with `in_call`:
  everyone in the call, the sender first, each with when they joined. The sender's call rings for another 30 s from
  then, and whoever declined before may answer again, so a caller who is alone meanwhile keeps the call. The chat's
  members are read first, so a member added a moment ago is rung. Refused unless this account is in a group call
  (`wrongState`, also when everyone in the chat is in it), and when four are in it (`full`).
- **Hearing a ring again** (`Machine::rung_again`): an invite of a call this device knows, sent later than the last
  invite it heard, with `in_call`, from a member. A group call that goes on without this account (`joinable`) rings
  again as an incoming call from the one who rang again; it rings for 30 s from the invite, then goes on without it as
  before, and the chat's banner still offers Join. A call that still rings here rings on for the new invite's time. While
  another call is live it does not ring, and nothing is sent. The same invite twice rings once; the first invite again,
  without `in_call`, still changes nothing.
- **A member added since the first invite** cannot read it: MLS gives a new member none of the group's earlier messages.
  For them the ring again is the call's first invite, and `in_call` says who is in it and when each joined, so that they
  take the offers of those in the call once they join, as one who joins late does. Until someone rings again, they do not
  know of the call (no banner).
- **The call log and the line** count the first invite only (`history.rs`, `line.rs`); for a member added since, the
  ring again stands for it.
- **Older builds** read the ring again as a duplicate invite and ignore it: `in_call` is an extra field of the invite,
  not a new type.

Tests: `core/crates/calls/src/ring_again_tests.rs` (machines passing each other's signals: one who declined and one who
rang out ring again and join; a caller alone keeps the call; a member added mid-call rings, joins and connects with
each; one who lets it ring out can join through the banner; refusals; duplicates and a busy member),
`core/crates/domain/tests/call_mesh.rs` `ring_again_rings_one_who_declined_and_a_member_added_mid_call` (four installations over
a relay on this machine: Dave, added mid-call, rings on the ring again and connects with Alice and Bob; Carol, who
declined, joins too), `signal.rs` (the wire shape), `src/features/calls/useCall.test.tsx`, `AddPeopleSheet.test.ts`,
`machine.test.ts`, and `tests/browser/call-add-people.spec.ts` (screenshots in `evidence/1067/`).

## Sharing the screen (#1068)

Board 2.1.5 (d-call) has Share screen between Mute and Speaker. The code is `core/crates/calls/src/screen.rs` (the
trait, the sources, a fake), `screen_mac.rs` (macOS), `mod.rs` (`share_screen`, `stop_screen`, `CallList::screen`),
`video.rs` (`I420::from_bgra`), and in the front end `useCallScreen.ts`, `ScreenPicker.tsx` and the button in
`CallScreen.tsx`. White Noise and Pika have nothing to follow.

- **Where.** On a Mac with the media engine (`screenShareAvailable`). Phones cannot share their screen. Windows and
  Linux use the same libwebrtc capturer, but they wait for their engine (P5, task b of the design audit's P7). Where
  sharing is not available, the button is not shown.
- **On the call's video track, no second offer.** The screen's pictures go where the camera's go
  ([No second offer](#no-second-offer)). While the screen is shared, the track is enabled and the camera's pictures are
  dropped. The camera's switch keeps what the user set: when sharing stops, the camera goes out again if it is on, and
  nothing goes out if it is off. The other side sees a picture as for a camera; no signal says it is a screen (no new
  call signal: Brian's scope has no new Marmot protocol features).
- **The capture.** libwebrtc's desktop capturer through LiveKit's `libwebrtc::desktop_capturer` (webrtc-sys builds it for
  macOS and links ScreenCaptureKit). A thread of its own asks for a picture 10 times a second
  (`SCREEN_PICTURES_PER_SECOND`). Each picture (BGRA) is made to fit 1280×720, keeping its shape, as the mean of the pixels
  each new pixel covers, so that text stays readable (a 2880×1800 Retina screen goes out at 1152×720). It then goes to
  the engine as I420. A permanent capture error (the window was closed) stops the sharing, and the list says so.
- **The picker is the app's own** (macOS's `SCContentSharingPicker` is turned off with `set_sck_system_picker(false)`).
  It lists Screens, then Windows, both from libwebrtc: the window list (`CGWindowList`) with titles, leaving out windows
  without a title. With macOS's picker off, libwebrtc lists no screens. The app therefore offers one "Entire screen":
  ScreenCaptureKit's first display, which is what it captures when no display is chosen. **A second display cannot be
  chosen yet**; LiveKit's crate selects a source only from its own list.
- **macOS's permission.** Screen and window capture need Privacy & Security › Screen & System Audio Recording. Before
  listing or starting, the back end checks `CGPreflightScreenCaptureAccess`. When the check fails, it calls
  `CGRequestScreenCaptureAccess`: the first time, that shows macOS's own prompt and adds the app to the list. Refused, the
  commands answer `Call` `noScreenAccess`, and the picker says: "To share your screen, allow peoples.chat in System
  Settings under Privacy & Security, Screen & System Audio Recording. Then quit peoples.chat and open it again.", with
  **Open System Settings** (`openScreenAccessSettings`, the `x-apple.systempreferences:` page, opened from Rust, so the
  window's opener scope stays web-only). macOS has no `Info.plist` text for screen recording; the prompt is the system's.
- **"You are sharing your screen".** The back end's call list has `screen` (`{callId, source}`) while something is
  shared, so the screen follows the back end: Stop, the end of the call, and a window that was closed all clear it. On
  the call screen, a bar over the tiles says it, with **Stop sharing**. The button turns light and is named Stop
  sharing. This device's tile shows the screen icon and what is shared (the window's title, or "Entire screen"). When the
  call is minimised, the bar at the top says it in place of "Tap to return".
- **Rules.** Sharing needs a call that was taken: `wrongState` while it rings, `notFound` once it is over. Choosing
  another source stops the first one. A source that is gone is `screenUnavailable`.

### Commands

| Command | What it does |
|---|---|
| `screenShareAvailable()` | Whether this device can share its screen. |
| `callScreenSources(scopeId)` | `[{id, kind: screen\|window, title}]`, screens first. `noScreenAccess`, `screenUnavailable`. |
| `shareCallScreen(scopeId, callId, sourceId)` | Shares it in the call: `{callId, source}`. `notFound`, `wrongState`, `noScreenAccess`, `screenUnavailable`. |
| `stopCallScreen(scopeId, callId)` | Stops it; the camera goes out again if it is on. `notFound`. |
| `openScreenAccessSettings()` | Opens macOS's Screen & System Audio Recording settings; false elsewhere. |

### Tests

- `core/crates/calls/src/video.rs`: the size a screen goes out at, colours through BGRA, the mean of the covered pixels,
  frames whose bytes do not match.
- `core/crates/calls/src/screen.rs`: no screen sharing where there is none, a stopped capture sends nothing, a refusal.
- `core/crates/calls/src/screen_mac.rs`: on a Mac that allows the app to record the screen, the first display is offered
  and a picture arrives. Without that permission the test returns without asking (on the factory's Mac it returns).
- `core/crates/domain/tests/call_media.rs`, `a_shared_screen_goes_on_the_video_track_in_place_of_the_camera_until_it_stops` (two
  installations over a relay, fake engine and fake screen): nothing while it rings; the camera's green, then the
  screen's colours at 1152×720 on the other side; camera pictures and Off ignored while sharing; a window in place of
  the screen; Stop leaves the camera as its switch says; a closed window, a missing source, a refusal, and the end of the
  call.
- `src/features/calls/useCallScreen.test.tsx`, `machine.test.ts` and `tests/browser/call-screen.spec.ts` (screenshots in
  `evidence/1068/`): the button on a computer and not on a phone, its place, the picker, the permission text, the
  sharing bar, the tile, the minimised bar, Stop, and a closed window.

**Not run here:** a real capture. The factory's Mac does not allow the app or its tests to record the screen, and
allowing it needs a person at System Settings.

## Notifications of calls (design audit P3, #1066)

- **"Notify me about calls"** (board 1.8.8, Settings › Notifications › Calls): the account's choice, on until turned off,
  kept in `notification-preferences.json` beside the device's notification choices (`calls_off`, forgotten when the
  account signs out). Commands `callNotifications` and `setCallNotifications`. Shown only in a build that can make calls.
- **A call that rings while a computer's window is behind others** (board 1.7.2): the core follows each account's calls
  (`calls/notice.rs`) and tells of a ringing one once, when it starts ringing while the window is not in front or when
  the window goes behind while it rings (`notify/calls.rs`, `notify/desktop_follow.rs`): the caller's name (the
  account's nickname for them first) and "peoples.chat voice call", or "peoples.chat" and "Incoming call" in the generic
  preview mode. The page words it (`desktopNotificationDue`) and shows it. A click brings the window to the front, where
  the incoming call screen is.
- **A missed call**, on every platform: an incoming call that rang here and ended without being taken because it rang
  out (`timeout`) or the caller stopped it (`user_hangup`), the page machine's `missed` (`calls/missed.rs`). The back
  end follows each account's calls from their start (`calls/notice.rs`) and hands each missed call to the notifications
  (`notify/calls.rs`): on a computer the desktop integration, on a phone the plugin notify (Android channel
  `missed_calls_v1`, "Missed calls"). Its gates are a message's (an archived chat or invitation, the chat's mute or
  "mentions only", the chat on screen while the app is in front), with "Notify me about calls" in place of the account's
  switch for messages. Words: "Missed call from {name}" and "Voice call"/"Video call"; in the generic preview mode
  "peoples.chat" and "Missed call". A click opens the chat. It has the incoming notice's id, so it replaces it where the
  system can (Linux).
- **With the switch off** no notification of a ringing call and none of a missed one; a phone's system call screen
  (CallKit, ConnectionService) is not given the ringing call (`SystemCalls::set_quiet`), so the app plays its own
  ringtone. A call taken in the app still goes to the system as a placed call, for its audio session.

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
   per target to every CI build. **Answered (#1048, 2026-12-05): in every build**, `calls-media` on by default.
3. **Which public STUN server.** A STUN server learns the public address of everyone who calls. #996 uses Google's
   (`stun:stun.l.google.com:19302`), the one most WebRTC apps use; another operator, or our own later, is one line in
   `media::STUN_SERVERS`.
4. **BoringSSL in libwebrtc against OpenSSL in SQLCipher** (above). **Answered (#1048, 2026-12-05): b first**, built
   as [How the build separates BoringSSL from OpenSSL](#how-the-build-separates-boringssl-from-openssl-1048); a if b
   does not hold on every platform. The options as they were put:
   - **a. The engine in its own dynamic library** (a small crate of ours that links libwebrtc and exports only a narrow C
     interface, its BoringSSL hidden inside). Works on every platform without changing MDK; costs a C interface
     between the app and the engine, and packaging per platform (a framework embedded in the iOS app, a `.dylib`,
     `.so` or `.dll` beside the app elsewhere), which touches the native projects.
   - **b. Rename BoringSSL's symbols in the prebuilt engine** (`llvm-objcopy --redefine-syms` over `libwebrtc.a`, as a
     build step per target). No change to the app's shape; needs llvm-objcopy in every build (the pinned Rust
     toolchain's `llvm-tools-preview` has it, it turned out) and a step that must follow every new engine release.
   - **c. Ask MDK** for SQLCipher on the system's crypto (CommonCrypto on Apple platforms) instead of vendored OpenSSL.
     Solves Apple platforms only; Android, Windows and Linux would still need a or b.
   - **d. Build libwebrtc ourselves** with `BORINGSSL_PREFIX` or against OpenSSL. The spike chose the prebuilt engine to
     avoid Chromium's toolchain; this brings it back.
   I'd recommend a: it is the only one that needs neither upstream nor a patched archive, and the engine's interface is
   already narrow (`MediaEngine`/`MediaSession` in `media.rs`).
