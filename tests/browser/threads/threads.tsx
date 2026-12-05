// SPDX-License-Identifier: AGPL-3.0-only
// An open thread whose conversation is not read yet, or could not be read: the states the app shows only for a moment, or
// when something fails, before a thread's root is known. The address says which:
//   ?state=checking   the conversation is being read ("Checking the original message…")
//   ?state=error      reading it failed ("Couldn't check the original message. Please try again.")
import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { useApp } from "../../../src/app/context";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import { BackendProvider, useBackend } from "../../../src/backend/context";
import { fakePeople } from "../../../src/backend/fake";
import { seedChats } from "../../../src/backend/fake/chats";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { createConversationWindow } from "../../../src/features/conversation/timeline/conversationWindow";
import type { OpenConversation } from "../../../src/features/conversation/timeline/useConversationWindow";
import { createThreadComposer, threadOutline } from "../../../src/features/conversation/threads/model";
import { ThreadComposer, ThreadView } from "../../../src/features/conversation/threads/ThreadView";
import type { Threads } from "../../../src/features/conversation/threads/useThreads";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import { PaneHeader } from "../../../src/shell/headers";
import "../../../src/features/conversation/conversation.css";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import { Avatar, ListRow } from "../../../src/ui";

const params = new URLSearchParams(window.location.search);
const backend = fakeBackendFromUrl(window.location.search);
const self = fakePeople[0]?.accountIdHex ?? "";
const title = "Book club";
const groupIdHex = seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const failed = params.get("state") === "error";
const root = "11".repeat(32);

function Pane({ scopeId }: { scopeId: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const open = useMemo((): OpenConversation => {
    const conversation = createConversationWindow({ backend, scopeId, groupIdHex, messageIdHex: null });
    const state = { ...conversation.state(), error: failed ? { code: "Runtime", details: "storage busy" } : null };
    return { conversation, state };
  }, [scopeId]);
  const placement = failed ? "error" : "checking";
  const model = useMemo(
    () => createThreadComposer({ backend, scopeId, groupIdHex, parent: () => root, placement: () => placement, members: () => [] }),
    [scopeId, placement],
  );
  const threads: Threads & { current: string } = {
    current: root,
    depth: 1,
    placement,
    push: () => {},
    back: () => {},
    main: open,
    extraActions: () => [],
    chip: () => null,
    composer: { model, state: threadOutline, availability: { canSend: false, inactive: null, blocked: null }, candidates: [], open },
    onKeyDown: () => {},
    heading,
  };
  return (
    <>
      <PaneHeader>
        <Avatar name={title} icon="users" size={40} />
        <h2 style={{ fontSize: 17, fontWeight: 600 }} data-testid="chat-title">
          {title}
        </h2>
      </PaneHeader>
      <div className="conversation" data-testid="conversation">
        <ThreadView threads={threads} ownAccountIdHex={self} open={open} renderMessage={() => null} renderRoot={() => null} />
        <ThreadComposer threads={threads} />
      </div>
    </>
  );
}

function Scoped() {
  const { commands } = useBackend();
  const [scopeId, setScopeId] = useState<string | null>(null);
  useEffect(() => {
    void commands.activateAccountScope(self).then((answer) => {
      if (answer.status === "ok") setScopeId(answer.data.scopeId);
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
