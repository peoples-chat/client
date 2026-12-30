// SPDX-License-Identifier: AGPL-3.0-only
// The app's own screens, for the tests of new groups and invitations. Besides what fakeBackendFromUrl takes:
//   ?people=none   nobody is known
//   ?admin         the account is an admin of the group it is invited to; ?admin=only the only one
//   ?request       the chat of two "Ana" is a request
// Tests reach the fake back end as `window.fake`.
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import "../../../src/app/theme/theme";
import { BackendProvider } from "../../../src/backend/context";
import { createFakeBackend, fakePeople, ok } from "../../../src/backend/fake";
import { seedChats } from "../../../src/backend/fake/chats";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";

const params = new URLSearchParams(window.location.search);
const overrides = params.get("people") === "none" ? { contacts: async () => ok([]), knownPeople: async () => ok([]) } : {};
const backend = fakeBackendFromUrl(window.location.search, createFakeBackend(overrides));
// Initials, as the design draws people.
backend.avatarUrl = () => "";
Object.assign(window, { fake: backend });

const [person, other] = fakePeople;
if (!person || !other) throw new Error("The fake knows too few people");
const { accountIdHex } = person;
// "Ana", the chat of two with the second person, is a request from them.
if (params.has("request")) {
  const ana = seedChats(accountIdHex).find(({ row }) => row.title === "Ana");
  backend.setInvited(accountIdHex, ana?.row.groupIdHex ?? "", other.accountIdHex);
}
if (params.has("admin")) {
  const invited = seedChats(accountIdHex).find(({ row }) => row.pendingConfirmation);
  const admins = params.get("admin") === "only" ? [accountIdHex] : [accountIdHex, other.accountIdHex];
  backend.setGroupAdmins(accountIdHex, invited?.row.groupIdHex ?? "", admins);
}
const self = { accountRef: accountIdHex, accountIdHex, displayName: "Emil Dahl", signedOut: false };

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <App accounts={{ load: async () => [self] }} />
  </BackendProvider>,
);
