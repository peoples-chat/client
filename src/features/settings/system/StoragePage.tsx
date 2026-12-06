// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/DataAndStorageView.swift (DataAndStorageView,
// AutoDownloadLevelView, SentMediaQualityView) and the Manage Storage destination of SettingsView.swift, with
// whitenoise-mac/whitenoise-mac/Views/Settings/PrivacySecuritySettingsView.swift (LinkPreviewSettingsSection). Layout:
// m-storage (1.8.10): Chats (Link previews, Keep muted chats archived), then Storage (Manage storage, Download media
// automatically, whose page is s-m-download-media's one chooser with White Noise's per-type levels under it); remote
// GIFs and the quality of what is sent follow. The design puts them on one page; White Noise has Data Usage and Manage
// Storage as two, and link previews under Privacy.
import { useCallback, useState } from "react";
import type { MediaAutoDownloadLevels, MediaAutoDownloadType, MediaQuality } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { useLoad } from "../../../backend/hooks";
import { deviceStorage } from "../../../app/session";
import { type MessageKey, type Translate, useLanguage, useT } from "../../../i18n";
import { ListRow, RadioGroup, SectionHeading, Sheet, SwitchRow } from "../../../ui";
import { setKeepMutedArchived, useKeepMutedArchived } from "../../chats/preferences";
import { LinkPreviewSetting } from "../../conversation/previews/LinkPreviewSetting";
import { usePhoneSystem } from "../../lock/phoneSystem";
import { automaticKey, loadsAutomatically } from "../../media/giphy";
import { qualities, sendQuality, setSendQuality } from "../../media/quality";
import { byteLabel } from "../../media/rules";
import type { ChatScope } from "../../chats/useChats";
import { ChatStorage, chatTitle, LargestAttachments, ManageStorage, useStorageModel } from "./ManageStorage";
import {
  computerPresets,
  type DownloadPreset,
  downloadLevels,
  downloadPresets,
  isDefaultLevels,
  mediaTypes,
  presetLevels,
  presetOf,
} from "./rules";
import { Scoped } from "./Scoped";
import { Footer, RetryRow, Subpage } from "./Subpage";
import "./system.css";

type View = null | "downloads" | "manage" | "largest" | { chat: string };

export function StoragePage() {
  return <Scoped>{(scope) => <Storage scope={scope} />}</Scoped>;
}

function Storage({ scope }: { scope: ChatScope }) {
  const t = useT();
  const [view, setView] = useState<View>(null);
  if (view === null) {
    return <DataUsage scopeId={scope.scopeId} onManage={() => setView("manage")} onDownloads={() => setView("downloads")} />;
  }
  if (view === "downloads") {
    return (
      <Subpage title={t("systemSettings.download-media")} onBack={() => setView(null)} data-testid="subpage-downloads">
        <AutoDownload scopeId={scope.scopeId} />
      </Subpage>
    );
  }
  return <Manage scopeId={scope.scopeId} view={view} onView={setView} />;
}

/** Manage storage and its pages share one model, so going back does not read everything again. */
function Manage({ scopeId, view, onView }: { scopeId: string; view: Exclude<View, null | "downloads">; onView: (view: View) => void }) {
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

function DataUsage({
  scopeId,
  onManage,
  onDownloads,
}: {
  scopeId: string;
  onManage: () => void;
  onDownloads: () => void;
}) {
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
      {/* m-storage (1.8.10): Chats, then Storage; Backups waits for P13. */}
      <section aria-label={t("systemSettings.chats")} data-testid="storage-chats">
        <SectionHeading>{t("systemSettings.chats")}</SectionHeading>
        <LinkPreviewSetting />
        <KeepMutedArchived />
      </section>
      <section aria-label={t("systemSettings.storage-heading")}>
        <SectionHeading>{t("systemSettings.storage-heading")}</SectionHeading>
        <ListRow
          icon="database"
          label={t("systemSettings.manage-storage")}
          value={total}
          chevron
          data-testid="manage-storage-row"
          onClick={onManage}
        />
        <DownloadMediaRow scopeId={scopeId} onOpen={onDownloads} />
      </section>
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

/** The levels of every type, and changing them; the last answer is what is shown. */
function useAutoDownload(scopeId: string) {
  const { commands } = useBackend();
  const { state, reload } = useLoad(useCallback(() => unwrap(commands.mediaAutoDownload(scopeId)), [commands, scopeId]));
  const [changed, setChanged] = useState<MediaAutoDownloadLevels | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const levels = changed ?? (state.status === "ready" ? state.data : null);

  async function change(work: () => Promise<MediaAutoDownloadLevels>) {
    setSaving(true);
    setFailed(false);
    try {
      setChanged(await work());
    } catch {
      setFailed(true);
      // Some types may have changed before the refusal: what is shown is read again.
      setChanged(null);
      reload();
    } finally {
      setSaving(false);
    }
  }

  /** Automatic is White Noise's reset; the others set each type in turn. */
  const choose = (preset: DownloadPreset) =>
    change(async () => {
      if (preset === "automatic") return unwrap(commands.resetMediaAutoDownload(scopeId));
      let answer: MediaAutoDownloadLevels | null = null;
      for (const type of mediaTypes) {
        answer = await unwrap(commands.setMediaAutoDownload(scopeId, type, presetLevels[preset][type]));
      }
      return answer ?? presetLevels[preset];
    });

  return { state, reload, levels, failed, saving, change, choose };
}

/** What the levels are called on the row and in the chooser. */
const presetLabel = (levels: MediaAutoDownloadLevels | null, t: Translate) => {
  if (levels === null) return undefined;
  const preset = presetOf(levels);
  return t(preset === null ? "systemSettings.download-custom" : presetKeys[preset]);
};

const presetKeys: Record<DownloadPreset, MessageKey> = {
  automatic: "systemSettings.download-automatic",
  wifi: "systemSettings.download-wifi",
  always: "systemSettings.download-always",
  never: "systemSettings.download-never",
};

/** m-storage's "Download media automatically", with the choice as its value. */
function DownloadMediaRow({ scopeId, onOpen }: { scopeId: string; onOpen: () => void }) {
  const t = useT();
  const { levels } = useAutoDownload(scopeId);
  return (
    <ListRow
      icon="download"
      label={t("systemSettings.download-media")}
      value={presetLabel(levels, t)}
      chevron
      data-testid="download-media-row"
      onClick={onOpen}
    />
  );
}

/** s-m-download-media: the one chooser, and under it White Noise's levels for each type. */
function AutoDownload({ scopeId }: { scopeId: string }) {
  const t = useT();
  const { commands } = useBackend();
  const computer = usePhoneSystem() === null;
  const { state, reload, levels, failed, saving, change, choose } = useAutoDownload(scopeId);
  const [choosing, setChoosing] = useState<MediaAutoDownloadType | null>(null);
  const preset = levels && presetOf(levels);
  // A computer still shows On Wi-Fi while it is the choice, so that the choice is never hidden.
  const offered = computer && preset !== "wifi" ? computerPresets : downloadPresets;

  return (
    <section aria-label={t("systemSettings.auto-download")} data-testid="auto-download">
      {levels !== null && (
        <RadioGroup<DownloadPreset>
          label={t("systemSettings.download-media")}
          value={preset}
          options={offered.map((value) => ({
            value,
            label: t(presetKeys[value]),
            subtitle: value === "automatic" ? t("systemSettings.download-automatic-hint") : undefined,
            "data-testid": `download-preset-${value}`,
          }))}
          disabled={saving}
          onChange={(value) => void choose(value)}
          data-testid="download-presets"
        />
      )}
      <SectionHeading>{t("systemSettings.download-by-type")}</SectionHeading>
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

/** For the device; the chat list applies it (`useArchiveMutedChats`). */
function KeepMutedArchived() {
  const t = useT();
  const on = useKeepMutedArchived();
  return (
    <SwitchRow
      icon="archive"
      label={t("systemSettings.keep-muted-archived")}
      checked={on}
      onChange={setKeepMutedArchived}
      data-testid="keep-muted-archived"
    />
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
