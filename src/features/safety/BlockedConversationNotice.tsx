// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/BlockedConversationNotice.swift and
// ConversationView.swift (composerArea: blockedPeerNpub, unblockConversationPeer)
// In the composer's place of a chat with somebody the account blocked: why nothing can be sent, and the way back.
import { useApp } from "../../app/context";
import { useT } from "../../i18n";
import { Button, Icon } from "../../ui";
import type { BlockList, BlockListState } from "./blockList";
import "./safety.css";

export function BlockedConversationNotice({
  peerId,
  list,
  state,
}: {
  /** The other person of a chat of two. */
  peerId: string;
  list: BlockList;
  state: BlockListState;
}) {
  const t = useT();
  const { navigation } = useApp();
  return (
    <footer className="blocked-conversation" data-testid="blocked-conversation">
      <p role="status">
        <Icon name="block" size={18} />
        <span>{t("safety.blocked-conversation")}</span>
      </p>
      <div className="blocked-conversation-buttons">
        <Button emphasis="secondary" data-testid="blocked-view-profile" onClick={() => navigation.presentProfile(peerId)}>
          {t("safety.view-profile")}
        </Button>
        <Button
          loading={state.saving !== null}
          disabled={!list.canMutate(peerId)}
          data-testid="blocked-unblock"
          onClick={() => void list.change(false, peerId)}
        >
          {t("safety.unblock")}
        </Button>
      </div>
    </footer>
  );
}
