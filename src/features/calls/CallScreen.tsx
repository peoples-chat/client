// SPDX-License-Identifier: AGPL-3.0-only
// The call screens of boards 1.7.2 (Incoming call) and 1.7.3 (Voice call), and the bar a minimised call leaves over the
// app. White Noise has no calls: what the screens show comes from the call machine (machine.ts, docs/calls.md), whose
// states and reasons are Pika's (rust/src/core/call_control.rs at dd226e2); the looks are the design's.
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useActiveScopeId, useApp } from "../../app/context";
import type { PresentedChatRow } from "../../backend/backend";
import { type MessageKey, type Translate, useT, userFacingError } from "../../i18n";
import { Icon, type IconName, toasts, useLatest } from "../../ui";
import { ChatAvatar } from "../chats/ChatRow";
import { titleOf } from "../chats/preview";
import { useChatRow } from "../chats/useChats";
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
import { toneOf, useCallSounds } from "./sounds";
import { type UseCall, useCall } from "./useCall";

/** How long a call that the other side ended, or that failed, stays on screen saying so. */
export const ENDED_SHOWN_MS = 2_000;

/**
 * The on and off buttons of board 1.7.3. Mute turns the microphone off in the media engine; Speaker (phone audio routing,
 * #1000) and the camera (#998) are only shown for now.
 */
export interface CallToggles {
  speaker: boolean;
  camera: boolean;
  mute: boolean;
}

const allOff: CallToggles = { speaker: false, camera: false, mute: false };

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
      }),
    [latest],
  );
}

/** What `call` shows, for the active account whose scope is `scopeId`. */
export function CallView({ call, scopeId }: { call: UseCall; scopeId: string }) {
  const { machine, dismiss } = call;
  const callId = machine.phase === "idle" ? null : machine.call.callId;
  const [state, setState] = useState({ callId, minimised: false, closing: false, toggles: allOff });
  // Each call starts full screen, with everything off.
  const shown = state.callId === callId ? state : { callId, minimised: false, closing: false, toggles: allOff };
  if (shown !== state) setState(shown);
  const terminal = machine.phase !== "idle" && isTerminal(machine.phase);
  useCallSounds(machine.phase);

  // A call that this user ended or declined closes at once; one the other side ended says so for a moment.
  useEffect(() => {
    if (!terminal) return;
    if (shown.closing) {
      dismiss();
      return;
    }
    const timer = setTimeout(dismiss, ENDED_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [terminal, shown.closing, dismiss]);

  if (machine.phase === "idle") return null;
  const closing = (work: () => Promise<void>) => () => {
    setState({ ...shown, closing: true });
    void work();
  };
  const toggle = (name: keyof CallToggles) => {
    const on = !shown.toggles[name];
    setState({ ...shown, toggles: { ...shown.toggles, [name]: on } });
    // The microphone is the back end's engine's; Speaker is the phone call plugin's (#1000), the camera video's (#998).
    if (name === "mute") void call.setMuted(on);
  };
  const props: ScreenProps = {
    machine,
    scopeId,
    error: call.error,
    toggles: shown.toggles,
    onAccept: () => void call.accept(),
    onDecline: closing(call.decline),
    onEnd: closing(call.end),
    onToggle: toggle,
    onMinimise: () => setState({ ...shown, minimised: true }),
  };
  if (machine.phase === "ringingIn") return <IncomingCall {...props} />;
  if (shown.minimised) return <CallBar {...props} onOpen={() => setState({ ...shown, minimised: false })} />;
  return <VoiceCall {...props} />;
}

type Shown = Exclude<CallMachine, { phase: "idle" }>;

interface ScreenProps {
  machine: Shown;
  scopeId: string;
  error: unknown;
  toggles: CallToggles;
  onAccept(): void;
  onDecline(): void;
  onEnd(): void;
  onToggle(name: keyof CallToggles): void;
  onMinimise(): void;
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
      <Icon name="lock" size={14} stroke={2.2} />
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

/** Board 1.7.2: Decline 68, Message 56, Accept 68. */
export function IncomingCall({ machine, scopeId, error, onAccept, onDecline }: ScreenProps) {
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
    decline: <RoundButton key="decline" action="decline" label={t("calls.decline")} icon="call-end" size={68} tone="danger" onClick={onDecline} />,
    message: <RoundButton key="message" action="message" label={t("calls.message")} icon="message" size={56} tone="surface" onClick={message} />,
    accept: <RoundButton key="accept" action="accept" label={t("calls.accept")} icon="phone" size={68} tone="accept" onClick={onAccept} />,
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
      data-tone={toneOf(machine.phase) ?? undefined}
    >
      <main className="call-main call-main-incoming">
        <p className="call-kind" data-testid="call-kind">
          {t(machine.call.video ? "calls.kind-video" : "calls.kind-voice")}
        </p>
        <CallAvatar chat={chat} />
        <h1 className="call-name" data-testid="call-name">
          {name}
        </h1>
        <Encrypted />
        <ErrorLine error={error} />
      </main>
      <footer className="call-footer call-footer-incoming">
        {actionsOf(machine).map((action) => (action in buttons ? buttons[action as keyof typeof buttons] : null))}
      </footer>
    </div>
  );
}

/** Board 1.7.3: Minimise in the header; Speaker, Turn camera on, Mute and End call. Also a call ringing out, and one that is over. */
export function VoiceCall({ machine, scopeId, error, toggles, onEnd, onToggle, onMinimise }: ScreenProps) {
  const t = useT();
  const chat = usePeer(scopeId, machine);
  const name = nameOf(chat, t);
  const status = useStatus(machine);
  const ref = useFocusOnOpen<HTMLDivElement>();
  const actions = actionsOf(machine);
  const toggle = (action: CallAction & keyof CallToggles, label: MessageKey, icon: IconName) => (
    <RoundButton
      key={action}
      action={action}
      label={t(label)}
      icon={icon}
      size={60}
      tone="surface"
      pressed={toggles[action]}
      onClick={() => onToggle(action)}
    />
  );
  const buttons: Partial<Record<CallAction, ReactNode>> = {
    speaker: toggle("speaker", "calls.speaker", "speaker"),
    camera: toggle("camera", "calls.camera-on", "video"),
    mute: toggle("mute", "calls.mute", "mic"),
    end: <RoundButton key="end" action="end" label={t("calls.end")} icon="call-end" size={60} tone="danger" onClick={onEnd} />,
  };
  return (
    <div
      ref={ref}
      className="call-screen"
      role="dialog"
      aria-modal="true"
      aria-label={t("calls.call-with", { name })}
      tabIndex={-1}
      data-testid="call-voice"
      data-call-id={machine.call.callId}
      data-phase={machine.phase}
      data-tone={toneOf(machine.phase) ?? undefined}
    >
      <header className="call-header">
        {actions.includes("minimise") && (
          <button type="button" className="call-minimise" aria-label={t("calls.minimise")} data-testid="call-minimise" onClick={onMinimise}>
            <Icon name="chevron-down" size={24} />
          </button>
        )}
      </header>
      <main className="call-main">
        <CallAvatar chat={chat} />
        <h1 className="call-name" data-testid="call-name">
          {name}
        </h1>
        <p className={status.timer ? "call-status call-timer" : "call-status"} role="timer" aria-live="off" data-testid="call-status">
          {status.text}
        </p>
        <Encrypted />
        <ErrorLine error={error} />
      </main>
      <footer className="call-footer">{actions.map((action) => buttons[action] ?? null)}</footer>
    </div>
  );
}

/** A minimised call: a bar over the app that opens the call again, with End call beside it. */
export function CallBar({ machine, scopeId, onEnd, onOpen }: ScreenProps & { onOpen(): void }) {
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
        <span className="call-bar-hint">{t("calls.return")}</span>
      </button>
      {actionsOf(machine).includes("end") && (
        <button type="button" className="call-bar-end" aria-label={t("calls.end")} data-testid="call-bar-end" onClick={onEnd}>
          <Icon name="call-end" size={18} />
        </button>
      )}
    </div>
  );
}

function CallAvatar({ chat }: { chat: PresentedChatRow | undefined }) {
  return (
    <span className="call-avatar" data-testid="call-avatar">
      {chat ? <ChatAvatar chat={chat} size={128} /> : <span className="call-avatar-empty" />}
    </span>
  );
}

function RoundButton({
  action,
  label,
  icon,
  size,
  tone,
  pressed,
  onClick,
}: {
  action: CallAction;
  label: string;
  icon: IconName;
  size: 56 | 60 | 68;
  tone: "danger" | "accept" | "surface";
  /** An on and off button. */
  pressed?: boolean;
  onClick(): void;
}) {
  const button = (
    <button
      type="button"
      className={`call-button call-button-${tone}`}
      style={{ width: size, height: size }}
      aria-label={label}
      {...(pressed !== undefined && { "aria-pressed": pressed })}
      data-testid={`call-${action}`}
      onClick={onClick}
    >
      <Icon name={icon} size={size === 60 ? 26 : 28} />
    </button>
  );
  // On the incoming board each button has its name under it.
  if (action !== "decline" && action !== "message" && action !== "accept") return button;
  return (
    <span className="call-labelled" key={action}>
      {button}
      <span className="call-button-label" aria-hidden="true">
        {label}
      </span>
    </span>
  );
}
