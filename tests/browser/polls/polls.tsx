// SPDX-License-Identifier: AGPL-3.0-only
// A conversation with polls. Besides what fromUrl.ts understands, the address says:
//   ?chat=Book%20club   the chat that is open (the default)
//   ?blocked            the account blocked the third person
//   ?blank              polls that were deleted or cannot be read, too
// Tests reach the fake back end as `window.fake`, the open chat as `window.group`, people's keys as `window.people` and the polls'
// messages as `window.polls`.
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
import { pollEvents } from "../../../src/features/polls/fixtures";
import { PollButton, usePolls } from "../../../src/features/polls/usePolls";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import { PaneHeader } from "../../../src/shell/headers";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import { Avatar, ListRow } from "../../../src/ui";

declare global {
  interface Window {
    polls: string[];
  }
}

const params = new URLSearchParams(window.location.search);
const backend = fakeBackendFromUrl(window.location.search);
const people = fakePeople.map(({ accountIdHex }) => accountIdHex);
const self = people[0] ?? "";
const title = params.get("chat") ?? "Book club";
const groupIdHex = seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
Object.assign(window, { fake: backend, group: groupIdHex, people, polls: [] });
const blocked = new Set(params.has("blocked") ? people.slice(2, 3) : []);

function Pane({ scopeId }: { scopeId: string }) {
  const open = useConversationWindow({ scopeId, groupIdHex });
  const composing = useComposer({ open, scopeId, accountIdHex: self, groupIdHex });
  const timeline = useRef<TimelineHandle>(null);
  const [editing, setEditing] = useState(false);
  const polls = usePolls({
    composing,
    scopeId,
    accountIdHex: self,
    groupIdHex,
    editing,
    blocked,
    onSent: () => timeline.current?.showLatest(),
  });
  const acting = useActing({
    composing,
    scopeId,
    accountIdHex: self,
    groupIdHex,
    group: true,
    extraActions: polls.extraActions,
  });
  useEffect(() => setEditing(acting.edit !== null), [acting.edit]);
  const actions = useMessageActions(acting.bubble);
  const message = (row: TimelineRow) => (
    <Message
      {...row}
      ownAccountIdHex={self}
      group
      actions={actions}
      parts={{ poll: polls.part }}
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
        <Composer
          composing={composing}
          onSent={() => timeline.current?.showLatest()}
          onEditLast={acting.editLast}
          leading={<PollButton polls={polls} />}
        />
      </ActionFooter>
      <ActionLayer acting={acting} renderMessage={message} />
      {polls.layer}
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
      window.polls = pollEvents(Math.floor(Date.now() / 1000), params.has("blank")).map(({ event, votes }) => {
        const id = backend.receiveEvent(groupIdHex, event);
        for (const [voter, options] of votes ?? []) backend.receivePollVote(groupIdHex, id, voter, options);
        return id;
      });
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
