// SPDX-License-Identifier: AGPL-3.0-only
// The composer with its attachments under the timeline in the shell, with stand-ins for the chat list and the bubbles.
// Besides what fromUrl.ts understands, the address says:
//   ?chat=Weekend%20trip   the chat that is open (the default)
//   ?phone-media           the device has a camera and a photo library
//   ?no-media              the conversation cannot take media
//   ?others                another feature offers its option (poll)
//   ?more                  features that are not built yet offer theirs too (location, contact), as they will
// Tests reach the fake back end as `window.fake`, the option another feature was asked for as `window.chosen`.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { useApp, useNavigation } from "../../../src/app/context";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import { BackendProvider, useBackend } from "../../../src/backend/context";
import type { FakeBackend } from "../../../src/backend/fake";
import { fakePeople } from "../../../src/backend/fake";
import { seedChats } from "../../../src/backend/fake/chats";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { useAttachments } from "../../../src/features/conversation/attach/useAttachments";
import { Composer } from "../../../src/features/conversation/composer/Composer";
import { sendStatus } from "../../../src/features/conversation/composer/sendStatus";
import { useComposer } from "../../../src/features/conversation/composer/useComposer";
import { Timeline, type TimelineRow } from "../../../src/features/conversation/timeline/Timeline";
import { useConversationWindow } from "../../../src/features/conversation/timeline/useConversationWindow";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import { PaneHeader } from "../../../src/shell/headers";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import { Avatar, IconButton, ListRow } from "../../../src/ui";
import "../timeline/timeline.css";
import "../composer/composer.css";

declare global {
  interface Window {
    chosen: string | null;
  }
}

const params = new URLSearchParams(window.location.search);
const self = fakePeople[0]?.accountIdHex ?? "";
const backend: FakeBackend = fakeBackendFromUrl(window.location.search);
const title = params.get("chat") ?? "Weekend trip";
const chats = seedChats(self);
const groupIdHex = chats.find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
Object.assign(window, { fake: backend, group: groupIdHex, chosen: null });

function Bubble({ row: { message } }: { row: TimelineRow }) {
  const { timeline } = message;
  const status = sendStatus(timeline);
  return (
    <div className={status === "received" ? "bubble" : "bubble bubble-own"} data-testid="bubble" data-status={status}>
      {timeline.media.length > 0 && <strong data-testid="bubble-media">{`📎 ${timeline.media.length}`}</strong>}
      <span style={{ whiteSpace: "pre-wrap" }}>{timeline.plaintext}</span>
    </div>
  );
}

function Pane({ scopeId }: { scopeId: string }) {
  const open = useConversationWindow({ scopeId, groupIdHex });
  const composing = useComposer({ open, scopeId, accountIdHex: self, groupIdHex });
  const choose = (option: string) => () => {
    window.chosen = option;
  };
  const attachments = useAttachments({
    composing,
    scopeId,
    groupIdHex,
    phone: params.has("phone-media"),
    mediaEnabled: !params.has("no-media"),
    handlers: {
      ...(params.has("others") && { poll: choose("poll") }),
      ...(params.has("more") && { location: choose("location"), contact: choose("contact") }),
    },
  });
  // Where other tasks put theirs.
  const button = (icon: "camera" | "mic", label: string) => <IconButton icon={icon} label={label} />;
  return (
    <>
      <PaneHeader>
        <Avatar name={title} size={40} />
        <h2 style={{ fontSize: 17, fontWeight: 600 }}>{title}</h2>
      </PaneHeader>
      <div
        className="attach-drop-target"
        style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}
        data-testid="drop-target"
        {...attachments.dropTarget}
      >
        <Timeline open={composing.open} renderMessage={(row) => <Bubble row={row} />} onVisible={composing.onVisible} />
        <Composer
          composing={composing}
          leading={attachments.button}
          attachments={attachments.composer}
          idle={<>{button("camera", "Take a photo")}{button("mic", "Record a voice message")}</>}
        />
        {attachments.dropOverlay}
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
