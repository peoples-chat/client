// SPDX-License-Identifier: AGPL-3.0-only
// A conversation with stickers and custom emoji, the composer's tray and the reaction picker, as the app puts them together.
// Besides what fromUrl.ts understands, the address says:
//   ?nopacks     no sticker pack is installed
//   ?noimages    images are never downloaded by themselves
// Tests reach the fake back end as `window.fake`, the open chat as `window.group` and its scope as `window.scopeId`.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { useApp } from "../../../src/app/context";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import { BackendProvider, useBackend } from "../../../src/backend/context";
import { seedChats } from "../../../src/backend/fake/chats";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { ActionFooter, ActionLayer } from "../../../src/features/conversation/actions/ActionLayer";
import { ActionRow } from "../../../src/features/conversation/actions/ActionRow";
import { useActing } from "../../../src/features/conversation/actions/useActing";
import { Composer, type ComposerHandle } from "../../../src/features/conversation/composer/Composer";
import { useComposer } from "../../../src/features/conversation/composer/useComposer";
import { useMessageActions } from "../../../src/features/conversation/messages/actions";
import { Message } from "../../../src/features/conversation/messages/Message";
import { loadedIn } from "../../../src/features/conversation/messages/rules";
import { Timeline, type TimelineHandle, type TimelineRow } from "../../../src/features/conversation/timeline/Timeline";
import { useConversationWindow } from "../../../src/features/conversation/timeline/useConversationWindow";
import { stickerEvents } from "../../../src/features/emoji/fixtures";
import { useEmoji } from "../../../src/features/emoji/useEmoji";
import { self } from "../../../src/features/media/fixtures";
import { useMedia } from "../../../src/features/media/useMedia";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import { PaneHeader } from "../../../src/shell/headers";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import { Avatar, ListRow } from "../../../src/ui";

const params = new URLSearchParams(window.location.search);
const backend = fakeBackendFromUrl(window.location.search);
const title = "Book club";
const groupIdHex = seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
Object.assign(window, { fake: backend, group: groupIdHex });

function Pane({ scopeId }: { scopeId: string }) {
  const open = useConversationWindow({ scopeId, groupIdHex });
  const composing = useComposer({ open, scopeId, accountIdHex: self, groupIdHex });
  const timeline = useRef<TimelineHandle>(null);
  const composer = useRef<ComposerHandle>(null);
  const emoji = useEmoji({ scopeId, accountIdHex: self, groupIdHex, composing, composer });
  const acting = useActing({ composing, scopeId, accountIdHex: self, groupIdHex, group: true, emojiPicker: emoji.emojiPicker });
  const media = useMedia({ open: acting.open, scopeId, accountIdHex: self, groupIdHex, showMessage: (id) => timeline.current?.showMessage(id) });
  const actions = useMessageActions(acting.bubble);
  const message = (row: TimelineRow) => (
    <Message
      {...row}
      ownAccountIdHex={self}
      group
      actions={actions}
      parts={{
        attachments: (one) => emoji.attachments(one) ?? media.attachments(one),
        sticker: emoji.sticker,
        text: (one) => media.text(one) ?? emoji.text(one),
      }}
      loaded={loadedIn(acting.open.state.window?.messages)}
    />
  );
  return (
    <>
      <PaneHeader>
        <Avatar name={title} icon="users" size={40} />
        <h2 style={{ fontSize: 17, fontWeight: 600 }}>{title}</h2>
      </PaneHeader>
      <Timeline
        ref={timeline}
        open={acting.open}
        renderMessage={(row) => (
          <ActionRow acting={acting} row={row}>
            {message(row)}
          </ActionRow>
        )}
        onVisible={composing.onVisible}
      />
      <ActionFooter acting={acting}>
        <div className="composer-area">
          <Composer ref={composer} composing={composing} onSent={() => timeline.current?.showLatest()} onEditLast={acting.editLast} trailing={emoji.button} />
          {emoji.tray}
        </div>
      </ActionFooter>
      <ActionLayer acting={acting} renderMessage={message} />
      {media.layer}
      {emoji.layer}
    </>
  );
}

function Scoped() {
  const { commands } = useBackend();
  const [scopeId, setScopeId] = useState<string | null>(null);
  useEffect(() => {
    void (async () => {
      const answer = await commands.activateAccountScope(self);
      if (answer.status !== "ok") return;
      const id = answer.data.scopeId;
      await commands.setMediaConnectivity(true);
      if (params.has("noimages")) await commands.setMediaAutoDownload(id, "image", "never");
      const packs = await commands.stickerPacks(id, false, null, null);
      if (packs.status !== "ok") return;
      if (params.has("nopacks")) {
        for (const pack of packs.data.filter(({ installed }) => installed)) await commands.uninstallStickerPack(id, pack.coordinate);
      }
      Object.assign(window, { scopeId: id });
      backend.setUnread(groupIdHex, 0);
      for (const event of stickerEvents(packs.data)) backend.receiveEvent(groupIdHex, event);
      setScopeId(id);
    })();
  }, [commands]);
  return scopeId === null ? null : <Pane scopeId={scopeId} />;
}

function List() {
  const { navigation } = useApp();
  return (
    <ListRow label={title} avatar={<Avatar name={title} size={48} />} data-testid="open-chat" onClick={() => navigation.select(groupIdHex)} />
  );
}

const screens: Screens = { sections: { ...appScreens.sections, chats: { List, Pane: Scoped } } };

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <App screens={screens} accounts={backendAccounts(backend)} />
  </BackendProvider>,
);
