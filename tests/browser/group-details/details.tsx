// SPDX-License-Identifier: AGPL-3.0-only
// The app's own screens, for the tests of a group's details. Besides what fakeBackendFromUrl takes:
//   ?members=many   the groups have eight more members, for the search and See all
//   ?names=none     the group's details name no member: the screen finds the names itself
// Tests reach the fake back end as `window.fake`.
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import "../../../src/app/theme/theme";
import { BackendProvider } from "../../../src/backend/context";
import { createFakeBackend, fakePeople } from "../../../src/backend/fake";
import { npub } from "../../../src/backend/fake/fixtures";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";

const params = new URLSearchParams(window.location.search);
const backend = fakeBackendFromUrl(window.location.search, createFakeBackend());
// Initials, as the design draws people; a group's picture is the last one sent.
let groupPicture = "";
const { updateGroupImage } = backend.commands;
backend.commands.updateGroupImage = async (scopeId, groupIdHex, data, mediaType) => {
  const answer = await updateGroupImage(scopeId, groupIdHex, data, mediaType);
  if (answer.status === "ok") groupPicture = `data:${mediaType};base64,${data}`;
  return answer;
};
backend.avatarUrl = (path) => (path.includes("/asset/") ? groupPicture : "");
Object.assign(window, { fake: backend });

if (params.get("members") === "many") {
  const names = ["Astrid Holm", "Jonas Kjær", "Sofie Lund", "Mikkel Østergaard", "Lars Berg", "Ida Friis", "Karl Moe", "Nora Vik"];
  const many = names.map((displayName, index) => {
    const id = (index + 1).toString(16).padStart(64, "a");
    return { memberIdHex: id, account: null, local: false, isAdmin: false, isSelf: false, npub: npub(id), displayName, deviceCount: 1 };
  });
  const real = backend.commands.groupConversationSnapshot;
  backend.commands.groupConversationSnapshot = async (scopeId, groupIdHex) => {
    const answer = await real(scopeId, groupIdHex);
    if (answer.status !== "ok") return answer;
    const { details } = answer.data;
    return { status: "ok", data: { ...answer.data, details: { ...details, members: [...details.members, ...many] } } };
  };
}

if (params.get("names") === "none") {
  const real = backend.commands.groupConversationSnapshot;
  backend.commands.groupConversationSnapshot = async (scopeId, groupIdHex) => {
    const answer = await real(scopeId, groupIdHex);
    if (answer.status !== "ok") return answer;
    const { details } = answer.data;
    const members = details.members.map((member) => (member.isSelf ? member : { ...member, displayName: null }));
    return { status: "ok", data: { ...answer.data, details: { ...details, members } } };
  };
}

const [person] = fakePeople;
if (!person) throw new Error("The fake knows nobody");
const { accountIdHex } = person;
const self = { accountRef: accountIdHex, accountIdHex, displayName: "Emil Dahl", signedOut: false };

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <App accounts={{ load: async () => [self] }} />
  </BackendProvider>,
);
