// SPDX-License-Identifier: AGPL-3.0-only
// The chat list on its own account, for the browser tests:
//   ?chats=none        a new account; ?chats=archived one with everything archived; ?chats=500 that many groups
//   ?first             the first steps that other tasks build lead nowhere yet
// and what fakeBackendFromUrl takes.
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import { BackendProvider } from "../../../src/backend/context";
import { createFakeBackend, fakePeople } from "../../../src/backend/fake";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { ChatList } from "../../../src/features/chats/ChatList";
import { designChats, fakeChat, manyChats } from "../../../src/features/chats/fixtures";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";

const params = new URLSearchParams(window.location.search);
const asked = params.get("chats");

function seedChats() {
  if (asked === "none") return [];
  if (asked === "archived") return [fakeChat({ title: "Old flat", message: "Bye", row: { archived: true } }, 1)];
  return asked === null ? designChats() : manyChats(Number(asked));
}

const backend = fakeBackendFromUrl(window.location.search, createFakeBackend({}, { seedChats }));
// Tests change chats from outside, as another person's message would.
Object.assign(window, { fake: backend });

const firstSteps = params.has("first") ? { invite: () => {}, linkDevice: () => {} } : undefined;
const screens: Screens = {
  sections: {
    ...appScreens.sections,
    chats: {
      ...appScreens.sections.chats,
      List: ({ collapsed }) => <ChatList collapsed={collapsed} firstSteps={firstSteps} />,
    },
  },
};

const [person] = fakePeople;
if (!person) throw new Error("The fake has no people");
const self = { accountRef: person.accountIdHex, accountIdHex: person.accountIdHex, displayName: "Emil Dahl", signedOut: false };

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <App screens={screens} accounts={{ load: async () => [self] }} />
  </BackendProvider>,
);
