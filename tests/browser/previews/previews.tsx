// SPDX-License-Identifier: AGPL-3.0-only
// A conversation with link preview and Nostr event cards, as Conversation.tsx puts its bubbles together. Besides what
// fromUrl.ts understands (`?previews` turns them on), the address says:
//   ?set=cards     every card (the default)
//   ?set=plain     what has no card: a page that fails, one with nothing to show, a missing event, a picture that fails
//   ?set=slow      a card whose picture is still on its way
//   ?set=things    links to a book and a picture, which are things with `?wall` (docs/wall-plan.md)
// Tests reach the fake back end as `window.fake`, and find what was pressed in `window.pressed`.
import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { useApp } from "../../../src/app/context";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import { BackendProvider, useBackend } from "../../../src/backend/context";
import { fakePeople } from "../../../src/backend/fake";
import type { FakeEvent } from "../../../src/backend/fake/conversations";
import { seedChats } from "../../../src/backend/fake/chats";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { useMessageActions } from "../../../src/features/conversation/messages/actions";
import { para, tokens } from "../../../src/features/conversation/messages/fixtures";
import { Message } from "../../../src/features/conversation/messages/Message";
import { loadedIn } from "../../../src/features/conversation/messages/rules";
import { autolink, plainMessages, previewMessages } from "../../../src/features/conversation/previews/fixtures";
import { usePreviewPart } from "../../../src/features/conversation/previews/usePreviewPart";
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
const title = "Book club";
const chat = seedChats(self).find(({ row }) => row.title === title);
const groupIdHex = chat?.row.groupIdHex ?? "";
const slow = (): FakeEvent[] => [
  {
    timeline: {
      sender: fakePeople[1]?.accountIdHex ?? "",
      direction: "received",
      plaintext: "https://example.com/slow-picture",
      contentTokens: tokens(para(autolink("https://example.com/slow-picture"))),
    },
  },
];
const things = (): FakeEvent[] =>
  [
    { from: 1, words: "This one next? ", link: "https://www.gutenberg.org/ebooks/11" },
    { from: 0, words: "Yes! And look at this ", link: "https://commons.wikimedia.org/wiki/File:Anna_Ancher" },
  ].map(({ from, words, link }) => ({
    timeline: {
      sender: fakePeople[from]?.accountIdHex ?? "",
      direction: from === 0 ? "sent" : "received",
      plaintext: words + link,
      contentTokens: tokens(para({ type: "text", content: words }, autolink(link))),
    },
  }));
const sets = { cards: previewMessages, plain: plainMessages, slow, things };
Object.assign(window, { fake: backend, pressed: [] });

const press = (what: string) => (id: string) => void window.pressed.push(`${what} ${id}`);
const none = new Set<string>();

function Pane({ scopeId }: { scopeId: string }) {
  const open = useConversationWindow({ scopeId, groupIdHex });
  const own = useMessageActions({});
  const actions = useMemo(
    () => ({ ...own, openProfile: press("profile"), openChat: press("chat"), openExternal: press("external") }),
    [own],
  );
  const preview = usePreviewPart(scopeId, none);
  return (
    <>
      <PaneHeader>
        <Avatar name={title} icon="users" size={40} />
        <h2 style={{ fontSize: 17, fontWeight: 600 }}>{title}</h2>
      </PaneHeader>
      <Timeline
        open={open}
        renderMessage={(row) => (
          <Message
            {...row}
            ownAccountIdHex={self}
            group
            actions={actions}
            parts={{ preview }}
            loaded={loadedIn(open.state.window?.messages)}
          />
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
      const events = sets[(params.get("set") ?? "cards") as keyof typeof sets]?.() ?? [];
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
