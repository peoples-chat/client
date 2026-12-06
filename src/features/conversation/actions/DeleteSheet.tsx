// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (the delete sheet of a message,
// messageDeleteSupportingText)
// The question before a message is deleted, for the conversation and for the media library's viewer.
import { useT } from "../../../i18n";
import { ListRow, Sheet } from "../../../ui";
import { type DeleteCapability, deleteRows } from "./rules";

/**
 * Rows and no paragraph, as 5.2.20 draws it; with one way only, one Delete that says where. Each row closes the sheet before
 * it deletes.
 */
export function DeleteSheet({
  capability,
  onForEveryone,
  onForMe,
  onClose,
}: {
  capability: DeleteCapability;
  onForEveryone: () => void;
  onForMe: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const forMe = () => {
    onClose();
    onForMe();
  };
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
              onForEveryone();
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
