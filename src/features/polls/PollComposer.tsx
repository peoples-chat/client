// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/PollMessageViews.swift (PollComposerSheet, PollComposerCopy) and
// whitenoise-ios/whitenoise-ios/Conversation/PollComposerView.swift (Return on a phone)
// A new poll. It closes only once MDK took it.
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { hasCode } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useLoad } from "../../backend/hooks";
import { useT, userFacingError } from "../../i18n";
import { Button, IconButton, Segments, Sheet, SwitchRow, TextField } from "../../ui";
import { isScopeClosed } from "../conversation/composer/model";
import "./polls.css";
import {
  type Duration,
  durations,
  emptyDraft,
  issueTexts,
  type PollDraft,
  type PollSubmission,
  refusedFor,
  submissionOf,
  withoutOption,
  withOption,
} from "./rules";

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
  const { commands } = useBackend();
  // How many options there may be is the core's to say. Until it has, none is added or taken away.
  const loaded = useLoad(commands.limits).state;
  const limits = loaded.status === "ready" ? loaded.data : null;
  const [draft, setDraft] = useState(emptyDraft);
  const [issue, setIssue] = useState<ReturnType<typeof refusedFor>>(null);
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
  // What is wrong with the question takes the focus there, once the form takes it again.
  useEffect(() => {
    if (!sending && issue && issueTexts[issue].question) question.current?.focus();
  }, [issue, sending]);

  const change = (next: PollDraft) => {
    setDraft(next);
    setIssue(null);
    setSendError(null);
  };
  const setOption = (index: number, text: string) =>
    change({ ...draft, options: draft.options.map((option, at) => (at === index ? text : option)) });

  const send = async () => {
    if (busy.current) return;
    busy.current = true;
    setSending(true);
    setSendError(null);
    try {
      await onSend(submissionOf(draft));
    } catch (error) {
      const refused = refusedFor(error);
      if (refused) setIssue(refused);
      // Trying again does not help without a relay: say so.
      else if (!isScopeClosed(error)) setSendError(hasCode(error, "NoUsableRelay") ? userFacingError(error) : t("polls.send-failed"));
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

  const shown = issue && issueTexts[issue];
  const questionError = shown?.question ? t(shown.key) : undefined;
  const optionsError = shown && !shown.question ? t(shown.key) : null;
  return (
    <Sheet title={t("polls.new")} onClose={onClose} dismissible={!sending} data-testid="poll-composer">
      <fieldset ref={form} className="poll-form" disabled={sending} onKeyDown={onKeyDown}>
        <TextField
          ref={question}
          label={t("polls.question")}
          hideLabel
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
              {/* Two are the fewest there can be. */}
              {limits && draft.options.length > limits.pollOptionsMinimum && <IconButton
                icon="close"
                size={20}
                label={t("polls.remove-option", { number: index + 1 })}
                data-testid="poll-remove-option"
                onClick={() => {
                  change(withoutOption(draft, index, limits.pollOptionsMinimum));
                  // Its button is gone, and the focus would go with it.
                  setFocused({ option: Math.min(index, draft.options.length - 2) });
                }}
              />}
            </div>
          ))}
          {limits && draft.options.length < limits.pollOptionsMaximum && (
            <Button
              size="standard"
              emphasis="text"
              icon="plus"
              data-testid="poll-add-option"
              onClick={() => {
                change(withOption(draft, limits.pollOptionsMaximum));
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
        <Button emphasis="secondary" disabled={sending} data-testid="poll-cancel" onClick={onClose}>
          {t("ui.cancel")}
        </Button>
        <Button loading={sending} data-testid="poll-send" onClick={() => void send()}>
          {t("polls.send")}
        </Button>
      </div>
    </Sheet>
  );
}
