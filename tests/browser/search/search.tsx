// SPDX-License-Identifier: AGPL-3.0-only
// The chat list with the search of all messages, and a conversation with its search and its shared media, in the shell.
// Besides what fromUrl.ts understands, the address says:
//   ?chat=Book%20club   the chat the attachments and links are in (the default)
//   ?media              that chat has pictures of two months, a video, voice messages, files and links
//   ?blocked            downloads of pictures are not automatic
//   ?many=60            with ?media: that many more pictures (GIFs), from ten days ago
// Tests reach the fake back end as `window.fake`, the chat as `window.group` and the attachments' messages as `window.mediaMessages`.
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { useApp, useNavigation } from "../../../src/app/context";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import type { MediaAttachmentReference } from "../../../src/backend/backend";
import { reportConnectivity } from "../../../src/backend/attachments";
import { BackendProvider, useBackend } from "../../../src/backend/context";
import { fakePeople, type FakeBackend } from "../../../src/backend/fake";
import { described } from "../../../src/backend/fake/kinds";
import { seedChats } from "../../../src/backend/fake/chats";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { useMessageActions } from "../../../src/features/conversation/messages/actions";
import { Message } from "../../../src/features/conversation/messages/Message";
import { Timeline, type TimelineHandle } from "../../../src/features/conversation/timeline/Timeline";
import { useConversationWindow } from "../../../src/features/conversation/timeline/useConversationWindow";
import { ConversationSearchBar, ConversationSearchButton } from "../../../src/features/search/ConversationSearchBar";
import { SharedMediaLibrary } from "../../../src/features/search/SharedMediaLibrary";
import { useConversationSearch } from "../../../src/features/search/useConversationSearch";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import { useT } from "../../../src/i18n";
import { DetailsHeader, PaneHeader } from "../../../src/shell/headers";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import { Avatar, IconButton } from "../../../src/ui";

declare global {
  interface Window {
    fake: FakeBackend;
    group: string;
    mediaMessages: Record<string, string>;
  }
}

const params = new URLSearchParams(window.location.search);
const backend = fakeBackendFromUrl(window.location.search);
const self = fakePeople[0]?.accountIdHex ?? "";
const chats = seedChats(self);
const mediaTitle = params.get("chat") ?? "Book club";
const groupIdHex = chats.find(({ row }) => row.title === mediaTitle)?.row.groupIdHex ?? "";
Object.assign(window, { fake: backend, group: groupIdHex, mediaMessages: {} });

const reference = (mediaType: string, fileName: string): MediaAttachmentReference =>
  described({
    locators: [{ kind: "blossom-v1", value: `https://media.example/${fileName}` }],
    ciphertextSha256: "11".repeat(32),
    plaintextSha256: "22".repeat(32),
    nonceHex: "33".repeat(12),
    fileName,
    mediaType,
    version: "v1",
    sourceEpoch: "1",
    sourceEpochIdentity: null,
    dim: null,
    thumbhash: null,
  });

const DAY = 24 * 60 * 60;

function seedMedia() {
  const now = Math.floor(Date.now() / 1000);
  const add = (name: string, mediaType: string, fileName: string, daysAgo: number, plaintext = "") => {
    window.mediaMessages[name] = backend.receiveEvent(groupIdHex, {
      timeline: {
        plaintext,
        timelineAt: now - daysAgo * DAY,
        media: [{ type: "accepted", attachmentIndex: 0, reference: reference(mediaType, fileName) }],
      },
    });
  };
  add("older1", "image/jpeg", "harbour.jpg", 40);
  add("older2", "image/png", "map.png", 38);
  add("video", "video/mp4", "walk.mp4", 3);
  add("voice", "audio/ogg", "voice-note.ogg", 2);
  add("file", "application/pdf", "reading-list.pdf", 2);
  for (let index = 0; index < 5; index += 1) add(`photo${index}`, "image/jpeg", `photo-${index}.jpg`, 1);
  const more = Number(params.get("many") ?? 0);
  // The fake's GIF is a real raster picture, which a tile draws small; its other pictures are drawings it shows as they are.
  for (let index = 0; index < more; index += 1) add(`more${index}`, "image/gif", `more-${index}.gif`, 10);
  backend.receiveMessage(groupIdHex, "The schedule is on https://library.example/events, and the map at https://xn--bcher-kva.example");
}

function Conversation({ scopeId, id }: { scopeId: string; id: string }) {
  const { navigation } = useApp();
  const { messageTarget } = useNavigation();
  // The message a result of the search of all messages opens at.
  const [opening] = useState(() => (messageTarget?.groupIdHex === id ? messageTarget.messageIdHex : null));
  useEffect(() => {
    if (opening) navigation.clearMessageTarget();
  }, [navigation, opening]);
  const open = useConversationWindow({ scopeId, groupIdHex: id, messageIdHex: opening });
  const timeline = useRef<TimelineHandle>(null);
  const area = useRef<HTMLDivElement>(null);
  const [library, setLibrary] = useState(false);
  const actions = useMessageActions();
  const t = useT();
  const title = chats.find(({ row }) => row.groupIdHex === id)?.row.title ?? "";
  const messages = open.state.window?.messages ?? [];
  const { search, state } = useConversationSearch({
    scopeId,
    groupIdHex: id,
    navigate: (messageId) => timeline.current?.showMessage(messageId),
    latestMessageId: messages.at(-1)?.timeline.messageIdHex ?? null,
  });
  const container = useCallback(() => area.current, []);

  if (library) {
    return (
      <>
        <DetailsHeader title={t("search.shared-media")} onBack={() => setLibrary(false)} />
        <SharedMediaLibrary
          scopeId={scopeId}
          accountIdHex={self}
          groupIdHex={id}
          onGoToMessage={(messageId) => {
            setLibrary(false);
            requestAnimationFrame(() => timeline.current?.showMessage(messageId));
          }}
        />
      </>
    );
  }
  return (
    <>
      <PaneHeader
        actions={
          <>
            <ConversationSearchButton search={search} />
            <IconButton
              icon="picture"
              label={t("search.open-shared-media")}
              data-testid="open-shared-media"
              onClick={() => setLibrary(true)}
            />
          </>
        }
      >
        <Avatar name={title} icon="users" size={40} />
        <h2 style={{ fontSize: 17, fontWeight: 600 }}>{title}</h2>
      </PaneHeader>
      <ConversationSearchBar search={search} state={state} container={container} />
      <div ref={area} style={{ display: "contents" }}>
        <Timeline
          ref={timeline}
          open={open}
          renderMessage={(row) => <Message {...row} ownAccountIdHex={self} group actions={actions} />}
        />
      </div>
    </>
  );
}

let seeded = false;

function Scoped({ id }: { id: string }) {
  const { commands } = useBackend();
  const [scopeId, setScopeId] = useState<string | null>(null);
  useEffect(() => {
    void commands.activateAccountScope(self).then((answer) => {
      if (answer.status === "ok") setScopeId(answer.data.scopeId);
    });
  }, [commands]);
  return scopeId === null ? null : <Conversation key={id} scopeId={scopeId} id={id} />;
}

function Seeding() {
  const { commands } = useBackend();
  useEffect(() => {
    if (seeded) return;
    seeded = true;
    const stop = reportConnectivity(backend);
    void commands.activateAccountScope(self).then(async (answer) => {
      if (answer.status !== "ok") return;
      if (params.has("blocked")) await commands.setMediaAutoDownload(answer.data.scopeId, "image", "never");
      else await commands.setMediaAutoDownload(answer.data.scopeId, "image", "wifiAndCellular");
      if (params.has("media")) seedMedia();
    });
    return stop;
  }, [commands]);
  return null;
}

const { List } = appScreens.sections.chats;
const screens: Screens = {
  sections: {
    ...appScreens.sections,
    chats: {
      ...appScreens.sections.chats,
      List: (props) => (
        <>
          <Seeding />
          <List {...props} />
        </>
      ),
      Pane: Scoped,
    },
  },
};

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <App screens={screens} accounts={backendAccounts(backend)} />
  </BackendProvider>,
);
