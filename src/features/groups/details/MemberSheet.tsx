// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/GroupDetailsView.swift (membersSection's swipeActions
// and the member's profile they lead to) and GroupManagementPresentation.swift (memberActions), with the Message of
// whitenoise-ios/whitenoise-ios/Profile/ProfileContentView.swift, drawn as the revised board 5.3.20 (5.3.t) in the sheet
// of m-chat-actions
// What can be done with one member of a group: the sheet a tap on their row opens, in place of a "…" menu per row.
import { useApp } from "../../../app/context";
import type { GroupMemberDetails } from "../../../backend/backend";
import { type MessageKey, useT } from "../../../i18n";
import { type IconName, ListRow, Sheet, Spinner } from "../../../ui";
import { ConversationChooser, PromptCard } from "../../people/NewChat";
import { noDistinction } from "../../people/identity";
import { useDirectChat } from "../../people/useDirectChat";
import { useBlockList } from "../../safety/blockList";
import type { MemberAction } from "./rules";

/** The sheet's own words (5.3.20); stepping down has its own row in the Group admin section. */
const looks: Record<Exclude<MemberAction, "selfDemote">, { label: MessageKey; icon: IconName; danger?: boolean }> = {
  promote: { label: "groupDetails.make-admin", icon: "shield-check" },
  demote: { label: "groupDetails.remove-admin", icon: "shield" },
  remove: { label: "groupDetails.remove-from-group", icon: "close", danger: true },
};

export function MemberSheet({
  scopeId,
  member,
  name,
  actions,
  busy,
  onAction,
  onClose,
}: {
  scopeId: string;
  member: GroupMemberDetails;
  name: string;
  /** What the account may do with them, as MDK says (memberActions). */
  actions: MemberAction[];
  /** A change to the group is under way: no second one. */
  busy: boolean;
  onAction: (action: MemberAction) => void;
  onClose: () => void;
}) {
  const t = useT();
  const { navigation, presentChat } = useApp();
  const chat = useDirectChat(scopeId, (groupIdHex) => {
    onClose();
    presentChat({ groupIdHex });
  });
  const starting = chat.busyWith !== null;
  // As the profile: a blocked person is not offered a chat.
  const blocks = useBlockList(scopeId);
  const blocked = blocks.state.loaded && blocks.list.isBlocked(member.memberIdHex);
  const managed = actions.filter((action): action is keyof typeof looks => action !== "selfDemote");

  return (
    <Sheet title={name} dismissible={!starting} onClose={onClose} data-testid="member-sheet">
      {chat.prompt && <PromptCard prompt={chat.prompt} chat={chat} />}
      {!blocked && (
        <ListRow
          icon="message"
          label={t("profile.message")}
          trailing={starting && <Spinner />}
          disabled={starting}
          data-testid="member-sheet-message"
          onClick={() =>
            chat.choose({
              accountIdHex: member.memberIdHex,
              npub: member.npub,
              memberRef: member.npub,
              name,
              pictureUrl: null,
              distinction: noDistinction,
            })
          }
        />
      )}
      <ListRow
        icon="user"
        label={t("groupDetails.view-profile")}
        disabled={starting}
        data-testid="member-sheet-profile"
        onClick={() => {
          onClose();
          navigation.presentProfile(member.npub);
        }}
      />
      {managed.map((action) => (
        <ListRow
          key={action}
          icon={looks[action].icon}
          label={t(looks[action].label)}
          danger={looks[action].danger}
          disabled={busy || starting}
          data-testid={`member-sheet-${action}`}
          onClick={() => {
            onClose();
            onAction(action);
          }}
        />
      ))}
      {chat.chooser && <ConversationChooser chooser={chat.chooser} chat={chat} />}
    </Sheet>
  );
}
