// SPDX-License-Identifier: AGPL-3.0-only
// The shell and the timeline with a part that throws while rendering (#951). The address says which:
//   ?broken=pane       the open chat
//   ?broken=details    its details
//   ?broken=timeline   the messages: one of them lacks what every message has
//   ?broken=row        one message, the third from the end
//   ?broken=app        the chat list, which nothing smaller than the app stands in for
// `window.mend()` makes it whole again, for Retry; `window.receive(text)` is a message that comes.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { useApp, useNavigation } from "../../../src/app/context";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import type { ConversationMessage } from "../../../src/backend/backend";
import { BackendProvider, useBackend } from "../../../src/backend/context";
import { fakePeople } from "../../../src/backend/fake";
import { seedChats } from "../../../src/backend/fake/chats";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { Timeline, type TimelineRow } from "../../../src/features/conversation/timeline/Timeline";
import {
  type OpenConversation,
  useConversationWindow,
} from "../../../src/features/conversation/timeline/useConversationWindow";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import { DetailsHeader, PaneHeader } from "../../../src/shell/headers";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import { Avatar, IconButton, ListRow, renderErrorReports } from "../../../src/ui";
import "../timeline/timeline.css";

declare global {
  interface Window {
    mend: () => void;
    /** A message comes into the open chat. */
    receive: (text: string) => void;
  }
}

const params = new URLSearchParams(window.location.search);
let broken = params.get("broken");
window.mend = () => {
  broken = null;
};
function failing(part: string) {
  if (broken === part) throw new TypeError(`${part}: this text is never shown`);
}

const backend = fakeBackendFromUrl(window.location.search);
const self = fakePeople[0]?.accountIdHex ?? "";
const title = "Weekend trip";
const chats = seedChats(self);
const groupIdHex = chats.find(({ row }) => row.title === title)?.row.groupIdHex ?? "";

window.receive = (text) => void backend.receiveMessage(groupIdHex, text);

const time = new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });

function Bubble({ message: { timeline }, cluster, identities, last }: TimelineRow & { last: string[] }) {
  if (timeline.messageIdHex === last[0]) failing("row");
  const own = timeline.direction === "sent";
  return (
    <div className={own ? "bubble bubble-own" : "bubble"}>
      {!own && cluster.startsCluster && <strong>{identities.get(timeline.sender)?.displayName}</strong>}
      <span>{timeline.plaintext}</span>
      <small>{time.format(timeline.timelineAt * 1000)}</small>
    </div>
  );
}

/** As it would come from a back end that sent a message the app cannot read. */
function malformed(open: OpenConversation): OpenConversation {
  const window = open.state.window;
  if (broken !== "timeline" || !window) return open;
  const messages = [...window.messages, { timeline: undefined } as unknown as ConversationMessage];
  return { ...open, state: { ...open.state, window: { ...window, messages } } };
}

function Conversation({ scopeId }: { scopeId: string }) {
  const { navigation } = useApp();
  const open = useConversationWindow({ scopeId, groupIdHex, messageIdHex: null });
  const last = (open.state.window?.messages ?? []).slice(-3).map(({ timeline }) => timeline.messageIdHex);
  return (
    <>
      <PaneHeader
        actions={
          <IconButton icon="info" label="Chat details" data-testid="open-details" onClick={() => navigation.setDetails(true)} />
        }
      >
        <Avatar name={title} size={40} />
        <h2 style={{ fontSize: 17, fontWeight: 600 }}>{title}</h2>
      </PaneHeader>
      <Timeline open={malformed(open)} renderMessage={(row) => <Bubble {...row} last={last} />} />
      <footer className="composer-stand-in">
        <input aria-label="Message" placeholder="Message" data-testid="composer" />
      </footer>
    </>
  );
}

function Pane() {
  failing("pane");
  const { commands } = useBackend();
  const [scopeId, setScopeId] = useState<string | null>(null);
  useEffect(() => {
    void commands.activateAccountScope(self).then((answer) => {
      if (answer.status === "ok") setScopeId(answer.data.scopeId);
    });
  }, [commands]);
  return scopeId === null ? null : <Conversation scopeId={scopeId} />;
}

function Details() {
  failing("details");
  return (
    <>
      <DetailsHeader title="Chat details" />
      <ListRow label={title} avatar={<Avatar name={title} size={40} />} />
    </>
  );
}

function List() {
  failing("app");
  const { items } = useNavigation();
  const { navigation } = useApp();
  return chats.map(({ row }) => (
    <ListRow
      key={row.groupIdHex}
      label={row.title}
      avatar={<Avatar name={row.title} size={48} />}
      selected={items.chats === row.groupIdHex}
      data-testid={`chat-${row.title}`}
      onClick={() => navigation.select(row.groupIdHex)}
    />
  ));
}

const screens: Screens = { sections: { ...appScreens.sections, chats: { List, Pane, Details } } };

createRoot(document.getElementById("root") as HTMLElement, renderErrorReports).render(
  <BackendProvider backend={backend}>
    <App screens={screens} accounts={backendAccounts(backend)} />
  </BackendProvider>,
);
