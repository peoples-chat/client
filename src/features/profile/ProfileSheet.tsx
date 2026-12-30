// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Profile/ProfileView.swift, ProfileContentView.swift,
// ProfileFollowButton.swift and ContactNicknameRow.swift (and, for a direct chat, the "Notifications" entry of
// whitenoise-ios/whitenoise-ios/Group/GroupDetailsView.swift's contactIdentitySection), with the editor of
// whitenoise-mac/whitenoise-mac/Views/ContactNicknameEditorSheet.swift, drawn as m-contact
// Somebody's profile, over whatever it was opened from.
import { useCallback, useEffect, useState } from "react";
import { useApp, useSession } from "../../app/context";
import type { MemberRef, PersonProfile } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useLoad } from "../../backend/hooks";
import { profilePictureSrc } from "../../backend/people";
import { useT, userFacingError } from "../../i18n";
import { Button, Dialog, EmptyState, ErrorState, Icon, ListRow, LoadingState, Sheet, Spinner, TextField, toasts } from "../../ui";
import { type ChatScope, useChatRow, useChatScope } from "../chats/useChats";
import { ChatNotificationsRow } from "../notifications/ChatNotifications";
import { personName } from "../chats/text";
import "../onboarding/onboarding.css";
import { multilineText } from "../onboarding/sanitize";
import { ConversationChooser, PromptCard } from "../people/NewChat";
import { noDistinction, personLines, profileName, usableName } from "../people/identity";
import "../people/people.css";
import { useDirectChat } from "../people/useDirectChat";
import { BlockUserSection } from "../safety/Block";
import { useBlockList } from "../safety/blockList";
import { SomebodysWallSection } from "../wall/WallSection";
import { AddToGroupRow, GroupsInCommonRow } from "./Groups";
import { Identity } from "./Identity";
import { currentNicknameOwner, nicknameOf, setNickname, useNicknames } from "./nicknames";
import "./profile.css";
import { canFollow } from "./rules";
import { useDeclaredAddress, useFollow, useGroupsWith, useProfile } from "./useProfile";

/** `npub` is any reference: an `npub`, an `nprofile`, hex, or one of them in a link. */
export function ProfileSheet({ npub, onClose }: { npub: string; onClose: () => void }) {
  const t = useT();
  const { commands } = useBackend();
  const scope = useChatScope();
  const named = useLoad(useCallback(() => unwrap(commands.normalizeMemberRef(npub)), [commands, npub]));
  const [busy, setBusy] = useState(false);
  const { state } = named;
  return (
    // Not left while a chat is being made: the user would not be brought to it.
    <Sheet title={t("profile.title")} dismissible={!busy} onClose={onClose} data-testid="profile-sheet">
      <div className="profile">
        {(state.status === "loading" || (state.status === "ready" && scope.state.status === "loading")) && <LoadingState />}
        {state.status === "failed" && (
          <EmptyState icon="qr-code" title={t("profile.unreadable")}>
            {userFacingError(state.error)}
          </EmptyState>
        )}
        {state.status === "ready" && scope.state.status === "failed" && (
          <ErrorState title={userFacingError(scope.state.error)} onRetry={scope.reload} />
        )}
        {state.status === "ready" && scope.state.status === "ready" && scope.state.data && (
          <Profile
            key={scope.state.data.scopeId}
            scope={scope.state.data}
            member={state.data}
            onBusy={setBusy}
            onClose={onClose}
          />
        )}
      </div>
    </Sheet>
  );
}

interface ProfileProps {
  scope: ChatScope;
  member: MemberRef;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
}

function Profile(props: ProfileProps) {
  const { state, reload } = useProfile(props.member.memberRef);
  if (state.status === "loading") return <LoadingState />;
  if (state.status === "failed") return <ErrorState title={userFacingError(state.error)} onRetry={reload} />;
  return <Content {...props} person={state.data} />;
}

function Content({ scope: { scopeId, accountIdHex: own }, member, person, onBusy, onClose }: ProfileProps & { person: PersonProfile }) {
  const t = useT();
  const backend = useBackend();
  const { presentChat } = useApp();
  useNicknames();
  const id = member.accountIdHex;
  const nickname = nicknameOf(id);
  const published = profileName(person.profile) ?? usableName(person.displayName);
  const name = nickname ?? published;
  const { title } = personLines(name, member.npub);
  const { address, verified } = useDeclaredAddress(id, person.profile?.nip05);
  const about = multilineText(person.profile?.about ?? "");
  const isSelf = id.toLowerCase() === own.toLowerCase();
  // As White Noise: once the list came. A blocked person is not offered a chat, a group or a follow; the rows stay.
  const blocks = useBlockList(scopeId);
  const blocked = !isSelf && blocks.state.loaded && blocks.list.isBlocked(id);

  const openChat = useCallback(
    (groupIdHex: string) => {
      onClose();
      presentChat({ groupIdHex });
    },
    [onClose, presentChat],
  );
  const chat = useDirectChat(scopeId, openChat);
  const busy = chat.busyWith !== null;
  useEffect(() => {
    onBusy(busy);
    return () => onBusy(false);
  }, [busy, onBusy]);

  return (
    <>
      {chat.prompt && <PromptCard prompt={chat.prompt} chat={chat} />}
      <Identity
        name={title}
        publicKey={id}
        npub={member.npub}
        src={profilePictureSrc(backend, scopeId, person.pictureUrl)}
        publishedName={nickname === null ? null : published}
        // As chat details: the address once it is checked, and no Verified mark (5.1.v).
        address={verified ? address : null}
      />
      {!isSelf && !blocked && (
        <div className="profile-buttons">
          <button
            type="button"
            className="profile-round"
            aria-busy={busy || undefined}
            aria-disabled={busy || undefined}
            data-testid="profile-message"
            onClick={() =>
              !busy &&
              chat.choose({
                accountIdHex: id,
                npub: member.npub,
                memberRef: member.memberRef,
                name,
                pictureUrl: person.pictureUrl,
                distinction: noDistinction,
              })
            }
          >
            <span className="profile-round-icon">{busy ? <Spinner /> : <Icon name="message" size={22} />}</span>
            <span>{t("profile.message")}</span>
          </button>
        </div>
      )}
      {about && (
        <p className="profile-about" data-testid="profile-about">
          {about}
        </p>
      )}
      {!isSelf && !blocked && <SomebodysWallSection scopeId={scopeId} accountIdHex={id} name={title} />}
      {!isSelf && (
        <PersonActions
          scopeId={scopeId}
          member={member}
          name={title}
          knownName={name}
          published={published}
          blocked={blocked}
          onOpenChat={openChat}
        />
      )}
      {chat.chooser && <ConversationChooser chooser={chat.chooser} chat={chat} />}
    </>
  );
}

function PersonActions({
  scopeId,
  member,
  name,
  knownName,
  published,
  blocked,
  onOpenChat,
}: {
  scopeId: string;
  member: MemberRef;
  name: string;
  /** Their nickname or published name; null when they are known by their key only. */
  knownName: string | null;
  published: string | null;
  blocked: boolean;
  onOpenChat: (groupIdHex: string) => void;
}) {
  const t = useT();
  const groups = useGroupsWith(scopeId, member.memberRef);
  const direct = groups.groups?.directChatGroupIdHex ?? null;
  const row = { groups, scopeId, member, name, knownName, blocked };
  return (
    <section aria-label={t("profile.actions")}>
      {/* The direct chat's notifications, as m-contact draws the row; White Noise has them in the chat's details. */}
      {direct !== null && <DirectChatNotificationsRow scopeId={scopeId} groupIdHex={direct} />}
      <NicknameRow accountIdHex={member.accountIdHex} published={published} />
      <GroupsInCommonRow {...row} onOpenChat={onOpenChat} />
      <AddToGroupRow {...row} />
      <FollowRow scopeId={scopeId} accountIdHex={member.accountIdHex} blocked={blocked} />
      <BlockUserSection scopeId={scopeId} accountIdHex={member.accountIdHex} />
    </section>
  );
}

function DirectChatNotificationsRow({ scopeId, groupIdHex }: { scopeId: string; groupIdHex: string }) {
  const chat = useChatRow(scopeId, groupIdHex);
  return <ChatNotificationsRow scopeId={scopeId} groupIdHex={groupIdHex} revision={chat?.row.muted} />;
}

/**
 * Follow (ProfileFollowButton), worded "Add to contacts" (5.1.v, saying that the list is public): the words a profile
 * opened from a link offers with Message (docs/invite-links.md, decision 3; #460), and the chat's details.
 */
export function FollowRow({ scopeId, accountIdHex, blocked }: { scopeId: string; accountIdHex: string; blocked: boolean }) {
  const t = useT();
  const { accounts } = useSession();
  // For one of this device's own accounts the row is there, and does nothing.
  const allowed = canFollow(accountIdHex, accounts.map((account) => account.accountIdHex));
  const follow = useFollow(scopeId, accountIdHex, allowed);
  const busy = follow.loading || follow.updating;
  const words = follow.isFollowing ? "chatDetails.remove-from-contacts" : "chatDetails.add-to-contacts";
  const label = t(follow.failed ? "profile.follow-load-failed" : words);
  return (
    <ListRow
      icon={follow.isFollowing ? "user" : "user-plus"}
      label={label}
      subtitle={follow.failed ? undefined : t("chatDetails.contacts-public")}
      trailing={busy && <Spinner />}
      disabled={blocked || !allowed || follow.loading || (follow.isFollowing === null && !follow.failed)}
      data-testid="follow"
      onClick={follow.failed ? follow.reload : follow.toggle}
    />
  );
}

export function NicknameRow({ accountIdHex, published }: { accountIdHex: string; published: string | null }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const nickname = nicknameOf(accountIdHex);
  const owner = currentNicknameOwner(accountIdHex);
  return (
    <>
      <ListRow
        icon="pencil"
        label={t("profile.nickname")}
        value={nickname ?? t("profile.none")}
        chevron
        disabled={owner === null}
        data-testid="nickname"
        onClick={() => setEditing(true)}
      />
      {editing && owner !== null && (
        <NicknameEditor
          key={owner}
          nickname={nickname}
          published={published}
          onSave={(text) =>
            void setNickname(text, accountIdHex).then((kept) => {
              if (!kept) toasts.error({ title: t("profile.nickname-not-saved") });
            })
          }
          onClose={() => setEditing(false)}
        />
      )}
    </>
  );
}

function NicknameEditor({
  nickname,
  published,
  onSave,
  onClose,
}: {
  nickname: string | null;
  published: string | null;
  onSave: (nickname: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState(nickname ?? "");
  const changed = personName(draft) !== nickname;
  const finish = (text: string) => {
    onSave(text);
    onClose();
  };
  return (
    <Dialog
      title={t(nickname === null ? "profile.set-nickname" : "profile.edit-nickname")}
      onClose={onClose}
      data-testid="nickname-editor"
    >
      <form
        className="nickname-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (changed) finish(draft);
        }}
      >
        <TextField
          label={t("profile.nickname")}
          value={draft}
          placeholder={published ?? t("profile.nickname")}
          onChange={setDraft}
          autoCapitalize="words"
          enterKeyHint="done"
          helper={
            <>
              {nickname !== null && published !== null && (
                <span className="nickname-published">{t("profile.published-name", { name: published })}</span>
              )}
              {t("profile.nickname-hint")}
            </>
          }
          data-testid="nickname-field"
          data-autofocus
        />
        <Button type="submit" size="standard" disabled={!changed} data-testid="nickname-save">
          {t("profile.save")}
        </Button>
        {nickname !== null && (
          <Button size="standard" emphasis="danger-text" data-testid="nickname-remove" onClick={() => finish("")}>
            {t("profile.remove")}
          </Button>
        )}
      </form>
    </Dialog>
  );
}
