// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Components/WNAvatarPreview.swift (a chat's picture over its initials or
// icon) and whitenoise-mac/whitenoise-mac/Core/WorkspaceState+ChatList.swift (applyChatRows: the picture MDK keeps for the
// row, else the address the presentation names). White Noise draws a group in one circle, its picture or its icon; here a
// group is two overlapping circles (#505, board 7.4.8 A "Overlap means group", Brian's decision of 11 December 2026,
// docs/ui-decisions.md item 132).
import { useEffect, useSyncExternalStore } from "react";
import { useActiveAccount, useActiveScopeId } from "../../app/context";
import { avatarStore, useAvatarSrc } from "../../backend/avatars";
import type { PresentedChatRow } from "../../backend/backend";
import { useOptionalBackend } from "../../backend/context";
import { useT } from "../../i18n";
import { Avatar, AvatarBack, AvatarPair } from "../../ui";
import { PersonAvatar } from "../people/PersonAvatar";
import { usableName } from "../people/identity";
import { nicknameOf, useNicknames } from "../profile/nicknames";
import { type Face, faceStoreOf } from "./groupFaces";
import { avatarSeedOf, isDirect, remotePictureOf, titleOf } from "./preview";
import { useIsNoteToSelf } from "./useNoteToSelf";

/** The board's proportions in a 52 box: a group's own picture 44, a member's face 32. */
const pictureShare = 44 / 52;
const faceShare = 32 / 52;

/**
 * A chat's avatar at `size` (52 in the phone's list, 40 in the header, 28 in search). One circle is one person; two
 * overlapping circles are a group: the group's own picture in front of a plain circle, else two of its members.
 */
export function ChatAvatar({ chat, size }: { chat: PresentedChatRow; size: number }) {
  const t = useT();
  const title = titleOf(chat, t);
  const src = useChatAvatarSrc(chat);
  const note = useIsNoteToSelf(chat);
  const group = chat.row.conversationKind === "group";
  const picture = group && hasGroupPicture(chat);
  const faces = useGroupFaces(chat, group && !picture);
  // The note to self has the bookmark (m-chats-first, 7.1.8), whatever picture another app gave the group.
  if (note) return <Avatar name={title} icon="bookmark" tone="green" size={size} />;
  if (!group) return <Avatar name={title} publicKey={avatarSeedOf(chat)} size={size} src={src} />;
  if (picture) {
    const inner = Math.round(size * pictureShare);
    return (
      <AvatarPair
        size={size}
        inner={inner}
        back={<AvatarBack size={inner} />}
        front={<Avatar name={title} icon="users" size={inner} src={src} />}
        testId="chat-avatar-group-picture"
      />
    );
  }
  const [front, back] = faces ?? [];
  if (front && back) {
    const inner = Math.round(size * faceShare);
    return (
      <AvatarPair
        size={size}
        inner={inner}
        ring
        back={<FaceAvatar face={back} size={inner} />}
        front={<FaceAvatar face={front} size={inner} />}
        testId="chat-avatar-group-faces"
      />
    );
  }
  // Until its members are read, or with nobody else in it: the group's icon.
  return <Avatar name={title} icon="users" size={size} />;
}

/** Whether a group has its own picture: one MDK keeps, or one its profile names. */
function hasGroupPicture(chat: PresentedChatRow): boolean {
  return chat.avatarAsset !== null || chat.presentation.avatar.type !== "placeholder";
}

const noStore = () => () => {};
const noVersion = () => 0;

/** The faces of a group without its own picture, read with the others on screen and again when its row changes. */
function useGroupFaces(chat: PresentedChatRow, wanted: boolean): readonly Face[] | undefined {
  const backend = useOptionalBackend();
  const scopeId = useActiveScopeId();
  const ownAccountIdHex = useActiveAccount()?.accountIdHex ?? null;
  const store =
    wanted && backend && scopeId !== null && ownAccountIdHex !== null
      ? faceStoreOf(backend, scopeId, ownAccountIdHex)
      : null;
  useSyncExternalStore(store?.subscribe ?? noStore, store?.version ?? noVersion);
  const { groupIdHex, updatedAt } = chat.row;
  useEffect(() => {
    store?.check(groupIdHex, String(updatedAt));
  }, [store, groupIdHex, updatedAt]);
  return store?.faces(groupIdHex);
}

/** A member's face: their picture, else their initials in their colour. */
function FaceAvatar({ face, size }: { face: Face; size: number }) {
  useNicknames();
  const own = useActiveAccount();
  const isOwn = own?.accountIdHex.toLowerCase() === face.accountIdHex.toLowerCase();
  const name = (isOwn ? usableName(own.displayName) : null) ?? nicknameOf(face.accountIdHex) ?? face.name ?? "";
  return <PersonAvatar accountIdHex={face.accountIdHex} name={name} size={size} pictureUrl={face.pictureUrl} />;
}

/** The picture of a chat that is on screen. That of a direct chat is the other person's, wherever else they are listed. */
function useChatAvatarSrc(chat: PresentedChatRow): string | null {
  const backend = useOptionalBackend();
  const scopeId = useActiveScopeId();
  const { avatarAsset: asset } = chat;
  const pictureUrl = remotePictureOf(chat);
  const peerId = isDirect(chat) ? chat.presentation.peerId : null;
  useEffect(() => {
    if (backend && scopeId !== null && peerId) {
      avatarStore(backend, scopeId).notePerson(peerId, "directChat", { asset, pictureUrl });
    }
  }, [backend, scopeId, peerId, asset, pictureUrl]);
  return useAvatarSrc(scopeId, asset, pictureUrl);
}
