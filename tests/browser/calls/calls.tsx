// SPDX-License-Identifier: AGPL-3.0-only
// The app with the design's chats, so that Astrid Holm calls as on boards 1.7.2 and 1.7.3, for the browser tests of the
// call screens (#995), video (#998) and group calls in Familien (#1013).
// `?call=incoming|answered|failed|video|incoming-video|group|group-joinable|group-full` plays a call
// (src/backend/fake/fromUrl.ts); `window.fake.calling` plays the other people from a test.
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { appScreens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import { BackendProvider } from "../../../src/backend/context";
import { createFakeBackend, fakePeople, fakePhone } from "../../../src/backend/fake";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { designCallLog } from "../../../src/features/calls/log/fixtures";
import { designChats } from "../../../src/features/chats/fixtures";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";

// `?phone` (or `?phone=android`): a phone, whose call plugin rings and moves the sound (#1000).
const params = new URLSearchParams(window.location.search);
const phone = params.has("phone") ? fakePhone(params.get("phone") === "android" ? { system: "android", biometry: "none" } : {}) : null;
const backend = fakeBackendFromUrl(window.location.search, createFakeBackend({}, { seedChats: () => designChats(), phone }));
Object.assign(window, { fake: backend });
// `?calllog`: the calls of boards 1.7.1 and 2.1.6 are in the log (#999).
if (new URLSearchParams(window.location.search).has("calllog")) backend.calling.log(designCallLog());

const [person] = fakePeople;
if (!person) throw new Error("The fake has no people");
const self = {
  accountRef: person.accountIdHex,
  accountIdHex: person.accountIdHex,
  displayName: "Emil Dahl",
  pictureUrl: null,
  signedOut: false,
};

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <App screens={appScreens} accounts={{ load: async () => [self] }} />
  </BackendProvider>,
);
