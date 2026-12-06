// SPDX-License-Identifier: AGPL-3.0-only
// A conversation with pictures, albums, films, GIFs and files, as the app puts it together. Besides what fromUrl.ts
// understands, the address says:
//   ?offline     nothing is downloaded by itself
//   ?blank       pictures that cannot be shown
//   ?upright     two more films filmed upright: one with the size a sender gives it (#961), one without
// Tests reach the fake back end as `window.fake`, the open chat as `window.group` and the messages as `window.media`.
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
import { Composer } from "../../../src/features/conversation/composer/Composer";
import { useComposer } from "../../../src/features/conversation/composer/useComposer";
import { useMessageActions } from "../../../src/features/conversation/messages/actions";
import { Message } from "../../../src/features/conversation/messages/Message";
import { loadedIn } from "../../../src/features/conversation/messages/rules";
import { Timeline, type TimelineHandle, type TimelineRow } from "../../../src/features/conversation/timeline/Timeline";
import { useConversationWindow } from "../../../src/features/conversation/timeline/useConversationWindow";
import { ana, fakeReference, mediaEvents, self, withMedia } from "../../../src/features/media/fixtures";
import { useMedia } from "../../../src/features/media/useMedia";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import { PaneHeader } from "../../../src/shell/headers";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import { Avatar, ListRow } from "../../../src/ui";

declare global {
  interface Window {
    media: string[];
  }
}

const params = new URLSearchParams(window.location.search);
const backend = fakeBackendFromUrl(window.location.search);
const title = "Book club";
const groupIdHex = seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
Object.assign(window, { fake: backend, group: groupIdHex, media: [] });

/** A landscape that has the size the message says, so that what is drawn can be seen. */
function landscape(seed: number, width: number, height: number) {
  const sky = ["#9cc3ea", "#f6c28b", "#c9b8e8"][seed % 3];
  const drawing = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 16 9" preserveAspectRatio="none">
<rect width="16" height="9" fill="${sky}"/><circle cx="${4 + (seed % 7)}" cy="3" r="1.3" fill="#fff6c8"/>
<path d="M0 6.5 Q4 4.5 8 6 T16 5.5 V9 H0Z" fill="#3a6647"/><path d="M0 8 Q5 6.5 10 7.6 T16 7.2 V9 H0Z" fill="#2c5237"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(drawing)}`;
}

/** A second of film, made here. */
async function film(): Promise<string | null> {
  if (typeof MediaRecorder === "undefined") return null;
  const canvas = Object.assign(document.createElement("canvas"), { width: 320, height: 180 });
  const context = canvas.getContext("2d");
  if (!context) return null;
  const recorder = new MediaRecorder(canvas.captureStream(25), { mimeType: "video/webm" });
  const parts: Blob[] = [];
  recorder.ondataavailable = (event) => parts.push(event.data);
  const done = new Promise((resolve) => (recorder.onstop = resolve));
  recorder.start();
  for (let frame = 0; frame < 25; frame += 1) {
    context.fillStyle = "#3a6647";
    context.fillRect(0, 0, 320, 180);
    context.fillStyle = "#d4a53a";
    context.fillRect(frame * 12, 60, 40, 60);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  recorder.stop();
  await done;
  return URL.createObjectURL(new Blob(parts, { type: "video/webm" }));
}

const filmUrl = film().catch(() => null);
const fakeUrl = backend.attachmentUrl;
let filmAddress: string | null = null;
backend.attachmentUrl = (scopeId, group, target, reference, mediaType) => {
  if (params.has("blank") && mediaType.startsWith("image/")) return "data:image/png,broken";
  if (mediaType === "image/jpeg") {
    const message = backend.calls("attachmentLocalAssets").length;
    return landscape(target.attachmentIndex + message, 1600, 900);
  }
  if (mediaType.startsWith("video/") && filmAddress) return filmAddress;
  return fakeUrl(scopeId, group, target, reference, mediaType);
};

function Pane({ scopeId }: { scopeId: string }) {
  const open = useConversationWindow({ scopeId, groupIdHex });
  const composing = useComposer({ open, scopeId, accountIdHex: self, groupIdHex });
  const timeline = useRef<TimelineHandle>(null);
  const acting = useActing({ composing, scopeId, accountIdHex: self, groupIdHex, group: true });
  const media = useMedia({
    open: acting.open,
    scopeId,
    accountIdHex: self,
    groupIdHex,
    showMessage: (id) => timeline.current?.showMessage(id),
    deleteFlow: acting.deleteFlow,
    forward: acting.forwardMessage,
  });
  const actions = useMessageActions(acting.bubble);
  const message = (row: TimelineRow) => (
    <Message
      {...row}
      ownAccountIdHex={self}
      group
      actions={actions}
      parts={{ attachments: media.attachments, text: media.text }}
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
        <Composer composing={composing} onSent={() => timeline.current?.showLatest()} onEditLast={acting.editLast} />
      </ActionFooter>
      <ActionLayer acting={acting} renderMessage={message} />
      {media.layer}
    </>
  );
}

function Scoped() {
  const { commands } = useBackend();
  const [scopeId, setScopeId] = useState<string | null>(null);
  useEffect(() => {
    void (async () => {
      filmAddress = await filmUrl;
      const answer = await commands.activateAccountScope(self);
      if (answer.status !== "ok") return;
      if (!params.has("offline")) await commands.setMediaConnectivity(true);
      backend.setUnread(groupIdHex, 0);
      const upright = params.has("upright")
        ? [
            withMedia(ana, "", fakeReference("before.mov", "video/quicktime")),
            withMedia(self, "", fakeReference("IMG_0002.MOV", "video/quicktime", { dim: "720x1280" })),
          ]
        : [];
      window.media = [...mediaEvents(), ...upright].map((event) => backend.receiveEvent(groupIdHex, event));
      setScopeId(answer.data.scopeId);
    })();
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
