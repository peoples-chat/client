// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (the sheets and dialogs of a message,
// messageSelectionBar, messageDeleteSupportingText, the forward sheets)
// What the actions open, and what stands in the composer's place.
import { type ReactNode, useEffect, useRef } from "react";
import { useT } from "../../../i18n";
import { ConfirmDialog, IconButton, ListRow, Sheet, Spinner } from "../../../ui";
import { Composer, FailedSendDialog } from "../composer/Composer";
import { ForwardSheet } from "../forward/ForwardSheet";
import type { TimelineRow } from "../timeline/Timeline";
import "./actions.css";
import { EditHistorySheet } from "./EditHistorySheet";
import { InfoSheet } from "./InfoSheet";
import { ReactionsSheet } from "./ReactionsSheet";
import { deleteRows } from "./rules";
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
    case "forward":
      return <ForwardSheet scopeId={options.scopeId} groupIdHex={options.groupIdHex} rows={sheet.rows} onClose={close} />;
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
  const { model } = acting;
  const row = acting.open.state.window?.messages.find(({ timeline }) => timeline.messageIdHex === messageIdHex)?.timeline;
  const capability = row && model.capability(row);
  const gone = !capability || !(capability.forMe || capability.forEveryone);
  // It was deleted or went away meanwhile.
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);
  if (!row || gone) return null;
  const forMe = () => {
    onClose();
    model.deleteForMe(messageIdHex);
  };
  // Rows and no paragraph, as 5.2.20 draws it; with one way only, one Delete that says where.
  return (
    <Sheet title={t("messageActions.delete-title")} onClose={onClose} data-testid="delete-message">
      {deleteRows(capability) === "both" ? (
        <>
          <ListRow
            icon="trash"
            danger
            label={t("messageActions.delete-for-everyone")}
            data-testid="delete-for-everyone"
            onClick={() => {
              onClose();
              void model.deleteForEveryone(messageIdHex);
            }}
          />
          <ListRow icon="trash" danger label={t("messageActions.delete-for-me")} data-testid="delete-for-me" onClick={forMe} />
        </>
      ) : (
        <ListRow
          icon="trash"
          danger
          label={t("messageActions.delete")}
          subtitle={t("messageActions.delete-this-device")}
          data-testid="delete-for-me"
          onClick={forMe}
        />
      )}
      <ListRow label={t("ui.cancel")} data-testid="delete-cancel" onClick={onClose} />
    </Sheet>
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
      <IconButton
        icon="forward"
        label={t("forward.forward-selected")}
        disabled={!acting.canForwardSelected || acting.deletingSelected}
        popup="dialog"
        data-testid="selection-forward"
        onClick={acting.forwardSelected}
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
