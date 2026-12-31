// SPDX-License-Identifier: AGPL-3.0-only
// The composer under the timeline in the shell, with stand-ins for the chat list and the bubbles that other tasks build.
// Besides what fromUrl.ts understands, the address says:
//   ?chat=Weekend%20trip   the chat that is open (the default)
// Tests reach the fake back end as `window.fake`, the open chat as `window.group` and its composer as `window.composer`.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { useApp, useNavigation } from "../../../src/app/context";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import { BackendProvider, useBackend } from "../../../src/backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../../src/backend/fake";
import { seedChats } from "../../../src/backend/fake/chats";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { OutgoingNotices } from "../../../src/features/conversation/attach/OutgoingNotices";
import { Composer, type ComposerHandle, FailedSendDialog } from "../../../src/features/conversation/composer/Composer";
import { useComposer } from "../../../src/features/conversation/composer/useComposer";
import { Timeline, type TimelineHandle, type TimelineRow } from "../../../src/features/conversation/timeline/Timeline";
import { useConversationWindow } from "../../../src/features/conversation/timeline/useConversationWindow";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import { PaneHeader } from "../../../src/shell/headers";
import { useLayout } from "../../../src/shell/layout";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import { Avatar, IconButton, ListRow } from "../../../src/ui";
import "../timeline/timeline.css";
import "./composer.css";

declare global {
  interface Window {
    /** The ids of the messages on the screen. */
    shownIds: string[];
    /** What Delete hid for the user only: the action model that does it is not in this stand-in. */
    deletedForMe: string[];
  }
}

const params = new URLSearchParams(window.location.search);
const self = fakePeople[0]?.accountIdHex ?? "";
const members = ["Ana", "Ben", "Carla", "Dan"];
const given = createFakeBackend({
  // The fake's groups have no names of their own here.
  async groupRoster(_, groupIdHex) {
    return {
      status: "ok",
      data: {
        groupIdHex,
        epoch: "1",
        rosterRevision: "1",
        selfMembership: "member",
        memberCount: members.length + 1,
        lifecycleState: "stable",
        members: fakePeople.map(({ accountIdHex, npub }, index) => ({
          memberIdHex: accountIdHex,
          account: null,
          local: index === 0,
          isAdmin: index === 0,
          isSelf: index === 0,
          npub,
          displayName: members[index - 1] ?? "Me",
          deviceCount: 1,
        })),
      },
    };
  },
});
const backend: FakeBackend = fakeBackendFromUrl(window.location.search, given);
const title = params.get("chat") ?? "Weekend trip";
const chats = seedChats(self);
const groupIdHex = chats.find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
window.fake = backend;
window.group = groupIdHex;
window.deletedForMe = [];

function Bubble({
  row: { message, cluster, identities },
  onFailed,
  onReply,
}: {
  row: TimelineRow;
  onFailed: (id: string) => void;
  onReply: (id: string) => void;
}) {
  const { timeline } = message;
  const status = timeline.delivery;
  const name = identities.get(timeline.sender)?.displayName;
  const block = timeline.body.blocks[0];
  const shown = block?.type === "paragraph" ? block.runs.map((run) => run.text).join("") : timeline.plaintext;
  return (
    <div className={status === "received" ? "bubble" : "bubble bubble-own"} data-testid="bubble" data-status={status}>
      {status === "received" && cluster.startsCluster && <strong>{name}</strong>}
      {timeline.replyPreview && <span className="bubble-quote">{timeline.replyPreview.plaintext}</span>}
      <span style={{ whiteSpace: "pre-wrap" }}>{shown}</span>
      {status === "failed" ? (
        <button type="button" data-testid="failed" onClick={() => onFailed(timeline.messageIdHex)}>
          Not sent
        </button>
      ) : (
        <small>{status === "received" ? "" : status}</small>
      )}
      {status === "received" && (
        <button type="button" className="bubble-reply" data-testid="reply" onClick={() => onReply(timeline.messageIdHex)}>
          Reply
        </button>
      )}
    </div>
  );
}

function Pane({ scopeId }: { scopeId: string }) {
  const { columns } = useLayout();
  const open = useConversationWindow({ scopeId, groupIdHex });
  const composing = useComposer({ open, scopeId, accountIdHex: self, groupIdHex });
  const timeline = useRef<TimelineHandle>(null);
  const composer = useRef<ComposerHandle>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [claimOpenFocus] = useState(() => {
    let opening = true;
    return () => {
      const first = opening;
      opening = false;
      return first;
    };
  });
  // Where other tasks put theirs.
  const button = (icon: "plus" | "camera" | "mic" | "smile", label: string) => <IconButton icon={icon} label={label} />;
  return (
    <>
      <PaneHeader>
        <Avatar name={title} size={40} />
        <h2 style={{ fontSize: 17, fontWeight: 600 }}>{title}</h2>
      </PaneHeader>
      <Timeline
        ref={timeline}
        open={composing.open}
        renderMessage={(row) => (
          <Bubble row={row} onFailed={setFailed} onReply={(id) => composing.model.setReply(id)} />
        )}
        onVisible={(ids) => {
          window.shownIds = ids;
          composing.onVisible(ids);
        }}
      />
      <Composer
        ref={composer}
        composing={composing}
        onSent={() => timeline.current?.showLatest()}
        // As the conversation does: the chat opens with this composer (U16).
        claimOpenFocus={claimOpenFocus}
        leading={button("plus", "Add an attachment")}
        trailing={columns === 2 ? <>{button("smile", "Emoji and stickers")}{button("mic", "Record a voice message")}</> : undefined}
        idle={<>{button("camera", "Take a photo")}{button("mic", "Record a voice message")}</>}
      />
      {failed !== null && (
        <FailedSendDialog
          composing={composing}
          messageIdHex={failed}
          deleteForMe={(id) => window.deletedForMe.push(id)}
          onClose={() => setFailed(null)}
        />
      )}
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

// A message that failed on its way is told as in the app.
const screens: Screens = { Overlay: OutgoingNotices, sections: { ...appScreens.sections, chats: { List, Pane: Scoped } } };

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <App screens={screens} accounts={backendAccounts(backend)} />
  </BackendProvider>,
);
