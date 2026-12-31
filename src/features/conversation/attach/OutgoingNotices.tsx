// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerModel.swift (settleRejectedSubmission: a send
// that failed is told, "Send failed") and whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (a notification of a chat
// that is not on screen)
// A message that failed while it was sent behind the screen (#1080), with attachments or without, is told wherever the user is: in the app, and by the
// system when the app is in the background or another chat is open.
import { useEffect, useRef } from "react";
import { useApp, useNavigation } from "../../../app/context";
import { useBackend } from "../../../backend/context";
import { t as translate, userFacingError } from "../../../i18n";
import { toasts } from "../../../ui";
import { titleOf } from "../../chats/preview";
import { type ChatScope, useChatScope } from "../../chats/useChats";
import { outgoingOf } from "./outgoing";

export function OutgoingNotices() {
  const { state } = useChatScope();
  const scope = state.status === "ready" ? state.data : null;
  return scope ? <Notices scope={scope} /> : null;
}

function Notices({ scope: { scopeId, accountIdHex } }: { scope: ChatScope }) {
  const backend = useBackend();
  const { scope: scopes } = useApp();
  const navigation = useNavigation();
  const where = useRef(navigation);
  useEffect(() => {
    where.current = navigation;
  });

  useEffect(() => {
    const store = outgoingOf(backend, scopeId, accountIdHex);
    return store.onFailed((failed) => {
      const row = scopes.rowOf(scopeId, failed.groupIdHex);
      const title = row
        ? translate("attach.outgoing-failed-title", { chat: titleOf(row, translate) })
        : translate("attach.outgoing-failed");
      const body = translate("attach.outgoing-failed-body");
      const error = failed.state.type === "failed" ? failed.state.error : null;
      toasts.error({ title, message: error ? userFacingError(error) : body });
      const { appActive, visibleChat } = where.current;
      const onScreen = appActive && document.visibilityState === "visible" && visibleChat?.groupIdHex === failed.groupIdHex;
      // A computer shows it as it shows messages; a phone and a browser have the notice in the app only.
      if (!onScreen) {
        void backend.commands
          .showDesktopNotification({ identifier: `outgoing-failed:${failed.id}`, title, body })
          .catch(() => undefined);
      }
    });
  }, [backend, scopes, scopeId, accountIdHex]);
  return null;
}
