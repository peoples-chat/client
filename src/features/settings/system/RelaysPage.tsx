// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/RelaysView.swift (RelaysView, AddRelaySettingsSheet)
// and RelaysViewModel.swift. Layout: m-relays
// The account's two relay lists, edited and published one at a time. MDK keeps them; this page reads and asks.
import { useCallback, useEffect, useRef, useState } from "react";
import type { AccountRelayLists } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { presentError, useT } from "../../../i18n";
import { Button, IconButton, Icon, LoadingState, SectionHeading, Sheet, TextField, toasts } from "../../../ui";
import { Scoped } from "./Scoped";
import {
  canAddRelay,
  normalizedRelayUrl,
  type RelayTarget,
  rejectionText,
  relayTargets,
  shownRelay,
  validatedRelays,
} from "./rules";
import { Footer, RetryRow } from "./Subpage";
import "./system.css";

export function RelaysPage() {
  return <Scoped>{({ scopeId }) => <Relays scopeId={scopeId} />}</Scoped>;
}

type RelayList = AccountRelayLists["nip65"];

const relaysOf = (lists: AccountRelayLists, target: RelayTarget) => lists[target].relays;

function Relays({ scopeId }: { scopeId: string }) {
  const t = useT();
  const { commands } = useBackend();
  const [lists, setLists] = useState<AccountRelayLists | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [keepOne, setKeepOne] = useState<RelayTarget | null>(null);
  const [adding, setAdding] = useState<RelayTarget | null>(null);
  const busy = useRef(false);
  const current = useRef(true);
  useEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
    };
  }, []);

  const reload = useCallback(async () => {
    try {
      const loaded = await unwrap(commands.accountRelayLists(scopeId));
      // A save that is under way answers with the lists itself.
      if (!current.current || busy.current) return;
      setLists(loaded);
      setLoadError(null);
    } catch (error) {
      // What was read stays: a failed read again does not empty the page.
      if (current.current) setLoadError(error);
    }
  }, [commands, scopeId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Publishes one list. False when it did not happen. */
  async function save(relays: string[], target: RelayTarget): Promise<boolean> {
    // One save at a time: another would start from a list that is about to change.
    if (busy.current) return false;
    const locally = [...new Set(relays.map(normalizedRelayUrl).filter((relay) => relay !== null))];
    if (locally.length === 0) {
      setKeepOne(target);
      return false;
    }
    busy.current = true;
    setSaving(true);
    setKeepOne(null);
    let failed = false;
    try {
      const classifications = await unwrap(commands.classifyRelayEndpoints(locally));
      const checked = validatedRelays(locally, classifications);
      if ("rejection" in checked) throw new Rejected(rejectionText(checked.rejection, t));
      const set = target === "nip65" ? commands.setAccountNip65Relays : commands.setAccountInboxRelays;
      const saved = await unwrap(set(scopeId, checked.relays));
      if (!current.current) return false;
      setLists(saved);
      toasts.success({ title: t("systemSettings.relays-updated") });
      return true;
    } catch (error) {
      if (!current.current) return false;
      // A relay may have the list or not: what is shown is read again.
      failed = !(error instanceof Rejected);
      const title = t("systemSettings.relay-update-failed");
      if (error instanceof Rejected) toasts.error({ title, message: error.message });
      else toasts.error(presentError(title, error));
      return false;
    } finally {
      busy.current = false;
      if (current.current) setSaving(false);
      if (failed) void reload();
    }
  }

  if (lists === null) {
    return loadError === null ? (
      <LoadingState label={t("systemSettings.loading-relays")} />
    ) : (
      <>
        <SectionHeading>{t("systemSettings.account-relays")}</SectionHeading>
        <RetryRow message={t("systemSettings.could-not-load")} label={t("systemSettings.retry")} onRetry={reload} />
      </>
    );
  }

  return (
    <div className="system-page" data-testid="relays" aria-busy={saving}>
      {relayTargets.map((target) => (
        <RelaySection
          key={target}
          target={target}
          relays={relaysOf(lists, target)}
          saving={saving}
          keepOne={keepOne === target}
          onRemove={(relay) => void save(relaysOf(lists, target).filter((one) => one !== relay), target)}
          onAdd={() => setAdding(target)}
        />
      ))}
      <SectionHeading>{t("systemSettings.published-lists")}</SectionHeading>
      <PublishedList title={t("systemSettings.nip65")} icon="sliders" list={lists.nip65} testId="published-nip65" />
      <PublishedList title={t("systemSettings.inbox")} icon="download" list={lists.inbox} testId="published-inbox" />
      {lists.complete ? (
        <Footer>{t("systemSettings.all-published")}</Footer>
      ) : (
        <Footer tone="warning">
          {t("systemSettings.missing-lists", {
            lists: lists.missing.map((kind) => t(`systemSettings.${kind}`)).join(", "),
          })}
        </Footer>
      )}
      {saving && (
        <p className="ui-visually-hidden" role="status">
          {t("systemSettings.saving")}
        </p>
      )}
      {adding !== null && (
        <AddRelaySheet
          existing={relaysOf(lists, adding)}
          onClose={() => setAdding(null)}
          onAdd={(relay) => void save([...relaysOf(lists, adding), relay], adding)}
        />
      )}
    </div>
  );
}

class Rejected extends Error {}

function RelaySection({
  target,
  relays,
  saving,
  keepOne,
  onRemove,
  onAdd,
}: {
  target: RelayTarget;
  relays: string[];
  saving: boolean;
  keepOne: boolean;
  onRemove: (relay: string) => void;
  onAdd: () => void;
}) {
  const t = useT();
  const heading = target === "nip65" ? "systemSettings.account-relays" : "systemSettings.inbox-relays";
  const footer = target === "nip65" ? "systemSettings.account-relays-footer" : "systemSettings.inbox-relays-footer";
  return (
    <section aria-label={t(heading)} data-testid={`relays-${target}`}>
      <SectionHeading>{t(heading)}</SectionHeading>
      {relays.length === 0 && <p className="system-empty">{t("systemSettings.no-relays")}</p>}
      <ul className="system-list">
        {relays.map((relay, index) => {
          const shown = shownRelay(relay) ?? "";
          return (
            // Two addresses can read the same once shown, so their place tells them apart.
            <li key={index} className="system-relay" data-testid="relay-row">
              <span className="system-mono">{shown}</span>
              <IconButton
                icon="trash"
                label={t("systemSettings.remove-relay", { relay: shown })}
                disabled={saving}
                data-testid="remove-relay"
                onClick={() => onRemove(relay)}
              />
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        className="system-add"
        disabled={saving}
        data-testid={`add-relay-${target}`}
        onClick={onAdd}
      >
        <Icon name="plus" size={22} />
        {t("systemSettings.add-relay")}
      </button>
      {keepOne && (
        <p className="system-error" role="alert" data-testid="keep-one">
          {t("systemSettings.keep-one-relay")}
        </p>
      )}
      <Footer>{t(footer)}</Footer>
    </section>
  );
}

function PublishedList({
  title,
  icon,
  list,
  testId,
}: {
  title: string;
  icon: "sliders" | "download";
  list: RelayList;
  testId: string;
}) {
  const t = useT();
  return (
    <details className="system-disclosure" data-testid={testId}>
      <summary>
        <Icon name={icon} size={18} />
        <span className="system-disclosure-title">{title}</span>
        <span className="system-count">{list.relays.length}</span>
      </summary>
      <ul className="system-list">
        {list.relays.length === 0 ? (
          <li className="system-muted">{t("systemSettings.not-published")}</li>
        ) : (
          list.relays.map((relay, index) => <li key={index} className="system-mono system-small">{shownRelay(relay)}</li>)
        )}
      </ul>
    </details>
  );
}

function AddRelaySheet({
  existing,
  onAdd,
  onClose,
}: {
  existing: string[];
  onAdd: (relay: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [url, setUrl] = useState("");
  const addable = canAddRelay(url, existing);
  const add = () => {
    const relay = normalizedRelayUrl(url);
    if (!addable || relay === null) return;
    onAdd(relay);
    onClose();
  };
  return (
    <Sheet title={t("systemSettings.add-relay")} onClose={onClose} data-testid="add-relay-sheet">
      <div className="system-sheet">
        <TextField
          label={t("systemSettings.relay-url")}
          value={url}
          onChange={setUrl}
          placeholder={t("systemSettings.relay-placeholder")}
          helper={t("systemSettings.relay-url-footer")}
          autoCapitalize="none"
          autoCorrect={false}
          enterKeyHint="done"
          onSubmit={add}
          data-autofocus
          data-testid="relay-url"
        />
        <div className="system-sheet-actions">
          <Button emphasis="secondary" data-testid="cancel-relay" onClick={onClose}>
            {t("systemSettings.cancel")}
          </Button>
          <Button disabled={!addable} data-testid="add-relay" onClick={add}>
            {t("systemSettings.add")}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
