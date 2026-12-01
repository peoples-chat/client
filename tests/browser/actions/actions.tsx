// SPDX-License-Identifier: AGPL-3.0-only
// A conversation with the timeline, the bubbles, the composer and the message actions. Besides what fromUrl.ts understands, the
// address says:
//   ?chat=Book%20club   the chat that is open (the default)
//   ?picker             there is an emoji picker (a stand-in)
//   ?direct             it is a chat of two
// Tests reach the fake back end as `window.fake`, the open chat as `window.group`, and people's keys as `window.people`.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { useApp } from "../../../src/app/context";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import { BackendProvider, useBackend } from "../../../src/backend/context";
import { fakePeople } from "../../../src/backend/fake";
import { seedChats } from "../../../src/backend/fake/chats";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { ActionFooter, ActionLayer } from "../../../src/features/conversation/actions/ActionLayer";
import { ActionRow } from "../../../src/features/conversation/actions/ActionRow";
import { useActing } from "../../../src/features/conversation/actions/useActing";
import { Composer } from "../../../src/features/conversation/composer/Composer";
import { useComposer } from "../../../src/features/conversation/composer/useComposer";
import { useMessageActions } from "../../../src/features/conversation/messages/actions";
import { Message } from "../../../src/features/conversation/messages/Message";
import { loadedIn } from "../../../src/features/conversation/messages/rules";
import { Timeline, type TimelineHandle, type TimelineRow } from "../../../src/features/conversation/timeline/Timeline";
import { useConversationWindow } from "../../../src/features/conversation/timeline/useConversationWindow";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import { PaneHeader } from "../../../src/shell/headers";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import { Avatar, Button, ListRow, Sheet } from "../../../src/ui";

const params = new URLSearchParams(window.location.search);
const backend = fakeBackendFromUrl(window.location.search);
const self = fakePeople[0]?.accountIdHex ?? "";
const title = params.get("chat") ?? "Book club";
const groupIdHex = seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
Object.assign(window, { fake: backend, group: groupIdHex, people: fakePeople.map(({ accountIdHex }) => accountIdHex) });

function Pane({ scopeId }: { scopeId: string }) {
  const group = !params.has("direct");
  const open = useConversationWindow({ scopeId, groupIdHex });
  const composing = useComposer({ open, scopeId, accountIdHex: self, groupIdHex });
  const timeline = useRef<TimelineHandle>(null);
  const acting = useActing({
    composing,
    scopeId,
    accountIdHex: self,
    groupIdHex,
    group,
    emojiPicker: params.has("picker")
      ? ({ onPick, onClose }) => (
          <Sheet title="Emoji" onClose={onClose}>
            <Button onClick={() => onPick("🎉")}>🎉</Button>
          </Sheet>
        )
      : undefined,
  });
  const actions = useMessageActions(acting.bubble);
  const message = (row: TimelineRow) => (
    <Message {...row} ownAccountIdHex={self} group={group} actions={actions} loaded={loadedIn(acting.open.state.window?.messages)} />
  );
  return (
    <>
      <PaneHeader>
        <Avatar name={title} icon={group ? "users" : undefined} size={40} />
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
        <Composer composing={composing} onSent={() => timeline.current?.showLatest()} onEditLast={acting.editLast} />
      </ActionFooter>
      <ActionLayer acting={acting} renderMessage={message} />
    </>
  );
}

function Scoped() {
  const { commands } = useBackend();
  const [scopeId, setScopeId] = useState<string | null>(null);
  useEffect(() => {
    void commands.activateAccountScope(self).then((answer) => {
      if (answer.status !== "ok") return;
      backend.setUnread(groupIdHex, 0);
      setScopeId(answer.data.scopeId);
    });
  }, [commands]);
  return scopeId === null ? null : <Pane scopeId={scopeId} />;
}

function List() {
  const { navigation } = useApp();
  return (
    <ListRow
      label={title}
      avatar={<Avatar name={title} size={48} />}
      data-testid="open-chat"
      onClick={() => navigation.select(groupIdHex)}
    />
  );
}

const screens: Screens = { sections: { ...appScreens.sections, chats: { List, Pane: Scoped } } };

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <App screens={screens} accounts={backendAccounts(backend)} />
  </BackendProvider>,
);
