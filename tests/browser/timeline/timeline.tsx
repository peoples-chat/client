// SPDX-License-Identifier: AGPL-3.0-only
// The timeline in the shell, with stand-ins for the chat list and the bubbles that other tasks build. Besides what
// fromUrl.ts understands, the address says:
//   ?chat=Weekend%20trip   the chat that is open (the default)
//   ?unread=40             how many of its messages are unread
//   ?at=10                 opens at that message, counted from the oldest; "gone" is one that is not there
//   ?suspended             the runtime is not running
// Tests reach the fake back end as `window.fake`, and the open chat as `window.group`.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { useApp, useNavigation } from "../../../src/app/context";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import { BackendProvider, useBackend } from "../../../src/backend/context";
import { fakePeople, type FakeBackend } from "../../../src/backend/fake";
import { seedChats } from "../../../src/backend/fake/chats";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { Timeline, type TimelineRow } from "../../../src/features/conversation/timeline/Timeline";
import { useConversationWindow } from "../../../src/features/conversation/timeline/useConversationWindow";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import { PaneHeader } from "../../../src/shell/headers";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import { Avatar, ListRow } from "../../../src/ui";
import "./timeline.css";

declare global {
  interface Window {
    fake: FakeBackend;
    group: string;
    visible: { ids: string[]; isTail: boolean };
    /** Set by a test that holds a command. */
    release: () => void;
  }
}

const params = new URLSearchParams(window.location.search);
const backend = fakeBackendFromUrl(window.location.search);
const self = fakePeople[0]?.accountIdHex ?? "";
const title = params.get("chat") ?? "Weekend trip";
const chats = seedChats(self);
const groupIdHex = chats.find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
window.fake = backend;
window.group = groupIdHex;

function opening(): string | null {
  const at = params.get("at");
  if (at === null) return null;
  return at === "gone" ? "00".repeat(32) : groupIdHex + (0x1000 + Number(at)).toString(16).padStart(32, "0");
}

const time = new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });

function Bubble({ message: { timeline }, cluster, identities, showMessage }: TimelineRow) {
  const own = timeline.direction === "sent";
  const name = identities.get(timeline.sender)?.displayName;
  const quoted = timeline.replyToMessageIdHex;
  return (
    <div className={own ? "bubble bubble-own" : "bubble"}>
      {!own && cluster.startsCluster && <strong>{name}</strong>}
      {quoted && (
        <button type="button" data-testid="quote" onClick={() => showMessage(quoted)}>
          {timeline.replyPreview?.plaintext}
        </button>
      )}
      <span>{timeline.plaintext}</span>
      <small>{time.format(timeline.timelineAt * 1000)}</small>
    </div>
  );
}

function Pane({ scopeId }: { scopeId: string }) {
  const open = useConversationWindow({ scopeId, groupIdHex, messageIdHex: opening() });
  return (
    <>
      <PaneHeader>
        <Avatar name={title} size={40} />
        <h2 style={{ fontSize: 17, fontWeight: 600 }}>{title}</h2>
      </PaneHeader>
      <Timeline
        open={open}
        renderMessage={(row) => <Bubble {...row} />}
        onVisible={(ids, isTail) => {
          window.visible = { ids, isTail };
        }}
      />
      <footer className="composer-stand-in">
        <input aria-label="Message" placeholder="Message" />
      </footer>
    </>
  );
}

function Scoped() {
  const { commands } = useBackend();
  const [scopeId, setScopeId] = useState<string | null>(null);
  useEffect(() => {
    void commands.activateAccountScope(self).then((answer) => {
      if (answer.status !== "ok") return;
      const unread = params.get("unread");
      if (unread !== null) backend.setUnread(groupIdHex, Number(unread));
      if (params.has("suspended")) backend.setRuntimePhase("suspended");
      setScopeId(answer.data.scopeId);
    });
  }, [commands]);
  return scopeId === null ? null : <Pane scopeId={scopeId} />;
}

function List() {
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

const screens: Screens = { sections: { ...appScreens.sections, chats: { List, Pane: Scoped } } };

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <App screens={screens} accounts={backendAccounts(backend)} />
  </BackendProvider>,
);
