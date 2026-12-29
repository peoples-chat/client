# Call

The phone's own side of a call (#1000): the system's call screen and call list, the call's audio session, and where the
sound goes. iOS uses CallKit. Android uses a self-managed ConnectionService. A computer has none of it: the app's own
screen is the call screen there, and the sound goes where the computer's settings say. White Noise has no calls, and
Pika's apps draw their own call screens, so the code follows the platforms' calling APIs. The calls themselves (signals,
media) are in [docs/calls.md](../../docs/calls.md).

| Where | What it holds |
| --- | --- |
| `plugins/call/src/lib.rs` | `SystemCall`: the `Report`s the back end sends, and the `SystemEvent`s it hears. On a computer it answers `Unsupported` |
| `plugins/call/ios/Sources/CallPlugin.swift` | The CallKit provider and controller: each call reported, answered, connected, ended, muted |
| `plugins/call/ios/Sources/CallAudio.swift` | The call's audio session; libwebrtc's `RTCAudioSession`; the loudspeaker; route changes |
| `plugins/call/android/…/CallPlugin.kt` | The commands; the self-managed phone account; Answer from the notification |
| `…/CallConnectionService.kt`, `CallConnection.kt` | Telecom's side of each call: ringing, dialing, active, disconnected, and its audio routes |
| `…/CallNotifications.kt` | The incoming call (full-screen intent, CallStyle, the ringtone) and the ongoing call |
| `…/CallForegroundService.kt` | The foreground service of type `phoneCall` (and `microphone`) while a call goes on |
| `…/CallActionReceiver.kt` | Decline and End call on the notifications |
| `…/CallRoutes.kt` | The pure rules: route names, Speaker off back to a Bluetooth headset first, the proximity lock |
| `…/CallRegistry.kt` | The calls Telecom holds, the events to the back end, the proximity lock, the lock screen |
| `core/crates/domain/src/calls/system.rs` | The rules: what the system is told as the call list changes, and what its buttons do |
| `core/crates/domain/src/calls/phone.rs` | Follows every account's calls from their start (also with the page away), and passes reports and events on, through the port `PhoneCallScreen` |
| `src-tauri/src/plugins/call.rs` | The plugin as that port: the core's reports in the plugin's words, and back |

## What the system is told

The back end follows each account's call list and its microphone (`calls::system::SystemCalls::follow`), from the moment
the account's calls start, so this works while the page is away:

| The call | iOS (CallKit) | Android (Telecom) |
| --- | --- | --- |
| rings here (`ringing`) | `reportNewIncomingCall`: the system's incoming call screen, also on a locked phone, and its ringtone | `addNewIncomingCall`; `onShowIncomingCallUi` posts the incoming call notification with a full-screen intent and `CallStyle`, which rings until the call is taken or over |
| rings at the other end (`offering`) | `CXStartCallAction` | `placeCall`: dialing; the foreground service starts |
| taken here in the app | `CXAnswerCallAction` | `setActive`; the notification goes, the service starts |
| taken by the other side | `reportOutgoingCall(startedConnectingAt:)` | `setActive` |
| media up | `reportOutgoingCall(connectedAt:)` | (active already) |
| ended | `reportCall(endedAt:reason:)`: `unanswered` for a timeout, `answeredElsewhere`, `declinedElsewhere`, `failed`, else `remoteEnded` | `setDisconnected`: `MISSED`, `ANSWERED_ELSEWHERE`, `REJECTED`, `ERROR`, else `REMOTE` |
| muted in the app | `CXSetMutedCallAction` | noted (Telecom lets no app set it) |

- The other person is named as a notification names a sender: their name or the user's label for them, else a short npub
  (`pc-rules`, `text.rs`).
- A call that is taken before the system heard of it (the call that won a glare, accepted at once) goes in as an outgoing
  call, so that it never rings.
- A call whose connection failed is ended by the back end too, so that the other side hears it while the page is away.
  When the page runs it does the same (`useCall.ts`), and the second end is refused.
- When the account's calls stop (the scope ends), every call the system holds ends there as `failed`.
- The system can refuse a call: Do Not Disturb, a blocked caller, another app's call holding the phone. Then the app's
  own screen rings alone while the app is open.
- On a phone the app plays no ringtone of its own for a call that rings here: the system rings it. It still plays the
  ringback (`sounds.ts`, `appTone`).

## What the system's screen does

`SystemCalls::heard`:
- **Answer** (CallKit's screen, the Android notification's Answer, which opens the app, or a headset's button) takes a call
  that rings here.
- **Decline / End** declines a call that rings here, and hangs up any other live call.
- **Mute** on the system's screen turns the call's microphone off or on, and the page's Mute follows (`callAudioChanged`).
- **Where the sound goes** (the user's choice on the system's screen, a headset that comes or goes) reaches the page's
  Speaker (`callAudioChanged`, `route`: `earpiece`, `speaker`, `bluetooth`, `wired`).

## Speaker and the audio

- `setCallSpeaker(scopeId, callId, speaker)`: iOS overrides the output to the loudspeaker, or back to the receiver (a
  connected headset takes it then). Android asks Telecom for the speaker route, or back to a Bluetooth headset first,
  then the wired headset or the earpiece (`CallRoutes`); Android 14 and later use call endpoints. The system answers
  with the route it took. On a computer the command changes nothing.
- **iOS:** the session is `playAndRecord` in `voiceChat` mode with Bluetooth headsets. CallKit activates it with a phone
  call's priority. libwebrtc's `RTCAudioSession` waits for that (`useManualAudio`), and is told when it is up
  (`audioSessionDidActivate`, `isAudioEnabled`). The engine's Objective-C classes are linked into the app, but a Swift
  package cannot import them, so they are reached through the Objective-C runtime. When the system refuses a call, the
  engine runs its audio by itself. Calls are left out of the Phone app's Recents (`includesCallsInRecents`), so they
  are not in iCloud's call history either. The `audio` background mode keeps a call's sound going in the background.
  While CallKit holds a call the runtime is not suspended in the background (#1065, `session/lifecycle/scene.rs` in the core), so a
  call goes on when the app is left, and one that rings on a locked phone can be answered there.
- **iOS queues:** `CallCenter` is `@MainActor`. The provider's delegate runs on main (`setDelegate(self, queue: nil)`),
  but `CXCallController` calls its completions on a private queue, and `reportNewIncomingCall` promises none. Each of
  those completions is a `@Sendable` closure from `CallCenter.onMain`, which goes to the main queue before it touches
  state: a main-actor check on CallKit's queue traps (#1093). `src/call-plugin.test.ts` holds this. Nothing taps in the
  factory's simulators, so a simulator build places one outgoing call through `reportOutgoing` at launch when
  `PC_CALL_SELF_TEST` is set (`xcrun simctl spawn <device> launchctl setenv PC_CALL_SELF_TEST 1`, then launch the app),
  and ends it three seconds later; a device build has no such code. The simulator's CallKit refuses the call
  (`requesttransaction error 1`), but its completion still comes on CallKit's own queue.
- **Android:** the connection's audio mode is VoIP. A Bluetooth headset is used as Telecom routes it. While a voice call on
  the earpiece is live, the proximity lock darkens the screen at the ear; not on the loudspeaker, a headset, or in a
  video call. The foreground service (`phoneCall`, with `microphone` once the app may record) keeps the call when the
  app is left. Swiped away, the call goes on: the process and its runtime stay (#932).

## Not here

- Ringing a phone whose app is closed or asleep: that needs VoIP push and PushKit on iPhone, and a high-priority push on
  Android (P10, the notification server).
- Android's start-up of libwebrtc (`initialize_android_context`, `libwebrtc.jar`) and the engine's own audio focus:
  the app's `CallEngine` (#1050, [docs/calls.md](../../docs/calls.md#the-feature-calls-media)). The system's side here
  does not need it.
- Video calls' camera (#998). The system is told whether a call is a video call.
