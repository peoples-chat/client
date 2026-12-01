// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/PollMessageViews.swift (PollComposerSheet, PollComposerCopy) and
// whitenoise-ios/whitenoise-ios/Conversation/PollComposerView.swift (Return on a phone)
// A new poll. It closes only once MDK took it.
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { hasCode } from "../../backend/call";
import { useT, userFacingError } from "../../i18n";
import { Button, IconButton, Segments, Sheet, SwitchRow, TextField } from "../../ui";
import { isScopeClosed } from "../conversation/composer/model";
import "./polls.css";
import {
  type DraftIssue,
  type Duration,
  durations,
  emptyDraft,
  maxOptions,
  minOptions,
  type PollDraft,
  type PollSubmission,
  validated,
  withoutOption,
  withOption,
} from "./rules";

const questionIssues: readonly DraftIssue[] = ["missing-question", "question-too-long"];

/** Return goes on where the keyboard is on the screen; there the button sends. */
const hasScreenKeyboard = () => window.matchMedia?.("(hover: none) and (pointer: coarse)").matches ?? false;

export function PollComposer({
  onSend,
  onClose,
}: {
  /** Rejects when it was not sent. */
  onSend: (poll: PollSubmission) => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState(emptyDraft);
  const [issue, setIssue] = useState<DraftIssue | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const form = useRef<HTMLFieldSetElement>(null);
  const question = useRef<HTMLTextAreaElement>(null);
  const busy = useRef(false);
  /** The option that takes the focus once it is there. */
  const [focused, setFocused] = useState<{ option: number } | null>(null);

  const entries = () => [...(form.current?.querySelectorAll<HTMLInputElement>(".poll-entry input") ?? [])];
  useEffect(() => {
    if (focused) entries()[focused.option]?.focus();
  }, [focused]);

  const change = (next: PollDraft) => {
    setDraft(next);
    setIssue(null);
    setSendError(null);
  };
  const setOption = (index: number, text: string) =>
    change({ ...draft, options: draft.options.map((option, at) => (at === index ? text : option)) });

  const send = async () => {
    if (busy.current) return;
    const checked = validated(draft, Date.now());
    if ("issue" in checked) {
      setIssue(checked.issue);
      if (questionIssues.includes(checked.issue)) question.current?.focus();
      return;
    }
    busy.current = true;
    setSending(true);
    setSendError(null);
    try {
      await onSend(checked.submission);
    } catch (error) {
      // Trying again does not help without a relay: say so.
      if (!isScopeClosed(error)) setSendError(hasCode(error, "NoUsableRelay") ? userFacingError(error) : t("polls.send-failed"));
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const { target, key, shiftKey, altKey, ctrlKey, nativeEvent } = event;
    const isEntry = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
    // Return that ends what an input method composes is not for us. Safari says so only by the code.
    if (!isEntry || key !== "Enter" || shiftKey || altKey || ctrlKey || nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!hasScreenKeyboard()) {
      void send();
      return;
    }
    const stops = entries();
    const next = stops[stops.indexOf(target as HTMLInputElement) + 1];
    if (next) next.focus();
    else target.blur();
  };

  const questionError = issue && questionIssues.includes(issue) ? t(`polls.${issue}`) : undefined;
  const optionsError = issue && !questionError ? t(`polls.${issue}`) : null;
  return (
    <Sheet title={t("polls.new")} onClose={onClose} dismissible={!sending} data-testid="poll-composer">
      <fieldset ref={form} className="poll-form" disabled={sending} onKeyDown={onKeyDown}>
        <TextField
          ref={question}
          label={t("polls.question")}
          placeholder={t("polls.ask")}
          value={draft.question}
          lines={[1, 4]}
          autoCapitalize="sentences"
          autoCorrect
          enterKeyHint="next"
          error={questionError}
          data-autofocus
          data-testid="poll-question-field"
          onChange={(text) => change({ ...draft, question: text })}
        />
        <div className="poll-entries" role="group" aria-label={t("polls.options")}>
          <p className="ui-field-label" aria-hidden="true">
            {t("polls.options")}
          </p>
          {draft.options.map((option, index) => (
            <div key={index} className="poll-entry">
              <TextField
                label={t("polls.option", { number: index + 1 })}
                hideLabel
                placeholder={t("polls.option", { number: index + 1 })}
                value={option}
                autoCapitalize="sentences"
                autoCorrect
                enterKeyHint={index === draft.options.length - 1 ? "done" : "next"}
                data-testid="poll-option-field"
                onChange={(text) => setOption(index, text)}
              />
              <IconButton
                icon="close"
                size={20}
                label={t("polls.remove-option", { number: index + 1 })}
                disabled={draft.options.length <= minOptions}
                data-testid="poll-remove-option"
                onClick={() => {
                  change(withoutOption(draft, index));
                  // Its button is gone, and the focus would go with it.
                  setFocused({ option: Math.min(index, draft.options.length - 2) });
                }}
              />
            </div>
          ))}
          {draft.options.length < maxOptions && (
            <Button
              size="compact"
              emphasis="text"
              icon="plus"
              data-testid="poll-add-option"
              onClick={() => {
                change(withOption(draft));
                setFocused({ option: draft.options.length });
              }}
            >
              {t("polls.add-option")}
            </Button>
          )}
          {optionsError && (
            <p className="ui-field-error" role="alert" data-testid="poll-options-error">
              {optionsError}
            </p>
          )}
        </div>
        <div className="poll-multiple">
          <SwitchRow
            label={t("polls.allow-multiple")}
            checked={draft.multiple}
            data-testid="poll-multiple"
            onChange={(multiple) => change({ ...draft, multiple })}
          />
        </div>
        <div className="poll-ends">
          <p className="ui-field-label" aria-hidden="true">
            {t("polls.ends")}
          </p>
          <Segments
            label={t("polls.ends")}
            value={draft.duration}
            options={(Object.keys(durations) as Duration[]).map((value) => ({ value, label: t(`polls.ends-${value}`) }))}
            onChange={(duration) => change({ ...draft, duration })}
          />
        </div>
      </fieldset>
      {sendError && (
        <p className="ui-field-error poll-send-error" role="alert" data-testid="poll-send-error">
          {sendError}
        </p>
      )}
      <div className="poll-actions">
        <Button size="standard" emphasis="secondary" disabled={sending} data-testid="poll-cancel" onClick={onClose}>
          {t("ui.cancel")}
        </Button>
        <Button size="standard" loading={sending} data-testid="poll-send" onClick={() => void send()}>
          {t("polls.send")}
        </Button>
      </div>
    </Sheet>
  );
}
