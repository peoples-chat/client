// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupRelayEditor.swift
// The user's own list of relays. It proposes; nothing is published from here.
import { useEffect, useId, useRef, useState } from "react";
import { useBackend } from "../../../backend/context";
import { type MessageKey, useT } from "../../../i18n";
import { Button, Icon, Sheet, SwitchRow, TextField } from "../../../ui";
import type { SetupFailure } from "../setup/accountSetup";
import { failureText } from "../setup/presentation";
import { Callout, StepLayout, type StepProps } from "../setup/StepLayout";
import { maxRelays } from "./address";
import { type DraftProblem, type DraftRelay, draftRelay, entriesOf, type RelayDraft } from "./draft";
import type { RelayStep } from "./plan";
import { editOutcome } from "./repair";

const problemText: Record<DraftProblem["type"], MessageKey> = {
  invalidAddress: "relaySetup.check-highlighted",
  missingRole: "relaySetup.check-highlighted",
  missingWriteRelay: "relaySetup.missing-write",
  missingInboxRelay: "relaySetup.missing-inbox",
  tooManyRelays: "relaySetup.too-many",
};

export function RelayEditor({
  setup,
  state,
  step,
  draft,
  onChange,
  onFailure,
  onStarted,
  onClose,
}: Pick<StepProps, "setup" | "state"> & {
  step: RelayStep;
  draft: RelayDraft;
  onChange: (draft: RelayDraft) => void;
  onFailure: (failure: SetupFailure) => void;
  onStarted: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const { commands } = useBackend();
  const listId = useId();
  const inbox = step === "inboxRelays";
  /** The list is checked before anything runs: a second press meanwhile is the same one. */
  const checking = useRef(false);
  const [editing, setEditing] = useState<DraftRelay | null>(null);
  const [error, setError] = useState<{ text: MessageKey; relay?: number; operation?: boolean } | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const busy = state.running !== null;

  const change = (next: RelayDraft) => {
    onChange(next);
    setError(null);
  };

  // The row that opened the sheet is gone, and the focus with it.
  useEffect(() => {
    if (editing || (document.activeElement && document.activeElement !== document.body)) return;
    (addButton.current?.disabled ? reviewButton : addButton).current?.focus();
  }, [editing]);

  const submit = async () => {
    if (checking.current) return;
    checking.current = true;
    const check = await commands.checkRelayDraft(step, entriesOf(draft)).finally(() => {
      checking.current = false;
    });
    if (check.type !== "selection") {
      setError({ text: problemText[check.type], relay: "index" in check ? draft[check.index]?.id : undefined });
      return;
    }
    onStarted();
    const done = await setup.send({ type: "proposeRelays", step, reads: check.reads, writes: check.writes });
    const after = setup.state();
    const outcome = editOutcome(after.snapshot, step, !done || !after.connected);
    if (outcome === "review") onClose();
    else if (outcome === "unchanged") setError({ text: "relaySetup.nothing-changed" });
    else {
      const failure = after.failure ?? "operation";
      setError({ text: failureText[failure], operation: true });
      onFailure(failure);
    }
  };

  // It stays while the same is tried again, for the button's title.
  const shown = busy ? null : error;
  const explanation: MessageKey =
    shown?.text ?? (inbox ? "onboarding.inbox-explained" : "relaySetup.editor-relays-text");
  return (
    <StepLayout
      setup={setup}
      state={state}
      onBack={onClose}
      title={inbox ? "relaySetup.edit-inbox" : "relaySetup.edit-relays"}
      testId="relay-editor"
      actions={
        <Button
          ref={reviewButton}
          data-testid="review-changes"
          loading={busy}
          disabled={!busy && (!state.connected || draft.length === 0)}
          onClick={() => void submit()}
        >
          {t(error?.operation ? "onboarding.try-again" : "relaySetup.review-changes")}
        </Button>
      }
    >
      <Callout
        title={busy ? "relaySetup.your-changes" : shown ? "relaySetup.changes-not-prepared" : "relaySetup.choose-list"}
        icon="globe"
        failed={shown !== null}
        working={busy}
        lines={[{ text: busy ? "relaySetup.preparing-changes" : explanation }]}
        more={[{ text: inbox ? "relaySetup.editor-inbox-replaces" : "relaySetup.editor-relays-replaces" }]}
      />
      <section className="setup-relays" aria-labelledby={listId}>
        <h2 id={listId}>{t(inbox ? "relaySetup.new-inbox-list" : "relaySetup.new-list")}</h2>
        <ul className="setup-list" data-testid="relay-draft">
          {draft.map((relay) => (
            <li key={relay.id}>
              <DraftRow
                relay={relay}
                showsRoles={!inbox}
                problem={shown?.relay === relay.id}
                disabled={busy}
                onClick={() => setEditing(relay)}
              />
            </li>
          ))}
          <li>
            <button
              ref={addButton}
              type="button"
              className="ui-row relay-add"
              disabled={busy || draft.length >= maxRelays}
              data-testid="add-relay"
              onClick={() => setEditing(draftRelay({ writes: !inbox }))}
            >
              <Icon name="plus" size={22} />
              <span>{t(inbox ? "relaySetup.add-inbox-relay" : "relaySetup.add-relay")}</span>
            </button>
          </li>
        </ul>
        {!inbox && <p className="relay-note">{t("relaySetup.uses-explained")}</p>}
      </section>
      {editing && (
        <RelaySheet
          relay={editing}
          inbox={inbox}
          isNew={draft.every(({ id }) => id !== editing.id)}
          onClose={() => setEditing(null)}
          onRemove={() => change(draft.filter(({ id }) => id !== editing.id))}
          onSave={(saved) =>
            change(
              draft.some(({ id }) => id === saved.id)
                ? draft.map((it) => (it.id === saved.id ? saved : it))
                : [...draft, saved],
            )
          }
        />
      )}
    </StepLayout>
  );
}

function usesText({ reads, writes }: DraftRelay): MessageKey {
  if (reads && writes) return "onboarding.relay-read-write";
  if (writes) return "onboarding.relay-write";
  return reads ? "onboarding.relay-read" : "relaySetup.choose-use";
}

function DraftRow({
  relay,
  showsRoles,
  problem,
  disabled,
  onClick,
}: {
  relay: DraftRelay;
  showsRoles: boolean;
  problem: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  const t = useT();
  const { name, shown, invalid } = relay.relay;
  return (
    <button
      type="button"
      className={`ui-row relay-row${problem ? " relay-row-problem" : ""}`}
      disabled={disabled}
      data-testid="draft-relay"
      onClick={onClick}
    >
      <span className="repair-text">
        <span>{name ?? t("relaySetup.relay")}</span>
        <span className="ui-row-subtitle" dir="ltr">
          {shown ?? t("relaySetup.invalid-address")}
        </span>
        {invalid && <span className="relay-problem">{t("relaySetup.invalid-address")}</span>}
        {showsRoles && <span className="ui-row-subtitle">{t(usesText(relay))}</span>}
        {problem && <span className="relay-problem">{t("relaySetup.check-entry")}</span>}
      </span>
      <span className="ui-row-chevron">
        <Icon name="chevron-right" size={18} />
      </span>
    </button>
  );
}

function RelaySheet({
  relay,
  inbox,
  isNew,
  onClose,
  onRemove,
  onSave,
}: {
  relay: DraftRelay;
  inbox: boolean;
  isNew: boolean;
  onClose: () => void;
  onRemove: () => void;
  onSave: (relay: DraftRelay) => void;
}) {
  const t = useT();
  const { commands } = useBackend();
  const [entry, setEntry] = useState(relay);
  const [text, setText] = useState(relay.relay.address);
  const [validates, setValidates] = useState(false);
  /** What was typed is no relay's address. Asked once the user pressed to save, and then as it changes. */
  const [invalid, setInvalid] = useState(false);
  const saving = useRef(false);
  const usesId = useId();
  useEffect(() => {
    if (!validates) return;
    let current = true;
    void commands.enteredRelay(text).then((entered) => {
      if (current) setInvalid(entered === null);
    });
    return () => {
      current = false;
    };
  }, [commands, text, validates]);
  const missingUse = !inbox && !entry.reads && !entry.writes;
  const empty = text.trim() === "";
  const save = async () => {
    if (empty || saving.current) return;
    setValidates(true);
    saving.current = true;
    const entered = await commands.enteredRelay(text).finally(() => {
      saving.current = false;
    });
    setInvalid(entered === null);
    if (entered === null || missingUse) return;
    onSave({ ...entry, relay: entered });
    onClose();
  };
  const title: MessageKey = inbox
    ? isNew
      ? "relaySetup.add-inbox-relay"
      : "relaySetup.edit-inbox-relay"
    : isNew
      ? "relaySetup.add-relay"
      : "relaySetup.edit-relay";
  return (
    <Sheet title={t(title)} onClose={onClose} data-testid="relay-sheet">
      <div className="relay-sheet">
        <TextField
          label={t("relaySetup.relay-url")}
          placeholder="wss://relay.example.com"
          value={text}
          onChange={setText}
          error={validates && invalid ? t("relaySetup.url-invalid") : undefined}
          enterKeyHint="done"
          onSubmit={() => void save()}
          data-autofocus
          data-testid="relay-url"
        />
        {!inbox && (
          <fieldset className="relay-uses" aria-describedby={validates && missingUse ? `${usesId}-error` : undefined}>
            <legend>{t("relaySetup.use-for")}</legend>
            <div className="setup-list">
              <SwitchRow
                label={t("relaySetup.read")}
                subtitle={t("relaySetup.read-text")}
                checked={entry.reads}
                onChange={(reads) => setEntry({ ...entry, reads })}
                data-testid="relay-reads"
              />
              <SwitchRow
                label={t("relaySetup.write")}
                subtitle={t("relaySetup.write-text")}
                checked={entry.writes}
                onChange={(writes) => setEntry({ ...entry, writes })}
                data-testid="relay-writes"
              />
            </div>
            {validates && missingUse && (
              <p id={`${usesId}-error`} className="relay-problem" role="alert">
                {t("relaySetup.use-missing")}
              </p>
            )}
          </fieldset>
        )}
        <div className="setup-actions">
          <Button disabled={empty} data-testid="relay-save" onClick={() => void save()}>
            {t(isNew ? "relaySetup.add" : "relaySetup.done")}
          </Button>
          <Button emphasis="secondary" data-testid="relay-cancel" onClick={onClose}>
            {t("ui.cancel")}
          </Button>
          {!isNew && (
            <Button
              emphasis="danger-text"
              data-testid="relay-remove"
              onClick={() => {
                onRemove();
                onClose();
              }}
            >
              {t("relaySetup.remove-relay")}
            </Button>
          )}
        </div>
      </div>
    </Sheet>
  );
}
