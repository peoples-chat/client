// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/RelaysView.swift (RelaysView, AddRelaySettingsSheet)
// and RelaysViewModel.swift. Layout: s-m-relays, s-m-relays-warning and s-m-relays-edit (boards 5.4.12 to 5.4.14, the
// revision of m-relays, 1.8.11).
// The account's two relay lists, edited and published one at a time. MDK keeps them and their connections; this page reads,
// follows and asks. The page reads them with each relay's connection; Edit opens the lists to change.
import { useCallback, useEffect, useRef, useState } from "react";
import type { AccountRelayLists, OtherServers, RelayLiveness } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { followSubscription } from "../../../backend/subscription";
import { presentError, useT } from "../../../i18n";
import { Button, IconButton, ListRow, LoadingState, SectionHeading, Sheet, TextField, toasts } from "../../../ui";
import { PaneActions } from "../account/paneActions";
import { Scoped } from "./Scoped";
import {
  canAddRelay,
  mediaUses,
  normalizedRelayUrl,
  type RelayState,
  type RelayTarget,
  rejectionText,
  relayName,
  relayState,
  relayTargets,
  republished,
  serverHost,
  unpublishedCard,
  validatedRelays,
} from "./rules";
import { Footer, RetryRow, Subpage } from "./Subpage";
import "./system.css";

export function RelaysPage() {
  return <Scoped>{({ scopeId }) => <Relays scopeId={scopeId} />}</Scoped>;
}

const relaysOf = (lists: AccountRelayLists, target: RelayTarget) => lists[target].relays;

const heading = { nip65: "systemSettings.profile-relays", inbox: "systemSettings.inbox-relays" } as const;
const hint = { nip65: "systemSettings.profile-relays-hint", inbox: "systemSettings.inbox-relays-hint" } as const;

/** Each relay's connection, as MDK follows them. Until the first answer, and after a failed read, the last one stays. */
function useRelayLiveness(scopeId: string): readonly RelayLiveness[] {
  const backend = useBackend();
  const [liveness, setLiveness] = useState<readonly RelayLiveness[]>([]);
  useEffect(
    () =>
      followSubscription<RelayLiveness[]>(backend, (channel) => backend.commands.openRelayLiveness(scopeId, channel), {
        onSnapshot: setLiveness,
        onUpdate: setLiveness,
      }),
    [backend, scopeId],
  );
  return liveness;
}

function Relays({ scopeId }: { scopeId: string }) {
  const t = useT();
  const { commands } = useBackend();
  const liveness = useRelayLiveness(scopeId);
  const [lists, setLists] = useState<AccountRelayLists | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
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

  /** Publishes lists, one after the other. False when one did not happen; those before it stand. */
  async function save(changes: { target: RelayTarget; relays: () => Promise<string[]> | string[] }[]): Promise<boolean> {
    // One save at a time: another would start from a list that is about to change.
    if (busy.current) return false;
    busy.current = true;
    setSaving(true);
    setKeepOne(null);
    let failed = false;
    try {
      for (const { target, relays } of changes) {
        const locally = [...new Set((await relays()).map(normalizedRelayUrl).filter((relay) => relay !== null))];
        if (locally.length === 0) {
          if (current.current) setKeepOne(target);
          return false;
        }
        const classifications = await unwrap(commands.classifyRelayEndpoints(locally));
        const checked = validatedRelays(locally, classifications);
        if ("rejection" in checked) throw new Rejected(rejectionText(checked.rejection, t));
        const set = target === "nip65" ? commands.setAccountNip65Relays : commands.setAccountInboxRelays;
        const saved = await unwrap(set(scopeId, checked.relays));
        if (!current.current) return false;
        setLists(saved);
      }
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

  const change = (target: RelayTarget, relays: string[]) => void save([{ target, relays: () => relays }]);

  /** Publishes the lists that are missing again, with what they have, or the recommended relays when they have none. */
  function publishAgain(missing: readonly RelayTarget[], known: AccountRelayLists) {
    // Asked once, and only when a list has none.
    let recommended: Promise<Record<RelayTarget, string[]>> | null = null;
    const defaults = () => (recommended ??= unwrap(commands.defaultRelayLists()));
    void save(
      relayTargets
        .filter((target) => missing.includes(target))
        .map((target) => {
          const relays = relaysOf(known, target);
          return { target, relays: async () => republished(relays, relays.length > 0 ? [] : (await defaults())[target]) };
        }),
    );
  }

  if (lists === null) {
    return loadError === null ? (
      <LoadingState label={t("systemSettings.loading-relays")} />
    ) : (
      <>
        <SectionHeading>{t("systemSettings.profile-relays")}</SectionHeading>
        <RetryRow message={t("systemSettings.could-not-load")} label={t("systemSettings.retry")} onRetry={reload} />
      </>
    );
  }

  const status = saving && (
    <p className="ui-visually-hidden" role="status">
      {t("systemSettings.saving")}
    </p>
  );

  if (editing) {
    return (
      <Subpage
        title={t("systemSettings.edit-relays")}
        onBack={() => setEditing(false)}
        action={
          <Button size="compact" emphasis="text" data-testid="relays-done" onClick={() => setEditing(false)}>
            {t("systemSettings.done")}
          </Button>
        }
        data-testid="relays-edit"
      >
        <div className="system-page" aria-busy={saving}>
          {relayTargets.map((target) => (
            <EditableSection
              key={target}
              target={target}
              relays={relaysOf(lists, target)}
              saving={saving}
              keepOne={keepOne === target}
              onRemove={(relay) => change(target, relaysOf(lists, target).filter((one) => one !== relay))}
              onAdd={() => setAdding(target)}
            />
          ))}
          <Footer>{t("systemSettings.keep-one-in-each")}</Footer>
          {status}
          {adding !== null && (
            <AddRelaySheet
              existing={relaysOf(lists, adding)}
              onClose={() => setAdding(null)}
              onAdd={(relay) => change(adding, [...relaysOf(lists, adding), relay])}
            />
          )}
        </div>
      </Subpage>
    );
  }

  const card = lists.complete ? null : unpublishedCard(lists.missing);
  return (
    <div className="system-page" data-testid="relays" aria-busy={saving}>
      <PaneActions>
        <Button size="compact" emphasis="text" data-testid="relays-edit-button" onClick={() => setEditing(true)}>
          {t("systemSettings.edit")}
        </Button>
      </PaneActions>
      <p className="system-intro">{t("systemSettings.relays-intro")}</p>
      {card !== null && (
        <div className="relays-card" role="alert" data-testid="relays-unpublished">
          <div>
            <p className="relays-card-title">{t(`systemSettings.unpublished-${card}`)}</p>
            <p>{t(`systemSettings.unpublished-${card}-text`)}</p>
          </div>
          <Button
            size="compact"
            loading={saving}
            data-testid="relays-publish-again"
            onClick={() => publishAgain(lists.missing, lists)}
          >
            {t("systemSettings.publish-again")}
          </Button>
        </div>
      )}
      {keepOne !== null && (
        <p className="system-error" role="alert" data-testid="keep-one">
          {t("systemSettings.keep-one-relay")}
        </p>
      )}
      {relayTargets.map((target) => (
        <section key={target} aria-label={t(heading[target])} data-testid={`relays-${target}`}>
          <SectionHeading>{t(heading[target])}</SectionHeading>
          <p className="system-hint">{t(hint[target])}</p>
          {relaysOf(lists, target).length === 0 ? (
            <p className="system-none" data-testid="relays-none">
              {t("systemSettings.none-published")}
            </p>
          ) : (
            <ul className="system-relays">
              {relaysOf(lists, target).map((relay, index) => (
                // Two addresses can read the same once shown, so their place tells them apart.
                <li key={index}>
                  <ListRow
                    icon="globe"
                    label={<span className="system-relay-name">{relayName(relay)}</span>}
                    subtitle={<StateLine state={relayState(relay, liveness)} />}
                    data-testid="relay-row"
                  />
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
      <OtherServersSection />
      {status}
    </div>
  );
}

class Rejected extends Error {}

/** The media servers and the push server of this build (m-relays "Other servers", #1057). Read only: no row opens. */
function OtherServersSection() {
  const t = useT();
  const { commands } = useBackend();
  const [servers, setServers] = useState<OtherServers | null>(null);
  useEffect(() => {
    let current = true;
    // They are the build's and do not change; when they cannot be read, the section is left out.
    commands.otherServers().then(
      (read) => current && setServers(read),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [commands]);
  if (servers === null || (servers.media.length === 0 && servers.push === null)) return null;
  return (
    <section aria-label={t("systemSettings.other-servers")} data-testid="other-servers">
      <SectionHeading>{t("systemSettings.other-servers")}</SectionHeading>
      <p className="system-hint">{t("systemSettings.other-servers-hint")}</p>
      <ul className="system-relays">
        {servers.media.map((server) => (
          <li key={server.url}>
            <ListRow
              icon="picture"
              label={t("systemSettings.media-server")}
              subtitle={mediaUses(server)
                .map((use) => t(use))
                .join(" · ")}
              value={serverHost(server.url)}
              data-testid="media-server"
            />
          </li>
        ))}
        {servers.push !== null && (
          <li>
            <ListRow
              icon="bell"
              label={t("systemSettings.push-server")}
              subtitle={t("systemSettings.push-server-hint")}
              value={serverHost(servers.push.relay)}
              data-testid="push-server"
            />
          </li>
        )}
      </ul>
    </section>
  );
}

function StateLine({ state }: { state: RelayState }) {
  const t = useT();
  if (state === null) return null;
  const text = {
    connected: "systemSettings.relay-connected",
    unreachable: "systemSettings.relay-unreachable",
    connecting: "systemSettings.relay-connecting",
  } as const;
  return (
    <span className={state === "unreachable" ? "system-danger-text" : undefined} data-testid={`relay-${state}`}>
      {t(text[state])}
    </span>
  );
}

function EditableSection({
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
  return (
    <section aria-label={t(heading[target])} data-testid={`relays-${target}`}>
      <SectionHeading>{t(heading[target])}</SectionHeading>
      <p className="system-hint">{t(hint[target])}</p>
      <ul className="system-relays">
        {relays.map((relay, index) => {
          const name = relayName(relay);
          return (
            <li key={index}>
              <ListRow
                icon="globe"
                label={<span className="system-relay-name">{name}</span>}
                trailing={
                  <IconButton
                    icon="trash"
                    emphasis="danger-text"
                    label={t("systemSettings.remove-relay", { relay: name })}
                    disabled={saving}
                    data-testid="remove-relay"
                    onClick={() => onRemove(relay)}
                  />
                }
                data-testid="relay-row"
              />
            </li>
          );
        })}
      </ul>
      <ListRow
        icon="plus"
        iconTone="accent"
        label={t("systemSettings.add-a-relay")}
        disabled={saving}
        data-testid={`add-relay-${target}`}
        onClick={onAdd}
      />
      {keepOne && (
        <p className="system-error" role="alert" data-testid="keep-one">
          {t("systemSettings.keep-one-relay")}
        </p>
      )}
    </section>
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
