// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/DataAndStorageView.swift (DataAndStorageView,
// AutoDownloadLevelView, SentMediaQualityView) and the Manage Storage destination of SettingsView.swift. Layout: m-storage
// Manage storage, what downloads by itself, remote GIFs, and the quality of what is sent. The design puts them on one page; White Noise has Data Usage and
// Manage Storage as two.
import { useCallback, useState } from "react";
import type { MediaAutoDownloadLevels, MediaAutoDownloadType, MediaQuality } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { useLoad } from "../../../backend/hooks";
import { deviceStorage } from "../../../app/session";
import { useLanguage, useT } from "../../../i18n";
import { ListRow, RadioGroup, SectionHeading, Sheet, SwitchRow } from "../../../ui";
import { automaticKey, loadsAutomatically } from "../../media/giphy";
import { qualities, sendQuality, setSendQuality } from "../../media/quality";
import { byteLabel } from "../../media/rules";
import type { ChatScope } from "../../chats/useChats";
import { ChatStorage, chatTitle, LargestAttachments, ManageStorage, useStorageModel } from "./ManageStorage";
import { downloadLevels, isDefaultLevels, mediaTypes } from "./rules";
import { Scoped } from "./Scoped";
import { Footer, RetryRow, Subpage } from "./Subpage";
import "./system.css";

type View = null | "manage" | "largest" | { chat: string };

export function StoragePage() {
  return <Scoped>{(scope) => <Storage scope={scope} />}</Scoped>;
}

function Storage({ scope }: { scope: ChatScope }) {
  const [view, setView] = useState<View>(null);
  if (view === null) return <DataUsage scopeId={scope.scopeId} onManage={() => setView("manage")} />;
  return <Manage scopeId={scope.scopeId} view={view} onView={setView} />;
}

/** Manage storage and its pages share one model, so going back does not read everything again. */
function Manage({ scopeId, view, onView }: { scopeId: string; view: Exclude<View, null>; onView: (view: View) => void }) {
  const t = useT();
  const { model, state } = useStorageModel(scopeId);
  if (view === "largest") {
    return (
      <Subpage title={t("systemSettings.largest-attachments")} onBack={() => onView("manage")} data-testid="subpage-largest">
        <LargestAttachments model={model} state={state} />
      </Subpage>
    );
  }
  if (view !== "manage") {
    return (
      <Subpage title={chatTitle(state, view.chat, t)} onBack={() => onView("manage")} data-testid="subpage-chat">
        <ChatStorage model={model} state={state} groupIdHex={view.chat} />
      </Subpage>
    );
  }
  return (
    <Subpage title={t("systemSettings.manage-storage")} onBack={() => onView(null)} data-testid="subpage-manage">
      <ManageStorage
        model={model}
        state={state}
        onLargest={() => onView("largest")}
        onChat={(groupIdHex) => onView({ chat: groupIdHex })}
      />
    </Subpage>
  );
}

function DataUsage({ scopeId, onManage }: { scopeId: string; onManage: () => void }) {
  const t = useT();
  const { locale } = useLanguage();
  const { commands } = useBackend();
  const usage = useLoad(useCallback(() => unwrap(commands.attachmentStorageUsage(scopeId)), [commands, scopeId]));
  // The files, the database with what is still inside it, and the pictures: what Manage Storage lists, added up.
  const total =
    usage.state.status === "ready"
      ? byteLabel(usage.state.data.mediaBytes + usage.state.data.databaseBytes + usage.state.data.cacheBytes, locale)
      : undefined;
  return (
    <div className="system-page" data-testid="storage">
      <ListRow
        icon="database"
        label={t("systemSettings.manage-storage")}
        value={total}
        chevron
        data-testid="manage-storage-row"
        onClick={onManage}
      />
      <AutoDownload scopeId={scopeId} />
      <RemoteGifs />
      <SentMedia />
    </div>
  );
}

/** For the device, as the attachments and voice notes read it when they are prepared (`MediaQualityStore`). */
function SentMedia() {
  const t = useT();
  const [quality, setQuality] = useState(() => sendQuality());
  const [choosing, setChoosing] = useState(false);
  const choose = (next: MediaQuality) => {
    setSendQuality(next);
    // Saved at once; the list stays open so its tick confirms the change, as White Noise's does.
    setQuality(sendQuality());
  };
  return (
    <section aria-label={t("systemSettings.sent-media")} data-testid="sent-media">
      <SectionHeading>{t("systemSettings.sent-media")}</SectionHeading>
      <ListRow
        icon="picture"
        label={t("systemSettings.sent-media-quality")}
        value={t(`systemSettings.quality-${quality}`)}
        chevron
        data-testid="sent-media-quality"
        onClick={() => setChoosing(true)}
      />
      <Footer>{t("systemSettings.sent-media-footer")}</Footer>
      {choosing && (
        <Sheet title={t("systemSettings.sent-media-quality")} onClose={() => setChoosing(false)} data-testid="sent-media-qualities">
          <SectionHeading>{t("systemSettings.sent-media-choices")}</SectionHeading>
          <RadioGroup
            label={t("systemSettings.sent-media-choices")}
            value={quality}
            options={qualities.map((value) => ({
              value,
              label: t(`systemSettings.quality-${value}`),
              subtitle: t(`systemSettings.quality-${value}-hint`),
            }))}
            onChange={choose}
          />
          <Footer>{t("systemSettings.quality-footer")}</Footer>
        </Sheet>
      )}
    </section>
  );
}

const typeIcon = { image: "picture", audio: "mic", video: "video", document: "file" } as const;

function AutoDownload({ scopeId }: { scopeId: string }) {
  const t = useT();
  const { commands } = useBackend();
  const { state, reload } = useLoad(useCallback(() => unwrap(commands.mediaAutoDownload(scopeId)), [commands, scopeId]));
  const [changed, setChanged] = useState<MediaAutoDownloadLevels | null>(null);
  const [failed, setFailed] = useState(false);
  const [choosing, setChoosing] = useState<MediaAutoDownloadType | null>(null);
  const [saving, setSaving] = useState(false);
  const levels = changed ?? (state.status === "ready" ? state.data : null);

  async function change(work: () => Promise<MediaAutoDownloadLevels>) {
    setSaving(true);
    setFailed(false);
    try {
      setChanged(await work());
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-label={t("systemSettings.auto-download")} data-testid="auto-download">
      <SectionHeading>{t("systemSettings.auto-download")}</SectionHeading>
      {state.status === "failed" && levels === null ? (
        <RetryRow message={t("systemSettings.could-not-load")} label={t("systemSettings.retry")} onRetry={reload} />
      ) : (
        mediaTypes.map((type) => (
          <ListRow
            key={type}
            icon={typeIcon[type]}
            label={t(`systemSettings.type-${type}`)}
            value={levels ? t(`systemSettings.level-${levels[type]}`) : undefined}
            chevron
            disabled={levels === null || saving}
            data-testid={`auto-download-${type}`}
            onClick={() => setChoosing(type)}
          />
        ))
      )}
      {levels !== null && !isDefaultLevels(levels) && (
        <ListRow
          label={t("systemSettings.reset-auto-download")}
          disabled={saving}
          data-testid="reset-auto-download"
          onClick={() => void change(() => unwrap(commands.resetMediaAutoDownload(scopeId)))}
        />
      )}
      {failed && (
        <p className="system-error" role="alert">
          {t("systemSettings.auto-download-failed")}
        </p>
      )}
      <Footer>{t("systemSettings.auto-download-footer")}</Footer>
      {choosing !== null && levels !== null && (
        <Sheet
          title={t(`systemSettings.type-${choosing}`)}
          onClose={() => setChoosing(null)}
          data-testid="auto-download-levels"
        >
          <RadioGroup
            label={t(`systemSettings.type-${choosing}`)}
            value={levels[choosing]}
            options={downloadLevels.map((value) => ({ value, label: t(`systemSettings.level-${value}`) }))}
            disabled={saving}
            onChange={(level) => void change(() => unwrap(commands.setMediaAutoDownload(scopeId, choosing, level)))}
          />
          <Footer>{t(`systemSettings.level-hint-${choosing}`)}</Footer>
        </Sheet>
      )}
    </section>
  );
}

/** For the device, as the GIFs read it (`loadsAutomatically`). */
function RemoteGifs() {
  const t = useT();
  const [loads, setLoads] = useState(() => loadsAutomatically());
  const set = (enabled: boolean) => {
    const storage = deviceStorage();
    storage.setItem(automaticKey, enabled ? "true" : "false");
    // What is shown is what is stored: a device that keeps nothing keeps it off.
    setLoads(loadsAutomatically(storage));
  };
  return (
    <section aria-label={t("systemSettings.remote-media")}>
      <SectionHeading>{t("systemSettings.remote-media")}</SectionHeading>
      <SwitchRow
        icon="picture"
        label={t("systemSettings.remote-gifs")}
        checked={loads}
        onChange={set}
        data-testid="remote-gifs"
      />
      <Footer>{t("systemSettings.remote-gifs-footer")}</Footer>
    </section>
  );
}
