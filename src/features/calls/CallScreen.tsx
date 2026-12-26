// SPDX-License-Identifier: AGPL-3.0-only
// The call screens of boards 1.7.2 (Incoming call) and 1.7.3 (Voice call), with video in the tiles of boards 1.7.4 and
// 2.1.5 (#998), and the bar a minimised call leaves over the app. White Noise has no calls: what the screens show comes
// from the call machine (machine.ts, docs/calls.md), whose states and reasons are Pika's (rust/src/core/call_control.rs at
// dd226e2); the looks are the design's.
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useActiveAccount, useActiveScopeId, useApp } from "../../app/context";
import type { Participant, PresentedChatRow } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { useBackendEvent } from "../../backend/hooks";
import { type MessageKey, type Translate, t as translate, useT, userFacingError } from "../../i18n";
import { useDesktopSystem } from "../desktop/DesktopIntegration";
import { type CallAccount, callNotificationsOn, useIncomingCallNotice } from "./incomingNotice";
import { AlertDialog, Button, Icon, type IconName, LiveArt, toasts, useLatest } from "../../ui";
import { ringing, talking } from "../../ui/art/LiveArt";
import { requestVoiceMessage } from "../voice/voiceRequest";
import { ChatAvatar } from "../chats/ChatAvatar";
import { titleOf } from "../chats/preview";
import { useChatRow } from "../chats/useChats";
import { usePhoneSystem } from "../lock/phoneSystem";
import { PersonAvatar } from "../people/PersonAvatar";
import "./calls.css";
import { onCallRequest } from "./entry";
import {
  type CallAction,
  type CallMachine,
  type CallPhase,
  actionsOf,
  durationMs,
  formatDuration,
  isTerminal,
} from "./machine";
import { callCameraMessage } from "./camera";
import { useCallNames } from "./people";
import { appTone, type CallTone, useCallSounds } from "./sounds";
import { type UseCall, useCall } from "./useCall";
import { type CallScreenShare, useCallScreen } from "./useCallScreen";
import { type CallVideo, useCallVideo } from "./useCallVideo";
import { ScreenPickerSheet, ScreenSharingBar, sourceLabel } from "./ScreenPicker";
import { AddPeopleSheet } from "./AddPeopleSheet";

/** How long a call that the other side ended, or that was missed or declined, stays on screen saying so. */
export const ENDED_SHOWN_MS = 2_000;

/**
 * The on and off buttons of board 1.7.3. Mute turns the microphone off in the media engine, and the camera sends its
 * pictures to it (#998); Speaker moves a phone's sound to the loudspeaker and back (the call plugin, #1000). On a phone
 * the system's call screen and headsets change Speaker and Mute too: `callAudioChanged` says so.
 */
export interface CallToggles {
  speaker: boolean;
  camera: boolean;
  mute: boolean;
}

const allOff: CallToggles = { speaker: false, camera: false, mute: false };

/** What the screen of one call keeps. */
interface ViewState {
  callId: string | null;
  minimised: boolean;
  closing: boolean;
  toggles: CallToggles;
}

/** The active account's call, over everything: full screen, or as a bar once minimised. */
export function CallOverlay() {
  const scopeId = useActiveScopeId();
  const call = useCall(scopeId);
  useCallRequests(call);
  return scopeId === null ? null : <CallView call={call} scopeId={scopeId} />;
}

/**
 * The call buttons of a chat (entry.tsx) place the call here. Nothing is on screen while a call is refused before it
 * rang (another call is live, say), so that says so as a toast.
 */
function useCallRequests(call: UseCall) {
  const latest = useLatest(call);
  useEffect(
    () =>
      onCallRequest(async ({ groupIdHex, video }) => {
        const refused = await latest.current.start(groupIdHex, video);
        if (refused) toasts.error({ title: userFacingError(refused) });
        return !refused;
      }),
    [latest],
  );
}

/** What `call` shows, for the active account whose scope is `scopeId`. */
export function CallView({ call, scopeId }: { call: UseCall; scopeId: string }) {
  const { machine, dismiss } = call;
  const backend = useBackend();
  const callId = machine.phase === "idle" ? null : machine.call.callId;
  // Each call starts full screen, with everything off but the camera of a video call.
  const startOf = (): ViewState => ({
    callId,
    minimised: false,
    closing: false,
    toggles: { ...allOff, camera: machine.phase !== "idle" && machine.call.video },
  });
  const [state, setState] = useState<ViewState>(startOf);
  const shown = state.callId === callId ? state : startOf();
  if (shown !== state) setState(shown);
  const terminal = machine.phase !== "idle" && isTerminal(machine.phase);
  const ringing = machine.phase === "ringingIn" ? machine.call : null;
  const quiet = useQuietSystem(scopeId, ringing?.callId ?? null);
  // On a phone the system rings an incoming call (its call screen, #1000); the app plays the ringback only. Unless the
  // account turned "Notify me about calls" off: then the system is not told, and the app rings (design audit P3).
  const systemRings = usePhoneSystem() !== null && !quiet;
  useIncomingCallNotice(backend, useDesktopSystem() != null, ringing, useCallAccount(scopeId), translate);
  const tone = appTone(machine.phase, systemRings);
  useCallSounds(tone === null ? "idle" : machine.phase);

  // The system's call screen, or a headset, moved the sound or turned the microphone off or on.
  useBackendEvent("callAudioChanged", ({ audio }) =>
    setState((now) =>
      now.callId !== audio.callId
        ? now
        : { ...now, toggles: { ...now.toggles, speaker: audio.route === "speaker", mute: audio.muted } },
    ),
  );
  // A camera that cannot start, or is taken away, turns its switch off.
  const video = useCallVideo(scopeId, machine, shown.toggles.camera, () =>
    setState((now) => (now.callId === callId ? { ...now, toggles: { ...now.toggles, camera: false } } : now)),
  );
  const screen = useCallScreen(scopeId, machine, call.screen);

  // A call that this user ended or declined closes at once; one the other side ended says so for a moment. One that failed
  // stays, with something to do, until the user closes it (UI spec U27).
  const failed = machine.phase === "failed" && !shown.closing;
  useEffect(() => {
    if (!terminal || failed) return;
    if (shown.closing) {
      dismiss();
      return;
    }
    const timer = setTimeout(dismiss, ENDED_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [terminal, failed, shown.closing, dismiss]);

  if (machine.phase === "idle") return null;
  const closing = (work: () => Promise<void>) => () => {
    setState({ ...shown, closing: true });
    void work();
  };
  const toggle = (name: keyof CallToggles) => {
    const on = !shown.toggles[name];
    setState({ ...shown, toggles: { ...shown.toggles, [name]: on } });
    // The microphone is the back end's engine's, the camera `useCallVideo`'s; Speaker is the phone call plugin's (#1000).
    if (name === "mute") void call.setMuted(on);
    if (name === "speaker") void call.setSpeaker(on);
  };
  const props: ScreenProps = {
    machine,
    scopeId,
    participants: call.participants,
    tone,
    error: call.error,
    video,
    screen,
    toggles: shown.toggles,
    onAccept: () => void call.accept(),
    onDecline: closing(call.decline),
    onEnd: closing(call.end),
    onToggle: toggle,
    onMinimise: () => setState({ ...shown, minimised: true }),
    onRingAgain: call.ringAgain,
  };
  if (failed) return <FailedCall machine={machine} scopeId={scopeId} onDismiss={dismiss} onStart={call.start} />;
  if (machine.phase === "ringingIn") return <IncomingCall {...props} />;
  if (shown.minimised) return <CallBar {...props} onOpen={() => setState({ ...shown, minimised: false })} />;
  if (machine.call.group) return <GroupCall {...props} />;
  return <VoiceCall {...props} />;
}

/** Whose call it is, for the notice on a computer. Null until the active account is known. */
function useCallAccount(scopeId: string): CallAccount | null {
  const account = useActiveAccount();
  const accountRef = account?.accountRef ?? null;
  const accountIdHex = account?.accountIdHex ?? null;
  return useMemo(
    () => (accountRef === null || accountIdHex === null ? null : { scopeId, accountRef, accountIdHex }),
    [scopeId, accountRef, accountIdHex],
  );
}

/** Whether the account turned "Notify me about calls" off, read as `callId` starts ringing. No while it rings nothing. */
function useQuietSystem(scopeId: string, callId: string | null): boolean {
  const backend = useBackend();
  const [quiet, setQuiet] = useState<string | null>(null);
  useEffect(() => {
    if (callId === null) return;
    let current = true;
    void callNotificationsOn(backend, scopeId).then((on) => {
      if (current) setQuiet(on ? null : callId);
    });
    return () => {
      current = false;
    };
  }, [backend, scopeId, callId]);
  return callId !== null && quiet === callId;
}

type Shown = Exclude<CallMachine, { phase: "idle" }>;

interface ScreenProps {
  machine: Shown;
  scopeId: string;
  /** The others in the call, in the order they joined. */
  participants: readonly Participant[];
  /** The tone the app plays now. */
  tone: CallTone | null;
  error: unknown;
  video: CallVideo;
  screen: CallScreenShare;
  toggles: CallToggles;
  onAccept(): void;
  onDecline(): void;
  onEnd(): void;
  onToggle(name: keyof CallToggles): void;
  onMinimise(): void;
  /** Ring again, from a group call's Add people (#1067): why it was refused, or null. */
  onRingAgain(): Promise<unknown>;
}

/** The other person's chat row, for their name and picture; `undefined` until it is known. */
function usePeer(scopeId: string, machine: Shown): PresentedChatRow | undefined {
  return useChatRow(scopeId, machine.call.groupIdHex);
}

const nameOf = (chat: PresentedChatRow | undefined, t: Translate) => (chat ? titleOf(chat, t) : "");

/** The time now, once a second while `ticking`. */
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

const terminalTexts: Record<Exclude<CallPhase, "idle" | "ringingIn" | "ringingOut" | "connecting" | "connected">, MessageKey> = {
  ended: "calls.ended",
  missed: "calls.missed",
  declined: "calls.declined",
  failed: "calls.failed",
};

/** The line under the name: ringing, connecting, the timer, or how it ended. */
function useStatus(machine: Shown): { text: string; timer: boolean } {
  const t = useT();
  const now = useNow(machine.phase === "connected");
  switch (machine.phase) {
    case "ringingIn":
    case "ringingOut":
      return { text: t("calls.ringing"), timer: false };
    case "connecting":
      return { text: t("calls.connecting"), timer: false };
    case "connected":
      return { text: formatDuration(durationMs(machine, now) ?? 0), timer: true };
    default:
      return { text: t(terminalTexts[machine.phase]), timer: false };
  }
}

/** Focus goes to the screen when it opens, so that a screen reader starts there. */
function useFocusOnOpen<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => ref.current?.focus(), []);
  return ref;
}

function Encrypted() {
  const t = useT();
  return (
    <p className="call-encrypted" data-testid="call-encrypted">
      <Icon name="lock" size={14} />
      <span>{t("calls.encrypted")}</span>
    </p>
  );
}

function ErrorLine({ error }: { error: unknown }) {
  return error ? (
    <p className="call-error" role="alert" data-testid="call-error">
      {userFacingError(error)}
    </p>
  ) : null;
}

/** Board 1.7.2: Decline, Message and Accept. */
export function IncomingCall({ machine, scopeId, tone, error, onAccept, onDecline }: ScreenProps) {
  const t = useT();
  const { presentChat } = useApp();
  const chat = usePeer(scopeId, machine);
  const name = nameOf(chat, t);
  const ref = useFocusOnOpen<HTMLDivElement>();
  // "Message" answers with a message instead: the call is declined, and the chat opens.
  const message = () => {
    onDecline();
    presentChat({ groupIdHex: machine.call.groupIdHex });
  };
  const buttons: Record<"decline" | "message" | "accept", ReactNode> = {
    decline: <RoundButton key="decline" action="decline" label={t("calls.decline")} icon="call-end" tone="danger" onClick={onDecline} />,
    message: <RoundButton key="message" action="message" label={t("calls.message")} icon="message" tone="surface" onClick={message} />,
    accept: <RoundButton key="accept" action="accept" label={t("calls.accept")} icon="phone" tone="accept" onClick={onAccept} />,
  };
  return (
    <div
      ref={ref}
      className="call-screen"
      role="dialog"
      aria-modal="true"
      aria-label={t(machine.call.video ? "calls.incoming-video" : "calls.incoming-voice", { name })}
      tabIndex={-1}
      data-testid="call-incoming"
      data-call-id={machine.call.callId}
      data-tone={tone ?? undefined}
    >
      <CallRings />
      <main className="call-main call-main-incoming">
        <div className="call-middle">
          <CallAvatar chat={chat} />
        </div>
        <div className="call-plate">
          <p className="call-kind" data-testid="call-kind">
            {t(machine.call.video ? "calls.kind-video" : "calls.kind-voice")}
          </p>
          <CallName name={name} />
          <Encrypted />
        </div>
        <ErrorLine error={error} />
      </main>
      <footer className="call-footer call-dock call-footer-incoming">
        {actionsOf(machine).map((action) => (action in buttons ? buttons[action as keyof typeof buttons] : null))}
      </footer>
    </div>
  );
}

/**
 * Board 1.7.3: Minimise, Share screen and Speaker in the header; Mute, Hang up and Video under it. Also a call ringing out, and one that
 * is over. While either camera shows a picture, the call's two tiles take the place of the picture and name, in the tile
 * look of boards 1.7.4 and 2.1.5: the other person large and this device's camera small on a phone, side by side on a
 * computer.
 */
export function VoiceCall(props: ScreenProps) {
  const { machine, scopeId, tone, error, video, screen, toggles, onMinimise } = props;
  const t = useT();
  const chat = usePeer(scopeId, machine);
  const name = nameOf(chat, t);
  const status = useStatus(machine);
  const ref = useFocusOnOpen<HTMLDivElement>();
  const { actions, extras, dock } = useControls(props, "calls.end");
  const live = !isTerminal(machine.phase);
  const sharing = live ? screen.sharing : null;
  const showsVideo = live && (video.local !== null || video.remote !== null || sharing !== null);
  const minimise = actions.includes("minimise") && (
    <button type="button" className="call-minimise" aria-label={t("calls.minimise")} data-testid="call-minimise" onClick={onMinimise}>
      <Icon name="chevron-down" size={24} />
    </button>
  );
  const statusLine = (
    <p className={status.timer ? "call-status call-timer" : "call-status"} role="timer" aria-live="off" data-testid="call-status">
      {status.text}
    </p>
  );
  const cameraError = video.error && live ? t(callCameraMessage[video.error]) : null;
  return (
    <div
      ref={ref}
      className={showsVideo ? "call-screen call-screen-video" : "call-screen"}
      role="dialog"
      aria-modal="true"
      aria-label={t("calls.call-with", { name })}
      tabIndex={-1}
      data-testid="call-voice"
      data-call-id={machine.call.callId}
      data-phase={machine.phase}
      data-video={showsVideo}
      data-tone={tone ?? undefined}
    >
      {showsVideo ? (
        <>
          <header className="call-header call-header-video">
            {minimise}
            <div className="call-heading">
              <h1 className="call-title" data-testid="call-name">
                {name}
              </h1>
              {statusLine}
            </div>
            <Encrypted />
            {extras}
          </header>
          {sharing && <ScreenSharingBar onStop={() => void screen.stop()} />}
          <main className="call-tiles" data-testid="call-tiles">
            <div className="call-tile call-tile-peer" data-testid="call-tile-peer">
              {video.remote ? (
                <img className="call-picture" src={video.remote.url} alt="" data-testid="call-remote-video" />
              ) : (
                <span className="call-tile-avatar">{chat ? <ChatAvatar chat={chat} size={64} /> : null}</span>
              )}
              <span className="call-tile-name">{name}</span>
            </div>
            <SelfTile video={video} sharing={sharing === null ? null : sourceLabel(sharing.source, screen.sources, t)} />
          </main>
          <ErrorLine error={error} />
          <CameraErrorLine text={cameraError} />
        </>
      ) : (
        <>
          {machine.phase !== "connected" && <CallRings />}
          <header className="call-header">
            {minimise}
            {extras}
          </header>
          <main className="call-main">
            <div className="call-middle">
              {machine.phase === "connected" ? (
                <LiveArt className="call-people" draw={toggles.mute ? talkingQuietly : talkingAloud} />
              ) : (
                <CallAvatar chat={chat} />
              )}
            </div>
            <div className="call-plate">
              {statusLine}
              <CallName name={name} />
              <Encrypted />
            </div>
            <ErrorLine error={error} />
            <CameraErrorLine text={cameraError} />
          </main>
        </>
      )}
      {dock}
      {live && screen.picker.status !== "closed" && <ScreenPickerSheet screen={screen} />}
    </div>
  );
}

/**
 * Boards 1.7.4 (m-call-group) and 2.1.5 (d-call), a group call (#1013): Minimise, the group's name and how many are in
 * the call; a tile for each of the others, with their camera or their picture, and one for You; camera, Mute, Share
 * screen (where the screen can be shared, #1068), Speaker and Leave call. While nobody else is in it yet, the line under
 * the name says it rings or connects. Add people at the end of the header opens its sheet (#1067).
 */
export function GroupCall(props: ScreenProps) {
  const { machine, scopeId, participants, tone, error, video, screen, onMinimise, onRingAgain } = props;
  const t = useT();
  const own = useActiveAccount();
  const [addingPeople, setAddingPeople] = useState(false);
  const chat = usePeer(scopeId, machine);
  const name = nameOf(chat, t);
  const status = useStatus(machine);
  const ref = useFocusOnOpen<HTMLDivElement>();
  const { actions, extras, dock } = useControls(props, "calls.leave");
  const live = !isTerminal(machine.phase);
  const sharing = live ? screen.sharing : null;
  const nameOfPerson = useCallNames(participants.map(({ accountIdHex }) => accountIdHex));
  // How many are in it, this account too, once anyone else is; before that, and once it is over, how far it got.
  const line =
    live && participants.length > 0 ? t("calls.people-in-call", { count: String(participants.length + 1) }) : status.text;
  const cameraError = video.error && live ? t(callCameraMessage[video.error]) : null;
  const count = participants.length + 1;
  return (
    <div
      ref={ref}
      className="call-screen call-screen-video call-screen-group"
      role="dialog"
      aria-modal="true"
      aria-label={t("calls.call-with", { name })}
      tabIndex={-1}
      data-testid="call-group"
      data-call-id={machine.call.callId}
      data-phase={machine.phase}
      data-tone={tone ?? undefined}
    >
      <header className="call-header call-header-video call-header-group">
        {actions.includes("minimise") && (
          <button type="button" className="call-minimise" aria-label={t("calls.minimise")} data-testid="call-minimise" onClick={onMinimise}>
            <Icon name="chevron-down" size={24} />
          </button>
        )}
        <div className="call-heading">
          <h1 className="call-title" data-testid="call-name">
            {name}
          </h1>
          <p className="call-status" role="timer" aria-live="off" data-testid="call-status">
            {line}
          </p>
        </div>
        <Encrypted />
        {extras}
        {actions.includes("addPeople") && own && (
          <button
            type="button"
            className="call-minimise call-add-people-button"
            aria-label={t("calls.add-people")}
            aria-haspopup="dialog"
            data-testid="call-add-people"
            onClick={() => setAddingPeople(true)}
          >
            <Icon name="user-plus" size={24} />
          </button>
        )}
      </header>
      {sharing && <ScreenSharingBar onStop={() => void screen.stop()} />}
      <main className="call-group-tiles" data-testid="call-tiles" data-count={count}>
        {participants.map(({ accountIdHex }) => {
          const picture = video.remotes.get(accountIdHex.toLowerCase());
          const person = nameOfPerson(accountIdHex);
          return (
            <div key={accountIdHex} className="call-tile call-tile-group" data-testid="call-tile-participant" data-account={accountIdHex}>
              {picture ? (
                <img className="call-picture" src={picture.url} alt="" data-testid="call-remote-video" />
              ) : (
                <span className="call-tile-avatar">
                  <PersonAvatar accountIdHex={accountIdHex} name={person} size={64} />
                </span>
              )}
              <span className="call-tile-name">{person}</span>
            </div>
          );
        })}
        <SelfTile video={video} sharing={sharing === null ? null : sourceLabel(sharing.source, screen.sources, t)} group />
      </main>
      <ErrorLine error={error} />
      <CameraErrorLine text={cameraError} />
      {dock}
      {live && screen.picker.status !== "closed" && <ScreenPickerSheet screen={screen} />}
      {live && addingPeople && own && (
        <AddPeopleSheet
          scopeId={scopeId}
          selfIdHex={own.accountIdHex}
          groupIdHex={machine.call.groupIdHex}
          participants={participants}
          onRingAgain={onRingAgain}
          onClose={() => setAddingPeople(false)}
        />
      )}
    </div>
  );
}

/**
 * Board 7.8.4 (UI spec U27): a call that failed ends with something to do. One plain line, Try again (the same call, voice
 * or video, to the same chat), Voice message (the chat opens with the recorder ready) and Close. It does not close by
 * itself. A call that was not answered is missed, not failed, and closes as before.
 */
export function FailedCall({
  machine,
  scopeId,
  onDismiss,
  onStart,
}: {
  machine: Shown;
  scopeId: string;
  onDismiss(): void;
  /** Places a call: why it was refused, or null. */
  onStart(groupIdHex: string, video: boolean): Promise<unknown>;
}) {
  const t = useT();
  const { presentChat } = useApp();
  const chat = usePeer(scopeId, machine);
  const { groupIdHex, video } = machine.call;
  // The others joined first: the call has four in it.
  const line = "reason" in machine && machine.reason === "full" ? t("calls.full") : t("calls.failed-line", { name: nameOf(chat, t) });
  const tryAgain = async () => {
    onDismiss();
    const refused = await onStart(groupIdHex, video);
    if (refused) toasts.error({ title: userFacingError(refused) });
  };
  const voiceMessage = () => {
    onDismiss();
    requestVoiceMessage(scopeId, groupIdHex);
    presentChat({ groupIdHex });
  };
  return (
    <AlertDialog title={t("calls.failed")} message={line} onClose={onDismiss} data-testid="call-failed">
      <Button size="standard" emphasis="primary" data-autofocus data-testid="call-failed-try-again" onClick={() => void tryAgain()}>
        {t("calls.try-again")}
      </Button>
      <Button size="standard" emphasis="secondary" data-testid="call-failed-voice-message" onClick={voiceMessage}>
        {t("calls.voice-message")}
      </Button>
      <Button size="standard" emphasis="secondary" data-testid="call-failed-close" onClick={onDismiss}>
        {t("ui.close")}
      </Button>
    </AlertDialog>
  );
}

function CameraErrorLine({ text }: { text: string | null }) {
  return text ? (
    <p className="call-error" role="alert" data-testid="call-camera-error">
      {text}
    </p>
  ) : null;
}

/**
 * This device's tile: the camera's picture (mirrored for the front camera, as a mirror), or the own picture while off.
 * While the screen is shared (`sharing` names what), it says so: the screen goes out in place of the camera.
 */
function SelfTile({ video, sharing, group = false }: { video: CallVideo; sharing: string | null; group?: boolean }) {
  const t = useT();
  const own = useActiveAccount();
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.srcObject = video.local;
    if (video.local) void element.play().catch(() => {});
  }, [video.local]);
  if (sharing !== null) {
    return (
      <div
        className={group ? "call-tile call-tile-group call-tile-sharing" : "call-tile call-tile-self call-tile-sharing"}
        data-testid="call-tile-self"
        data-sharing="true"
      >
        <span className="call-tile-shared">
          <Icon name="screen-share" size={32} />
          <span className="call-tile-shared-name" data-testid="call-shared-source">
            {sharing}
          </span>
        </span>
        <span className="call-tile-name">{t("calls.you")}</span>
      </div>
    );
  }
  return (
    <div className={group ? "call-tile call-tile-group" : "call-tile call-tile-self"} data-testid="call-tile-self">
      {video.local ? (
        <video
          ref={ref}
          className={video.facing === "user" ? "call-picture call-picture-mirrored" : "call-picture"}
          autoPlay
          muted
          playsInline
          data-testid="call-local-video"
          data-facing={video.facing}
        />
      ) : (
        <span className="call-tile-avatar">{own ? <PersonAvatar accountIdHex={own.accountIdHex} name={own.displayName} size={64} /> : null}</span>
      )}
      <span className="call-tile-name">{t("calls.you")}</span>
      {video.canSwitch && (
        <button
          type="button"
          className="call-switch"
          aria-label={t("calls.switch-camera")}
          data-testid="call-switch-camera"
          onClick={video.switchCamera}
        >
          <Icon name="camera-switch" size={20} />
        </button>
      )}
    </div>
  );
}

/** A minimised call: a bar over the app that opens the call again, with End call beside it. */
export function CallBar({ machine, scopeId, screen, onEnd, onOpen }: ScreenProps & { onOpen(): void }) {
  const t = useT();
  const chat = usePeer(scopeId, machine);
  const name = nameOf(chat, t);
  const status = useStatus(machine);
  return (
    <div className="call-bar" role="region" aria-label={t("calls.call-with", { name })} data-testid="call-bar">
      <button type="button" className="call-bar-open" data-testid="call-bar-open" onClick={onOpen}>
        <Icon name="phone" size={18} />
        <span className="call-bar-name">{name}</span>
        <span className="call-bar-status" data-testid="call-bar-status">
          {status.text}
        </span>
        {/* A screen shared from a minimised call goes on; the bar says so. */}
        <span className="call-bar-hint" data-testid="call-bar-hint">
          {screen.sharing ? t("calls.sharing-screen") : t("calls.return")}
        </span>
      </button>
      {actionsOf(machine).includes("end") && (
        <button type="button" className="call-bar-end" aria-label={t("calls.end")} data-testid="call-bar-end" onClick={onEnd}>
          <Icon name="call-end" size={18} />
        </button>
      )}
    </div>
  );
}

const talkingAloud = talking(false);
const talkingQuietly = talking(true);

/** The call going out in rings from the picture, wherever it is on the screen. */
function CallRings() {
  const place = useRef<HTMLSpanElement>(null);
  const [draw] = useState(() =>
    ringing(() => {
      const screen = place.current?.parentElement;
      const picture = screen?.querySelector(".call-avatar");
      if (!screen || !picture) return null;
      const { top, height } = picture.getBoundingClientRect();
      return top + height / 2 - screen.getBoundingClientRect().top;
    }),
  );
  return (
    <span ref={place} className="call-rings">
      <LiveArt draw={draw} />
    </span>
  );
}

/** As large as the slip allows: a short name fills it like a long one. */
function CallName({ name }: { name: string }) {
  return (
    <h1 className={name.length > 7 ? "call-name call-name-long" : "call-name"} data-testid="call-name">
      {name}
    </h1>
  );
}

function CallAvatar({ chat }: { chat: PresentedChatRow | undefined }) {
  return (
    <span className="call-avatar" data-testid="call-avatar">
      {chat ? <ChatAvatar chat={chat} size={196} /> : <span className="call-avatar-empty" />}
    </span>
  );
}

/**
 * The three that matter, large and with their word under them. Of an on and off button the word says what a press does
 * next; a screen reader hears its name and whether it is on.
 */
function RoundButton({
  action,
  label,
  word = label,
  icon,
  tone,
  pressed,
  onClick,
}: {
  action: CallAction;
  label: string;
  word?: string;
  icon: IconName;
  tone: "danger" | "accept" | "surface";
  /** An on and off button. */
  pressed?: boolean;
  onClick(): void;
}) {
  return (
    <span className="call-labelled" key={action}>
      <button
        type="button"
        className={`call-button call-button-${tone}`}
        aria-label={label}
        {...(pressed !== undefined && { "aria-pressed": pressed })}
        data-testid={`call-${action}`}
        onClick={onClick}
      >
        <Icon name={icon} size={42} />
      </button>
      <span className="call-button-label" aria-hidden="true">
        {word}
      </span>
    </span>
  );
}

/** What is needed now and then, at the end of the header: the speaker, and sharing the screen. */
function HeaderButton({ action, label, icon, pressed, onClick }: { action: CallAction; label: string; icon: IconName; pressed: boolean; onClick(): void }) {
  return (
    <button
      type="button"
      className="call-minimise call-extra"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      data-testid={`call-${action}`}
      onClick={onClick}
    >
      <Icon name={icon} size={28} />
    </button>
  );
}

/** The dock's buttons, and the header's, of a call this account is in. */
function useControls({ machine, screen, toggles, onEnd, onToggle }: ScreenProps, endLabel: MessageKey) {
  const t = useT();
  // Share screen only where the screen can be shared: a computer's (#1068).
  const actions = actionsOf(machine).filter((action) => action !== "screen" || screen.available);
  const sharing = !isTerminal(machine.phase) && screen.sharing !== null;
  return {
    actions,
    extras: (
      <span className="call-extras">
        {actions.includes("screen") && (
          <HeaderButton
            action="screen"
            label={t(sharing ? "calls.stop-sharing" : "calls.share-screen")}
            icon="screen-share"
            pressed={sharing}
            onClick={() => (sharing ? void screen.stop() : screen.choose())}
          />
        )}
        {actions.includes("speaker") && (
          <HeaderButton
            action="speaker"
            label={t("calls.speaker")}
            icon="speaker"
            pressed={toggles.speaker}
            onClick={() => onToggle("speaker")}
          />
        )}
      </span>
    ),
    dock: (
      <footer className="call-footer call-dock">
        {actions.includes("mute") && (
          <RoundButton
            action="mute"
            label={t("calls.mute")}
            word={t(toggles.mute ? "calls.unmute" : "calls.mute")}
            icon={toggles.mute ? "mic-off" : "mic"}
            tone="surface"
            pressed={toggles.mute}
            onClick={() => onToggle("mute")}
          />
        )}
        {actions.includes("end") && (
          <RoundButton action="end" label={t(endLabel)} word={t("calls.hang-up")} icon="call-end" tone="danger" onClick={onEnd} />
        )}
        {actions.includes("camera") && (
          <RoundButton
            action="camera"
            label={t(toggles.camera ? "calls.camera-off" : "calls.camera-on")}
            word={t(toggles.camera ? "calls.stop-video" : "calls.video")}
            icon="video"
            tone="surface"
            pressed={toggles.camera}
            onClick={() => onToggle("camera")}
          />
        )}
      </footer>
    ),
  };
}
