// SPDX-License-Identifier: AGPL-3.0-only
// A direct chat with voice messages, the composer with its attachments and the mic, as the app puts it together. Besides what
// fromUrl.ts understands, the address says:
//   ?mic=denied     the microphone is not allowed
//   ?mic=broken     the microphone cannot start
//   ?no-media       the conversation cannot take media
// Tests reach the fake back end as `window.fake`, the open chat as `window.group` and the microphone as `window.mic`.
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
import { useAttachments } from "../../../src/features/conversation/attach/useAttachments";
import { Composer } from "../../../src/features/conversation/composer/Composer";
import { useComposer } from "../../../src/features/conversation/composer/useComposer";
import { useMessageActions } from "../../../src/features/conversation/messages/actions";
import { Message } from "../../../src/features/conversation/messages/Message";
import { loadedIn } from "../../../src/features/conversation/messages/rules";
import { Timeline, type TimelineHandle, type TimelineRow } from "../../../src/features/conversation/timeline/Timeline";
import { useConversationWindow } from "../../../src/features/conversation/timeline/useConversationWindow";
import { self } from "../../../src/features/media/fixtures";
import { useMedia } from "../../../src/features/media/useMedia";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import { fakeMicrophone, spokenWav, voiceEvents } from "../../../src/features/voice/fixtures";
import { useVoice } from "../../../src/features/voice/useVoice";
import { PaneHeader } from "../../../src/shell/headers";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import { Avatar, ListRow } from "../../../src/ui";

const params = new URLSearchParams(window.location.search);
const backend = fakeBackendFromUrl(window.location.search);
const title = "Ana";
const groupIdHex = seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const failure = params.get("mic");
const microphone = fakeMicrophone({ failure: failure === "denied" ? "permissionDenied" : failure === "broken" ? "startFailed" : null });
Object.assign(window, { fake: backend, group: groupIdHex, mic: microphone });

// What came is spoken; nine seconds of it, and four of what was sent.
const sounds = new Map<number, string>();
const soundOf = (seconds: number) => {
  let url = sounds.get(seconds);
  if (!url) {
    url = URL.createObjectURL(spokenWav(seconds));
    sounds.set(seconds, url);
  }
  return url;
};
/** The messages that were sent here, by their id. */
const sentHere = new Set<string>();
const fakeUrl = backend.attachmentUrl;
backend.attachmentUrl = (scopeId, group, target, reference, mediaType) => {
  if (mediaType.startsWith("audio/")) return soundOf(sentHere.has(target.messageIdHex) ? 4 : 9);
  return fakeUrl(scopeId, group, target, reference, mediaType);
};

function Pane({ scopeId }: { scopeId: string }) {
  const open = useConversationWindow({ scopeId, groupIdHex });
  const composing = useComposer({ open, scopeId, accountIdHex: self, groupIdHex });
  const timeline = useRef<TimelineHandle>(null);
  const acting = useActing({ composing, scopeId, accountIdHex: self, groupIdHex, group: false });
  const actions = useMessageActions(acting.bubble);
  const media = useMedia({ open: acting.open, scopeId, accountIdHex: self, groupIdHex, showMessage: (id) => timeline.current?.showMessage(id) });
  const mediaEnabled = !params.has("no-media");
  const attachments = useAttachments({ composing, scopeId, groupIdHex, mediaEnabled });
  const showLatest = () => timeline.current?.showLatest();
  const voice = useVoice({ composing, attachments, scopeId, mediaEnabled, microphone, onSent: showLatest });
  const message = (row: TimelineRow) => (
    <Message
      {...row}
      ownAccountIdHex={self}
      group={false}
      actions={actions}
      parts={{ attachments: media.attachments, text: media.text }}
      loaded={loadedIn(acting.open.state.window?.messages)}
    />
  );
  return (
    <>
      <PaneHeader>
        <Avatar name={title} size={40} />
        <h2 style={{ fontSize: 17, fontWeight: 600 }}>{title}</h2>
      </PaneHeader>
      <div className="attach-drop-target" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }} {...attachments.dropTarget}>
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
          onSent={showLatest}
          leading={attachments.button}
          attachments={attachments.composer}
          trailing={voice.trailing}
          idle={voice.idle}
          takeover={voice.takeover}
        />
        </ActionFooter>
        {attachments.dropOverlay}
      </div>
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
      const answer = await commands.activateAccountScope(self);
      if (answer.status !== "ok") return;
      await commands.setMediaConnectivity(true);
      backend.setUnread(groupIdHex, 0);
      for (const event of voiceEvents()) {
        const id = backend.receiveEvent(groupIdHex, event);
        if (event.timeline.sender === self) sentHere.add(id);
      }
      setScopeId(answer.data.scopeId);
    })();
  }, [commands]);
  return scopeId === null ? null : <Pane scopeId={scopeId} />;
}

function List() {
  const { navigation } = useApp();
  return <ListRow label={title} avatar={<Avatar name={title} size={48} />} data-testid="open-chat" onClick={() => navigation.select(groupIdHex)} />;
}

const screens: Screens = { sections: { ...appScreens.sections, chats: { List, Pane: Scoped } } };

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <App screens={screens} accounts={backendAccounts(backend)} />
  </BackendProvider>,
);
