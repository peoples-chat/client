// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/KeyPackagesView.swift, KeyPackagesViewModel.swift and
// KeyPackagesPresentation.swift. No design: it is the component set's rows.
// This device's key package, the others the relays have, and every publication. Publishing a new one and deleting another
// go through MDK; the keys never leave it.
import { useCallback, useEffect, useRef, useState } from "react";
import type { AccountKeyPackage, AccountKeyPackageRelayEvent } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { presentError, useLanguage, useT, userFacingError } from "../../../i18n";
import { Button, SectionHeading, Spinner, toasts } from "../../../ui";
import { byteLabel } from "../../media/rules";
import { keyPackagesShown, relativeText, relayTime, shortHex, shownRelays } from "./rules";
import { Footer, RetryRow } from "./Subpage";

interface Loaded {
  inventory: AccountKeyPackage[];
  history: AccountKeyPackageRelayEvent[];
  historyError: unknown;
}

export function KeyPackages({ scopeId }: { scopeId: string }) {
  const t = useT();
  const { commands } = useBackend();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [publishing, setPublishing] = useState(false);
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(new Set());
  // Overlapping reads: only the newest one is shown.
  const ticket = useRef(0);

  const reload = useCallback(
    async (refresh: boolean) => {
      ticket.current += 1;
      const mine = ticket.current;
      const isCurrent = () => ticket.current === mine;
      setLoading(true);
      setLoadError(null);
      try {
        const local = await unwrap(commands.localAccountKeyPackages(scopeId));
        if (!isCurrent()) return;
        setLoaded((before) => ({ history: [], historyError: null, ...before, inventory: local }));
        const inventory = refresh ? await unwrap(commands.refreshAccountKeyPackages(scopeId)) : local;
        if (!isCurrent()) return;
        let history: AccountKeyPackageRelayEvent[] = [];
        let historyError: unknown = null;
        try {
          history = await unwrap(commands.accountKeyPackageRelayEvents(scopeId));
        } catch (error) {
          historyError = error;
        }
        if (!isCurrent()) return;
        setLoaded({ inventory, history, historyError });
      } catch (error) {
        if (isCurrent()) setLoadError(error);
      } finally {
        if (isCurrent()) setLoading(false);
      }
    },
    [commands, scopeId],
  );

  useEffect(() => {
    void reload(false);
    return () => {
      ticket.current += 1;
    };
  }, [reload]);

  async function publishNew() {
    if (publishing || deleting.size > 0) return;
    setPublishing(true);
    try {
      await unwrap(commands.rotateKeyPackage(scopeId));
      toasts.success({ title: t("systemSettings.key-package-published") });
      await reload(true);
    } catch (error) {
      toasts.error(presentError(t("systemSettings.publish-failed"), error));
    } finally {
      setPublishing(false);
    }
  }

  async function remove(one: AccountKeyPackage) {
    const id = one.keyPackageEventId;
    if (publishing || deleting.has(id)) return;
    setDeleting((now) => new Set([...now, id]));
    try {
      await unwrap(commands.deleteAccountKeyPackage(scopeId, id, one.sourceRelays));
      toasts.success({ title: t("systemSettings.key-package-deleted") });
      await reload(true);
    } catch (error) {
      toasts.error(presentError(t("systemSettings.delete-failed"), error));
    } finally {
      setDeleting((now) => new Set([...now].filter((other) => other !== id)));
    }
  }

  const shown = loaded && keyPackagesShown(loaded.inventory);
  return (
    <div className="system-page" data-testid="key-packages" aria-busy={loading}>
      <div className="system-heading-row">
        <SectionHeading>{t("systemSettings.current-key-package")}</SectionHeading>
        {loading && loaded !== null ? (
          <Spinner size={18} />
        ) : (
          <button
            type="button"
            className="system-text-button"
            disabled={loading}
            data-testid="refresh-key-packages"
            onClick={() => void reload(true)}
          >
            {t("systemSettings.refresh")}
          </button>
        )}
      </div>
      {loading && loaded === null ? (
        <p className="system-status" role="status">
          <Spinner size={18} />
          {t("systemSettings.loading-key-packages")}
        </p>
      ) : loadError !== null ? (
        <RetryRow
          message={t("systemSettings.could-not-load")}
          label={t("systemSettings.retry")}
          onRetry={() => void reload(false)}
        />
      ) : shown?.current ? (
        <div className="system-item" data-testid="current-key-package">
          <PackageDetails identifier={shown.current.identifier} at={shown.current.publishedAt} bytes={shown.current.bytes} />
        </div>
      ) : (
        <p className="system-empty" data-testid="no-current-key-package">
          {t("systemSettings.no-current-key-package")}
        </p>
      )}

      <div className="system-actions">
        <Button
          emphasis="secondary"
          icon="plus"
          loading={publishing}
          disabled={publishing || deleting.size > 0}
          data-testid="publish-key-package"
          onClick={() => void publishNew()}
        >
          {publishing ? t("systemSettings.publishing") : t("systemSettings.publish-new")}
        </Button>
      </div>
      <Footer>{t("systemSettings.publish-footer")}</Footer>

      {loadError === null && shown && shown.others.length > 0 && (
        <section aria-label={t("systemSettings.other-key-packages")}>
          <SectionHeading>{t("systemSettings.other-key-packages")}</SectionHeading>
          <ul className="system-list">
            {shown.others.map((one) => {
              const isDeleting = deleting.has(one.keyPackageEventId);
              return (
                <li
                  key={one.keyPackageEventId}
                  className={isDeleting ? "system-item system-item-busy" : "system-item"}
                  data-testid="other-key-package"
                >
                  <div className="system-item-text">
                    <PackageDetails identifier={one.keyPackageEventId} at={one.publishedAt} bytes={one.keyPackageBytes} />
                    <span className="system-small system-muted">{t(`systemSettings.state-${one.localState}`)}</span>
                    {one.sourceRelays.length > 0 && (
                      <span className="system-mono system-small system-muted system-clamp">
                        {shownRelays(one.sourceRelays)}
                      </span>
                    )}
                  </div>
                  <Button
                    size="compact"
                    emphasis="danger-text"
                    loading={isDeleting}
                    disabled={isDeleting || publishing}
                    data-testid="delete-key-package"
                    onClick={() => void remove(one)}
                  >
                    <span aria-hidden="true">{t("systemSettings.delete")}</span>
                    <span className="ui-visually-hidden">
                      {t("systemSettings.delete-key-package", { id: shortHex(one.keyPackageEventId) })}
                    </span>
                  </Button>
                </li>
              );
            })}
          </ul>
          <Footer>{t("systemSettings.other-key-packages-footer")}</Footer>
        </section>
      )}

      <section aria-label={t("systemSettings.relay-history")}>
        <SectionHeading>{t("systemSettings.relay-history")}</SectionHeading>
        {loaded?.historyError ? (
          <p className="system-empty" data-testid="history-error">
            {userFacingError(loaded.historyError)}
          </p>
        ) : (
          <ul className="system-list">
            {(loaded?.history ?? []).map((event) => (
              <li key={event.keyPackageEventId} className="system-item" data-testid="history-event">
                <div className="system-item-text">
                  <span className="system-small system-muted">
                    {t(event.isCurrent ? "systemSettings.current" : "systemSettings.superseded")}
                  </span>
                  <PackageDetails identifier={event.keyPackageEventId} at={event.createdAt} bytes={event.keyPackageBytes} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function PackageDetails({ identifier, at, bytes }: { identifier: string; at: number | null; bytes: number | null }) {
  const t = useT();
  const { locale } = useLanguage();
  const date = at === null ? null : relayTime(at);
  const details = [
    ...(date ? [t("systemSettings.published", { when: relativeText(date, new Date(), locale) })] : []),
    ...(bytes !== null && bytes > 0 ? [byteLabel(bytes, locale)] : []),
  ];
  return (
    <span className="system-package">
      <span className="system-mono">{shortHex(identifier)}</span>
      {details.length > 0 && <span className="system-small system-muted">{details.join(" · ")}</span>}
    </span>
  );
}
