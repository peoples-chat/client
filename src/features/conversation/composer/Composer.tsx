// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerBar.swift, ComposerTextInput.swift and
// ConversationView.swift (the reply banner, the draft conflict, the message that was not sent), and
// whitenoise-mac/whitenoise-mac/Views/ComposerViews.swift (the keys, and the focus when a chat opens, as MessengerShellView.swift
// asks for it)
import {
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useT } from "../../../i18n";
import { useLayout } from "../../../shell/layout";
import { Button, classes, Dialog, Icon, IconButton, useLatest } from "../../../ui";
import { RADIO_TEXT_BYTES, radioBytes } from "../../radio/rules";
import { noDistinction, secondLines } from "../../people/identity";
import { PersonAvatar } from "../../people/PersonAvatar";
import { personName, singleLine } from "../../chats/text";
import { nicknameOf } from "../../profile/nicknames";
import "./composer.css";
import { activeQuery, matching, type MentionCandidate } from "./mentions";
import type { ComposerModel } from "./model";
import type { Composing } from "./useComposer";

export interface ComposerHandle {
  focus(): void;
  /** Puts `text` where the caret is, over what is selected, or at the end; the caret goes after it. */
  insertAtCaret(text: string): void;
  /** Deletes what is selected, or the character before the caret, as a keyboard's delete key does. */
  deleteBackward(): void;
}

const withoutLastGrapheme = (text: string) => {
  const parts = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)];
  return text.slice(0, text.length - (parts.at(-1)?.segment.length ?? 0));
};

/** What the composer needs, so that a sent message can be edited in it too (#226). */
export interface ComposerSource extends Pick<Composing, "state" | "availability" | "candidates" | "open"> {
  model: Pick<ComposerModel, "setText" | "pickMention" | "setReply" | "overage" | "send" | "resolveConflict" | "subscribe"> & {
    /** What is typed. Only the composer follows it: a keystroke redraws nothing else, the timeline least. */
    state(): { readonly text: string };
  };
}

/** A sent message is edited, and not a new one written. */
export interface Editing {
  /** The text as it is. */
  original: string;
  /** Read when the composer draws, which it does when the text changes. */
  canSave: () => boolean;
  saving: boolean;
  onCancel: () => void;
}

export interface ComposerProps {
  composing: ComposerSource;
  editing?: Editing;
  /** The arrow up in an empty composer. */
  onEditLast?: () => void;
  /** After a message was sent, as for `timeline.showLatest()`. */
  onSent?: () => void;
  /** Buttons before the text, such as for attachments. */
  leading?: ReactNode;
  /** The emoji and stickers: inside the field at its end on a phone, where the camera takes its old place; after it on a desktop. */
  smiley?: ReactNode;
  /** Buttons after the text and the smiley, such as a desktop's mic. */
  trailing?: ReactNode;
  /** In place of the send button of a phone while nothing is written, such as the camera and the mic. */
  idle?: ReactNode;
  /** The draft's attachments (#236). */
  attachments?: ComposerAttachments;
  /** In place of the buttons and the text while another feature has the composer, such as a voice recording (#238). */
  takeover?: ComposerTakeover | null;
  /**
   * The chat's messages go by radio (m-chat-radio, #1032): short text, a byte counter against the radio's limit, and the
   * send button in the radio's colour. Longer text can still be sent, and waits for the internet.
   */
  radio?: boolean;
  /**
   * Asked once the draft is read: true when the chat opened with this composer, which then takes the cursor on a computer
   * (U16). Not when it comes later, after an invitation was accepted or a thread closed.
   */
  claimOpenFocus?: () => boolean;
  ref?: Ref<ComposerHandle>;
}

/** `body` takes the place of the row up to its last button; `end`, when given, that of the last button. */
export interface ComposerTakeover {
  body: ReactNode;
  end?: ReactNode;
  /** The mic is held: nothing moves under the finger. */
  held?: boolean;
}

/** What the attachments give the composer, see src/features/conversation/attach. */
export interface ComposerAttachments {
  /** Above the text. */
  tray: ReactNode;
  /** In the draft. They are something to send. */
  count: number;
  /** None is on its way into the draft. */
  ready: boolean;
  /** Sends them with the text; true when it started, and the composer is empty then (#1080). */
  send: (onSent: () => void) => boolean;
  onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
}

const replyLength = 100;
const expandFrom = 180;

/** Return makes a new line where the keyboard is on the screen; there the button sends. */
const hasScreenKeyboard = () => window.matchMedia?.("(hover: none) and (pointer: coarse)").matches ?? false;

export function Composer(props: ComposerProps) {
  const { availability, state } = props.composing;
  const t = useT();
  if (!availability) return null;
  return (
    <footer className="composer" data-testid="composer">
      {availability.inactive ? (
        <Notice testId="composer-inactive">{t(availability.inactive)}</Notice>
      ) : (
        <Entry {...props} />
      )}
      {state.conflicted && <Conflict composing={props.composing} />}
    </footer>
  );
}

function Notice({ children, testId }: { children: ReactNode; testId: string }) {
  return (
    <p className="composer-notice" role="status" data-testid={testId}>
      <Icon name="info" size={18} />
      <span>{children}</span>
    </p>
  );
}

function Entry({
  composing,
  editing,
  onEditLast,
  onSent,
  leading,
  smiley,
  trailing,
  idle,
  attachments: given,
  takeover,
  radio: byRadio = false,
  claimOpenFocus,
  ref,
}: ComposerProps) {
  // An edit changes the text of a sent message only.
  const attachments = editing ? undefined : given;
  // An edit never goes by radio.
  const radio = byRadio && !editing;
  const attached = (attachments?.count ?? 0) > 0;
  /** Files on their way into the draft: Send shows, and waits for them. */
  const waiting = attachments !== undefined && !attachments.ready;
  const t = useT();
  const { columns } = useLayout();
  const { model, state, availability, candidates } = composing;
  const { text } = useSyncExternalStore(model.subscribe, model.state);
  const field = useRef<HTMLTextAreaElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const listId = useId();
  const errorId = useId();

  const query = activeQuery(text);
  const people = query && dismissed !== text ? matching(candidates, query.query) : [];
  // By name only; two members of one name get a second line, as in the people picker (5.2.6).
  const lines = useMemo(
    () =>
      secondLines(
        candidates,
        (person) => person.displayName,
        (person) => person.distinction ?? noDistinction,
        (count) => t("people.in-chats", { count }),
      ),
    [candidates, t],
  );
  const secondLineOf = (person: MentionCandidate) => lines[candidates.indexOf(person)] ?? null;
  const chosen = people[Math.min(highlighted, people.length - 1)];
  const hasContent = text.trim() !== "" || attached || waiting;
  const overage = model.overage();
  const blocked = hasContent ? (availability?.blocked ?? null) : null;
  const canSend =
    availability?.canSend === true &&
    state.draft !== "loading" &&
    hasContent &&
    (!editing || (editing.canSave() && !editing.saving)) &&
    !waiting;
  const canExpand = [...text].length >= expandFrom || text.includes("\n");
  const isExpanded = expanded && canExpand;

  useImperativeHandle(ref, () => {
    /** Changes the text around the caret, or at the end, and puts the caret after what came before it. */
    const edit = (change: (before: string, after: string) => [string, string]) => {
      const now = model.state().text;
      const start = field.current?.selectionStart ?? now.length;
      const end = field.current?.selectionEnd ?? now.length;
      const [before, after] = change(now.slice(0, start), now.slice(end));
      model.setText(before + after);
      requestAnimationFrame(() => field.current?.setSelectionRange(before.length, before.length));
    };
    return {
      focus: () => focusAtEnd(field.current),
      insertAtCaret: (inserted) => edit((before, after) => [before + inserted, after]),
      deleteBackward: () =>
        edit((before, after) => {
          const selected = (field.current?.selectionEnd ?? 0) > (field.current?.selectionStart ?? 0);
          return [selected ? before : withoutLastGrapheme(before), after];
        }),
    };
  }, [model]);

  // It grows with its text, to about four lines.
  useLayoutEffect(() => {
    const element = field.current;
    if (!element) return;
    const fit = () => {
      const entry = element.parentElement;
      // What is around it must not become smaller while it is measured: the timeline above would lose its end.
      if (entry) entry.style.minHeight = `${entry.offsetHeight}px`;
      element.style.height = "auto";
      if (!isExpanded) element.style.height = `${element.scrollHeight}px`;
      if (entry) entry.style.minHeight = "";
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return;
      width = element.clientWidth;
      fit();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, isExpanded]);

  // A reply is written at once.
  const { replyTo } = state;
  const repliedBefore = useRef(replyTo);
  useEffect(() => {
    if (replyTo !== null && repliedBefore.current !== replyTo && state.draft !== "loading") focusAtEnd(field.current);
    repliedBefore.current = replyTo;
  }, [replyTo, state.draft]);

  // On a computer a chat opens with the cursor in its text, at the end of the draft (whitenoise-mac, U16); on a phone that
  // would raise the keyboard. Once, when the draft is read.
  const draftLoading = state.draft === "loading";
  const claim = useLatest(claimOpenFocus);
  useEffect(() => {
    if (draftLoading || !field.current || !claim.current?.()) return;
    if (mayFocusOnOpen(field.current)) focusAtEnd(field.current);
  }, [draftLoading, claim]);

  // So is an edit.
  const isEditing = editing !== undefined;
  useEffect(() => {
    if (isEditing) focusAtEnd(field.current);
  }, [isEditing]);

  useEffect(() => setHighlighted(0), [query?.query]);

  const send = () => {
    if (attachments && attached) {
      if (!attachments.send(() => onSent?.())) return;
      setExpanded(false);
      field.current?.focus();
      return;
    }
    if (!model.send(canSend)) return;
    setExpanded(false);
    field.current?.focus();
    onSent?.();
  };

  const pick = (person: MentionCandidate) => {
    model.pickMention(person);
    focusAtEnd(field.current);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Return that ends what an input method composes is not for us. Safari says so only by the code.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const { key, shiftKey, altKey, ctrlKey, metaKey } = event;
    if (chosen && !altKey && !ctrlKey && !metaKey) {
      const step = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
      if (step !== 0) {
        event.preventDefault();
        setHighlighted((people.indexOf(chosen) + step + people.length) % people.length);
        return;
      }
      if ((key === "Enter" || key === "Tab") && !shiftKey) {
        event.preventDefault();
        pick(chosen);
        return;
      }
      if (key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setDismissed(text);
        return;
      }
    }
    if (key === "Escape" && editing && !editing.saving) {
      event.preventDefault();
      event.stopPropagation();
      editing.onCancel();
      return;
    }
    if (key === "ArrowUp" && text === "" && onEditLast && !editing) {
      event.preventDefault();
      onEditLast();
      return;
    }
    if (key !== "Enter" || altKey || ctrlKey || shiftKey) return;
    if (!metaKey && hasScreenKeyboard()) return;
    event.preventDefault();
    send();
  };

  // By radio: the text the radio would carry, and whether it is too long and waits for the internet instead.
  const bytes = radio ? radioBytes(text) : 0;
  const radioWaits = radio && bytes > RADIO_TEXT_BYTES;
  const counterId = useId();
  // Only near the end of what fits.
  const counter = radio && bytes > RADIO_TEXT_BYTES - 26 && text.trim() !== "" && (
    <span id={counterId} className={classes("composer-radio-count", radioWaits && "composer-radio-waits")} data-testid="composer-radio-count">
      <span aria-hidden="true">{radioWaits ? t("radio.waits-text") : `${bytes}/${RADIO_TEXT_BYTES}`}</span>
      <span className="ui-visually-hidden">
        {t(radioWaits ? "radio.too-long-label" : "radio.count-label", {
          bytes: String(bytes),
          limit: String(RADIO_TEXT_BYTES),
        })}
      </span>
    </span>
  );

  const sendLabel = editing
    ? t("messageActions.save-edit")
    : radio
      ? t(radioWaits ? "radio.send-waits" : "radio.send")
      : t("composer.send");
  const sendButton = (
    <span className={radio && !radioWaits ? "composer-send-radio" : "composer-send-plain"}>
      <IconButton
        icon={editing ? "tick" : "send"}
        size={29}
        emphasis="primary"
        label={sendLabel}
        disabled={!canSend && !editing?.saving}
        loading={editing?.saving}
        data-testid="composer-send"
        onClick={send}
      />
    </span>
  );

  return (
    <>
      {people.length > 0 && (
        <div className="composer-people" role="listbox" id={listId} aria-label={t("composer.mentions")} data-testid="composer-mentions">
          {people.map((person) => (
            <div
              key={person.accountIdHex}
              id={`${listId}-${person.accountIdHex}`}
              role="option"
              aria-selected={person === chosen}
              className="composer-person"
              data-testid="composer-mention"
              // The text keeps the focus.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(person)}
            >
              <PersonAvatar accountIdHex={person.accountIdHex} name={person.displayName} size={36} />
              <span className="composer-person-name">{person.displayName}</span>
              {secondLineOf(person) && (
                <span className="composer-person-second" data-testid="person-second-line">
                  {secondLineOf(person)}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
      {blocked && <Notice testId="composer-blocked">{t(blocked)}</Notice>}
      {overage !== null && (
        <p id={errorId} className="composer-overage" role="status" data-testid="composer-overage">
          {t("composer.overage", { count: overage })}
        </p>
      )}
      <div className="composer-row">
        {takeover ? takeover.body : leading}
        {!takeover && <div className="composer-field">
          {editing && <EditBanner {...editing} />}
          {replyTo !== null && <ReplyBanner composing={composing} messageIdHex={replyTo} />}
          {attachments?.tray}
          {counter}
          <div className="composer-entry">
            <textarea
              ref={field}
              className={isExpanded ? "composer-text composer-text-expanded" : "composer-text"}
              rows={1}
              value={text}
              placeholder={t(radio ? "radio.placeholder" : "composer.message")}
              aria-label={t("composer.message")}
              aria-autocomplete="list"
              aria-controls={people.length > 0 ? listId : undefined}
              aria-activedescendant={chosen ? `${listId}-${chosen.accountIdHex}` : undefined}
              aria-invalid={overage !== null || undefined}
              aria-describedby={overage !== null ? errorId : counter ? counterId : undefined}
              autoCapitalize="sentences"
              data-testid="composer-text"
              readOnly={editing?.saving}
              onChange={(event) => model.setText(event.target.value)}
              onPaste={attachments?.onPaste}
              onKeyDown={onKeyDown}
            />
            {canExpand && (
              <IconButton
                icon={isExpanded ? "arrow-down-left" : "arrow-up-right"}
                size={20}
                label={t(isExpanded ? "composer.collapse" : "composer.expand")}
                expanded={isExpanded}
                data-testid="composer-expand"
                onClick={() => {
                  setExpanded(!isExpanded);
                  field.current?.focus();
                }}
              />
            )}
            {columns === 1 && !radio && smiley}
          </div>
        </div>}
        {!takeover && columns === 2 && !radio && smiley}
        {!takeover && !radio && trailing}
        {/* A phone's mic lies in the field, on its end (composer.css), and has this one place while it is held too: its
            release has to reach the recorder. The send button is always beside it, and leaves its place empty meanwhile. */}
        {takeover?.end ?? (columns === 1 && !radio && !hasContent ? idle : null)}
        {takeover?.held ? <span className="composer-send-place" /> : takeover?.end ? null : sendButton}
      </div>
    </>
  );
}

/**
 * Whether opening a chat may put the cursor in its text: on a computer, and not away from a dialog, a menu, a search with
 * something in it or another field the user is typing in.
 */
function mayFocusOnOpen(field: HTMLTextAreaElement) {
  if (hasScreenKeyboard()) return false;
  if (document.querySelector('[aria-modal="true"], dialog[open], [role="menu"]')) return false;
  // A list under the chat, as on a narrow window, keeps its search, but out of sight.
  const searching = [...document.querySelectorAll<HTMLInputElement>('[role="search"] input')].some(
    (input) => input.value !== "" && input.getClientRects().length > 0 && !input.closest("[inert]"),
  );
  if (searching) return false;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === field) return true;
  return !(active.closest('[role="search"]') || active.matches("input, textarea, select") || active.isContentEditable);
}

function focusAtEnd(field: HTMLTextAreaElement | null) {
  if (!field) return;
  field.focus();
  const end = field.value.length;
  field.setSelectionRange(end, end);
  // React may write the text after this: its end then. A caret or a selection that was moved meanwhile, by the user's own
  // typing or choosing, stays where it is.
  requestAnimationFrame(() => {
    if (field.selectionStart === end && field.selectionEnd === end) field.setSelectionRange(field.value.length, field.value.length);
  });
}

function EditBanner({ original, saving, onCancel }: Editing) {
  const t = useT();
  const body = singleLine(original, replyLength);
  return (
    <div className="composer-reply" data-testid="composer-edit">
      <div className="composer-reply-text">
        <strong>{t("messageActions.editing")}</strong>
        {body && <span>{body}</span>}
      </div>
      <IconButton
        icon="close"
        size={18}
        label={t("messageActions.cancel-edit")}
        disabled={saving}
        data-testid="composer-cancel-edit"
        onClick={onCancel}
      />
    </div>
  );
}

function ReplyBanner({ composing, messageIdHex }: { composing: ComposerSource; messageIdHex: string }) {
  const t = useT();
  const { window } = composing.open.state;
  const message = window?.messages.find(({ timeline }) => timeline.messageIdHex === messageIdHex);
  const name =
    message && (nicknameOf(message.timeline.sender) ?? personName(window?.identities.get(message.timeline.sender)?.displayName));
  const body = message ? singleLine(message.timeline.plaintext, replyLength) : null;
  return (
    <div className="composer-reply" data-testid="composer-reply">
      <div className="composer-reply-text">
        <strong>{name ? t("composer.replying-to", { name }) : t("composer.reply")}</strong>
        {body && <span>{body}</span>}
      </div>
      <IconButton
        icon="close"
        size={18}
        label={t("composer.cancel-reply")}
        data-testid="composer-cancel-reply"
        onClick={() => composing.model.setReply(null)}
      />
    </div>
  );
}

/** Only one of the two answers ends it. */
function Conflict({ composing: { model } }: { composing: ComposerSource }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const resolve = (keepsOwn: boolean) => {
    setBusy(true);
    void model.resolveConflict(keepsOwn).finally(() => setBusy(false));
  };
  return (
    <Dialog title={t("composer.conflict-title")} dismissible={false} onClose={() => {}} data-testid="composer-conflict">
      <div className="composer-dialog">
        <p className="ui-alert-message">{t("composer.conflict-message")}</p>
        <div className="ui-alert-actions">
          <Button size="standard" loading={busy} data-autofocus data-testid="conflict-keep" onClick={() => resolve(true)}>
            {t("composer.conflict-keep")}
          </Button>
          <Button size="standard" emphasis="danger" disabled={busy} data-testid="conflict-use-saved" onClick={() => resolve(false)}>
            {t("composer.conflict-use-saved")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** What can be done with a message that was not sent; opened from its bubble. */
export function FailedSendDialog({
  composing,
  messageIdHex,
  deleteForMe,
  onClose,
}: {
  composing: Composing;
  messageIdHex: string;
  /** What Delete does when the message turns out to be no failed send any more. */
  deleteForMe: (messageIdHex: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const act = (action: (id: string) => Promise<void>) => () => {
    onClose();
    void action(messageIdHex);
  };
  const discard = (id: string) => composing.discard(id, deleteForMe);
  return (
    <Dialog title={t("composer.failed-title")} onClose={onClose} data-testid="failed-send">
      <div className="composer-dialog">
        <Button size="standard" data-autofocus data-testid="failed-retry" onClick={act(composing.retry)}>
          {t("composer.failed-try-again")}
        </Button>
        <Button size="standard" emphasis="danger" data-testid="failed-discard" onClick={act(discard)}>
          {t("composer.failed-delete")}
        </Button>
        <Button size="standard" emphasis="secondary" data-testid="failed-cancel" onClick={onClose}>
          {t("ui.cancel")}
        </Button>
      </div>
    </Dialog>
  );
}
