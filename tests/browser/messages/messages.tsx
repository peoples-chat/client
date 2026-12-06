// SPDX-License-Identifier: AGPL-3.0-only
// The bubbles in the timeline and the shell. Besides what fromUrl.ts understands, the address says:
//   ?chat=Book%20club   the chat that is open (the default)
//   ?set=markdown       what is in it: "markdown", "states" or "long"
// Tests reach the fake back end as `window.fake`, and find what was pressed in `window.pressed`.
import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { useApp } from "../../../src/app/context";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import "../../../src/app/theme/appearance";
import { BackendProvider, useBackend } from "../../../src/backend/context";
import { fakePeople } from "../../../src/backend/fake";
import { seedChats } from "../../../src/backend/fake/chats";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { useMessageActions } from "../../../src/features/conversation/messages/actions";
import { longMessages, markdownMessages, stateMessages } from "../../../src/features/conversation/messages/fixtures";
import { Message } from "../../../src/features/conversation/messages/Message";
import { loadedIn } from "../../../src/features/conversation/messages/rules";
import { Timeline } from "../../../src/features/conversation/timeline/Timeline";
import { useConversationWindow } from "../../../src/features/conversation/timeline/useConversationWindow";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import { PaneHeader } from "../../../src/shell/headers";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import { Avatar, ListRow } from "../../../src/ui";

declare global {
  interface Window {
    pressed: string[];
  }
}

const params = new URLSearchParams(window.location.search);
const backend = fakeBackendFromUrl(window.location.search);
const self = fakePeople[0]?.accountIdHex ?? "";
const title = params.get("chat") ?? "Book club";
const chat = seedChats(self).find(({ row }) => row.title === title);
const groupIdHex = chat?.row.groupIdHex ?? "";
const sets = { markdown: markdownMessages, states: stateMessages, long: longMessages };
Object.assign(window, { fake: backend, pressed: [] });

const press = (what: string) => (id: string) => void window.pressed.push(`${what} ${id}`);
const more = { showFailed: press("failed"), showEdits: press("edits"), showReactions: press("reactions") };

function Pane({ scopeId }: { scopeId: string }) {
  const open = useConversationWindow({ scopeId, groupIdHex });
  const own = useMessageActions(more);
  const actions = useMemo(
    () => ({ ...own, openProfile: press("profile"), openChat: press("chat"), openExternal: press("external") }),
    [own],
  );
  const group = chat?.row.conversationKind === "group";
  return (
    <>
      <PaneHeader>
        <Avatar name={title} icon={group ? "users" : undefined} size={40} />
        <h2 style={{ fontSize: 17, fontWeight: 600 }}>{title}</h2>
      </PaneHeader>
      <Timeline
        open={open}
        renderMessage={(row) => (
          <Message {...row} ownAccountIdHex={self} group={group} actions={actions} loaded={loadedIn(open.state.window?.messages)} />
        )}
      />
    </>
  );
}

function Scoped() {
  const { commands } = useBackend();
  const [scopeId, setScopeId] = useState<string | null>(null);
  useEffect(() => {
    void commands.activateAccountScope(self).then((answer) => {
      if (answer.status !== "ok") return;
      const events = sets[params.get("set") as keyof typeof sets]?.() ?? [];
      backend.setUnread(groupIdHex, 0);
      for (const event of events) backend.receiveEvent(groupIdHex, event);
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
