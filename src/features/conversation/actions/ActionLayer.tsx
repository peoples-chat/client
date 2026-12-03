// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (the sheets and dialogs of a message,
// messageSelectionBar, messageDeleteSupportingText)
// What the actions open, and what stands in the composer's place.
import { type ReactNode, useEffect, useRef } from "react";
import { useT } from "../../../i18n";
import { Button, ConfirmDialog, Dialog, IconButton, Spinner } from "../../../ui";
import { Composer, FailedSendDialog } from "../composer/Composer";
import { isMine } from "../messages/rules";
import type { TimelineRow } from "../timeline/Timeline";
import "./actions.css";
import { EditHistorySheet } from "./EditHistorySheet";
import { InfoSheet } from "./InfoSheet";
import { ReactionsSheet } from "./ReactionsSheet";
import { deleteCopy } from "./rules";
import type { Acting } from "./useActing";

export function ActionLayer({ acting, renderMessage }: { acting: Acting; renderMessage: (row: TimelineRow) => ReactNode }) {
  const { sheet, showSheet, options } = acting;
  const close = () => showSheet(null);
  switch (sheet?.type) {
    case "failed":
      return (
        <FailedSendDialog
          composing={options.composing}
          messageIdHex={sheet.messageIdHex}
          deleteForMe={(id) => void acting.model.deleteForMe(id)}
          onClose={close}
        />
      );
    case "history":
      return <EditHistorySheet acting={acting} messageIdHex={sheet.messageIdHex} editCount={sheet.editCount} onClose={close} />;
    case "reactions":
      return <ReactionsSheet key={sheet.messageIdHex} acting={acting} messageIdHex={sheet.messageIdHex} initialEmoji={sheet.emoji} onClose={close} />;
    case "info":
      return <InfoSheet acting={acting} row={sheet.row} renderMessage={renderMessage} onClose={close} />;
    case "delete":
      return <DeleteDialog acting={acting} messageIdHex={sheet.messageIdHex} onClose={close} />;
    case "deleteSelected":
      return <DeleteSelected acting={acting} onClose={close} />;
    case "emoji":
      return options.emojiPicker?.({
        onPick: (emoji) => {
          close();
          acting.react(sheet.messageIdHex, emoji);
        },
        onClose: close,
      });
    default:
      return null;
  }
}

function DeleteDialog({ acting, messageIdHex, onClose }: { acting: Acting; messageIdHex: string; onClose: () => void }) {
  const t = useT();
  const { model, viewer } = acting;
  const row = acting.open.state.window?.messages.find(({ timeline }) => timeline.messageIdHex === messageIdHex)?.timeline;
  const capability = row && model.capability(row);
  const gone = !capability || !(capability.forMe || capability.forEveryone);
  // It was deleted or went away meanwhile.
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);
  if (!row || gone) return null;
  const copy = {
    chooseScope: "messageActions.delete-choose-scope",
    localOnly: "messageActions.delete-local-only",
    moderation: "messageActions.delete-moderation",
  } as const;
  return (
    <Dialog title={t("messageActions.delete-title")} onClose={onClose} data-testid="delete-message">
      <div className="action-dialog">
        <p className="ui-alert-message">{t(copy[deleteCopy(capability, isMine(row, viewer.ownAccountIdHex))])}</p>
        <div className="ui-alert-actions">
          {capability.forMe && (
            <Button
              size="standard"
              emphasis="danger"
              data-testid="delete-for-me"
              onClick={() => {
                onClose();
                model.deleteForMe(messageIdHex);
              }}
            >
              {t("messageActions.delete-for-me")}
            </Button>
          )}
          {capability.forEveryone && (
            <Button
              size="standard"
              emphasis="danger"
              data-testid="delete-for-everyone"
              onClick={() => {
                onClose();
                void model.deleteForEveryone(messageIdHex);
              }}
            >
              {t("messageActions.delete-for-everyone")}
            </Button>
          )}
          <Button size="standard" emphasis="secondary" data-autofocus data-testid="delete-cancel" onClick={onClose}>
            {t("ui.cancel")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function DeleteSelected({ acting, onClose }: { acting: Acting; onClose: () => void }) {
  const t = useT();
  return (
    <ConfirmDialog
      title={t("messageActions.delete-selected-title", { count: acting.selectedRows.length })}
      action={{ label: t("messageActions.delete"), destructive: true, disabled: !acting.canDeleteSelected }}
      onConfirm={acting.deleteSelected}
      onClose={onClose}
      data-testid="delete-selected-question"
    />
  );
}

/** The composer, or what takes its place while messages are chosen or one is edited. */
export function ActionFooter({ acting, children }: { acting: Acting; children: ReactNode }) {
  if (acting.selected) return <SelectionBar acting={acting} />;
  if (acting.edit) {
    const { key, composing, editing } = acting.edit;
    return <Composer key={key} composing={composing} editing={editing} />;
  }
  return children;
}

function SelectionBar({ acting }: { acting: Acting }) {
  const t = useT();
  const bar = useRef<HTMLElement>(null);
  const count = acting.selectedRows.length;
  // What opened it is gone, and so would the focus be.
  useEffect(() => bar.current?.focus(), []);
  // Wherever the focus is, unless a dialog is open.
  const { endSelection, sheet } = acting;
  useEffect(() => {
    if (sheet !== null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      endSelection();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [endSelection, sheet]);
  return (
    <footer ref={bar} className="action-selection" tabIndex={-1} data-testid="selection-bar">
      <IconButton
        icon="close"
        label={t("ui.close")}
        disabled={acting.deletingSelected}
        data-testid="selection-close"
        onClick={acting.endSelection}
      />
      <p role="status">{t("messageActions.selected", { count })}</p>
      <IconButton
        icon="copy"
        label={t("messageActions.copy-selected")}
        disabled={!acting.canCopySelected || acting.deletingSelected}
        data-testid="selection-copy"
        onClick={acting.copySelected}
      />
      {acting.deletingSelected ? (
        <span className="action-busy">
          <Spinner />
        </span>
      ) : (
        <IconButton
          icon="trash"
          label={t("messageActions.delete-selected")}
          disabled={!acting.canDeleteSelected}
          popup="dialog"
          data-testid="selection-delete"
          onClick={() => acting.showSheet({ type: "deleteSelected" })}
        />
      )}
    </footer>
  );
}
