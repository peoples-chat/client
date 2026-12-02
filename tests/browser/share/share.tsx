// SPDX-License-Identifier: AGPL-3.0-only
// The app on an Android phone that another app shared something with, for the browser tests of #258. Its chat pane is the
// composer with its attachments, as the attach page (#236) has it, since the app's pane has no conversation yet. Besides
// what fromUrl.ts understands, the address says:
//   ?shared=text     a text only; else a photo, a PDF and a text
//   ?unreadable      one more file was shared that could not be read
// The test has the back end as `backend` and the phone's share sheet and picker as `share`.
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import { BackendProvider } from "../../../src/backend/context";
import { createFakeBackend, type FakeBackend, fakePhone } from "../../../src/backend/fake";
import { type FakeShare, fakeShare } from "../../../src/backend/fake/areas/share";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { useChatScope } from "../../../src/features/chats/useChats";
import { useAttachments } from "../../../src/features/conversation/attach/useAttachments";
import { Composer } from "../../../src/features/conversation/composer/Composer";
import { useComposer } from "../../../src/features/conversation/composer/useComposer";
import { Timeline } from "../../../src/features/conversation/timeline/Timeline";
import { useConversationWindow } from "../../../src/features/conversation/timeline/useConversationWindow";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import { PaneHeader } from "../../../src/shell/headers";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import "../timeline/timeline.css";
import "../composer/composer.css";

declare global {
  interface Window {
    backend: FakeBackend;
    share: FakeShare;
  }
}

const params = new URLSearchParams(window.location.search);
const textOnly = params.get("shared") === "text";
const share = fakeShare({
  incoming: {
    text: "Look at this place https://example.com/cabin",
    files: textOnly
      ? []
      : [
          { path: "/picked/in-1/cabin.jpg", fileName: "cabin.jpg", mediaType: "image/jpeg", byteCount: 1_800_000 },
          { path: "/picked/in-2/route.pdf", fileName: "route.pdf", mediaType: "application/pdf", byteCount: 240_000 },
        ],
    failed: params.has("unreadable") ? 1 : 0,
  },
});
const phone = fakePhone({ system: "android", biometry: "none", share });
const backend = fakeBackendFromUrl(window.location.search, createFakeBackend({}, { phone }));
backend.avatarUrl = () => "";
Object.assign(window, { backend, share });

function Conversation({ scopeId, accountIdHex, groupIdHex }: { scopeId: string; accountIdHex: string; groupIdHex: string }) {
  const open = useConversationWindow({ scopeId, groupIdHex });
  const composing = useComposer({ open, scopeId, accountIdHex, groupIdHex });
  const attachments = useAttachments({ composing, scopeId, groupIdHex });
  return (
    <>
      <PaneHeader>{null}</PaneHeader>
      <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
        <Timeline open={composing.open} renderMessage={() => null} onVisible={composing.onVisible} />
        <Composer composing={composing} leading={attachments.button} attachments={attachments.composer} />
      </div>
    </>
  );
}

function Pane({ id }: { id: string }) {
  const { state } = useChatScope();
  if (state.status !== "ready" || !state.data) return null;
  return <Conversation key={id} scopeId={state.data.scopeId} accountIdHex={state.data.accountIdHex} groupIdHex={id} />;
}

const screens: Screens = { ...appScreens, sections: { ...appScreens.sections, chats: { ...appScreens.sections.chats, Pane } } };

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <App screens={screens} accounts={backendAccounts(backend)} />
  </BackendProvider>,
);
