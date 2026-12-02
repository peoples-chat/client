// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/ChatNotificationsView.swift (the picker, its footer,
// the error with Retry, the reload when a mute for a while ends), GroupDetailsViewModel.swift (notifyModeSummary,
// loadMuteState, setNotifyMode, "Couldn't update notifications"), GroupDetailsView.swift (the "Notifications" row of the
// settings section) and Chats/ChatMuteAction.swift (MutedChatMentionsCopy.chatNotificationsFooter)
// One chat's notifications on this device: every message, only mentions, or nothing. A row that shows the mode, and the
// sheet that changes it. The back end keeps the mode where the notifications read it (`chatNotifyMode`).
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatNotifyMode, ChatNotifyState } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { t as translate, useT } from "../../i18n";
import { Button, Icon, ListRow, RadioGroup, Sheet, toasts } from "../../ui";
import { notifyErrorMessage } from "./text";
import "./notifications.css";

export const chatNotifyModes: ChatNotifyMode[] = ["all", "mentionsOnly", "nothing"];

/** A timer longer than this fires at once in browsers: a mute that ends later is read again when the screen is. */
const longestTimer = 2_147_483_647;

/**
 * The chat's mode, read again when `revision` changes (the chat's row: a mute from the list) and when a mute for a while
 * ends. `error` is set while it could not be read; then nothing can be chosen.
 */
export function useChatNotifyMode(scopeId: string, groupIdHex: string, revision?: unknown) {
  const { commands } = useBackend();
  const [state, setState] = useState<ChatNotifyState | null>(null);
  const [failed, setFailed] = useState(false);
  const [mentionsBreakThroughMute, setMentions] = useState(true);
  const [saving, setSaving] = useState(false);
  const current = useRef(true);
  useEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
    };
  }, []);

  const reload = useCallback(async () => {
    const [answer, preferences] = await Promise.all([
      commands.chatNotifyMode(scopeId, groupIdHex).catch((error: unknown) => ({ status: "error" as const, error })),
      commands.notificationPreferences().catch(() => null),
    ]);
    if (!current.current) return;
    if (preferences?.status === "ok") setMentions(preferences.data.mentionsBreakThroughMute);
    if (answer.status === "ok") {
      setState(answer.data);
      setFailed(false);
    } else {
      setState(null);
      setFailed(true);
    }
  }, [commands, scopeId, groupIdHex]);

  useEffect(() => {
    void reload();
  }, [reload, revision]);

  // A mute for a while ends by itself: the chat is back to the mode it had.
  const until = state?.mutedUntilMs ?? null;
  useEffect(() => {
    if (until === null) return;
    const wait = Math.max(0, Number(until) - Date.now());
    if (wait > longestTimer) return;
    const timer = setTimeout(() => void reload(), wait);
    return () => clearTimeout(timer);
  }, [until, reload]);

  const choose = useCallback(
    async (mode: ChatNotifyMode) => {
      if (saving || state === null) return;
      setSaving(true);
      const answer = await commands
        .setChatNotifyMode(scopeId, groupIdHex, mode)
        .catch((error: unknown) => ({ status: "error" as const, error }));
      if (!current.current) return;
      setSaving(false);
      if (answer.status === "ok") {
        setState(answer.data);
      } else {
        toasts.error({ title: translate("notifications.chat-could-not-update"), message: notifyErrorMessage(answer.error) });
      }
    },
    [commands, scopeId, groupIdHex, saving, state],
  );

  return { state, failed, saving, mentionsBreakThroughMute, reload, choose };
}

export type ChatNotifyModel = ReturnType<typeof useChatNotifyMode>;

/** The row of a chat's details: "Notifications", and On, Mentions or Muted. Opens the sheet. */
export function ChatNotificationsRow({
  scopeId,
  groupIdHex,
  revision,
  disabled,
}: {
  scopeId: string;
  groupIdHex: string;
  /** Changes when the chat's mute may have changed elsewhere. */
  revision?: unknown;
  disabled?: boolean;
}) {
  const t = useT();
  const model = useChatNotifyMode(scopeId, groupIdHex, revision);
  const [open, setOpen] = useState(false);
  const summary = model.state === null ? "unavailable" : model.state.mode;
  return (
    <>
      <ListRow
        icon="bell"
        label={t("notifications.chat-title")}
        value={t(`notifications.chat-summary-${summary}`)}
        chevron
        disabled={disabled}
        onClick={() => {
          setOpen(true);
          void model.reload();
        }}
        data-testid="chat-notifications"
      />
      {open && <ChatNotificationsSheet model={model} onClose={() => setOpen(false)} />}
    </>
  );
}

export function ChatNotificationsSheet({ model, onClose }: { model: ChatNotifyModel; onClose: () => void }) {
  const t = useT();
  const { state, failed, saving, mentionsBreakThroughMute } = model;
  return (
    <Sheet title={t("notifications.chat-title")} onClose={onClose} data-testid="chat-notifications-sheet">
      <div className="chat-notifications" aria-busy={saving}>
        {failed && (
          <div className="chat-notifications-error" role="alert" data-testid="chat-notifications-error">
            <p>
              <Icon name="info" size={16} />
              {t("notifications.chat-could-not-load")}
            </p>
            <Button emphasis="secondary" size="compact" onClick={() => void model.reload()} data-testid="chat-notifications-retry">
              {t("notifications.chat-retry")}
            </Button>
          </div>
        )}
        <RadioGroup<ChatNotifyMode>
          label={t("notifications.chat-notify-about")}
          value={state?.mode ?? null}
          disabled={state === null || saving}
          options={chatNotifyModes.map((mode) => ({ value: mode, label: t(`notifications.chat-mode-${mode}`) }))}
          onChange={(mode) => void model.choose(mode)}
          data-testid="chat-notify-mode"
        />
        <p className="chat-notifications-footer" data-testid="chat-notifications-footer">
          {t(mentionsBreakThroughMute ? "notifications.chat-footer-mentions" : "notifications.chat-footer")}
        </p>
      </div>
    </Sheet>
  );
}
