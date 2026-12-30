// SPDX-License-Identifier: AGPL-3.0-only
// The app on a phone, for the browser tests of the lock, the scanner and links. Besides what fromUrl.ts understands:
//   ?phone=android   an Android phone; else an iPhone
//   ?computer        a computer, with no phone at all: a Mac, or `?computer=windows`, `?computer=linux`
//   ?nopasscode      the phone has no passcode
//   ?cancel          the owner cancels every prompt
//   ?camera=denied   what the system says about the camera
//   ?link=…          the link the app was opened with, on a phone or a computer
//   ?elsewhere       two other accounts have every chat
// The test has the back end as `backend`.
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import "../../../src/app/theme/theme";
import type { CameraAccess, DesktopSystem } from "../../../src/backend/backend";
import { BackendProvider } from "../../../src/backend/context";
import { createFakeBackend, fakeAccount, type FakeBackend, fakePeople, fakePhone, ok } from "../../../src/backend/fake";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { SignUpProvider } from "../../../src/features/onboarding/context";
import { createFakeIdentityService } from "../../../src/features/onboarding/fakeService";
import { createSignUp } from "../../../src/features/onboarding/signUp";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";

declare global {
  interface Window {
    backend: FakeBackend;
  }
}

const params = new URLSearchParams(window.location.search);
const android = params.get("phone") === "android";
const phone = params.has("computer") ? null : fakePhone({
  system: android ? "android" : "ios",
  biometry: android || params.has("nopasscode") ? "none" : "faceId",
  passcode: !params.has("nopasscode"),
  owner: params.has("cancel") ? "cancels" : "confirms",
  camera: (params.get("camera") ?? "notDetermined") as CameraAccess,
  link: params.get("link"),
});
const others = [1, 2].map((index) => fakePeople[index]?.accountIdHex ?? "");
const elsewhere = params.has("elsewhere")
  ? { chatLinkDestination: async () => ok({ type: "choose" as const, accountRefs: others }) }
  : {};
// A computer is opened with the link as a phone is: once.
let waiting = phone ? null : params.get("link");
const computerLink = waiting === null ? {} : {
  takeOpenedLink: async () => {
    const taken = waiting;
    waiting = null;
    return taken;
  },
};
const computer = (params.get("computer") || "macos") as DesktopSystem;
const backend = fakeBackendFromUrl(window.location.search, createFakeBackend({ ...elsewhere, ...computerLink }, { phone, computer }));
// Initials, as the design draws them.
backend.avatarUrl = () => "";
const names = ["Emil Dahl", "Emil at work", "Emil Dahl (old)"];
backend.setAccounts(
  fakePeople.slice(0, names.length).map(({ accountIdHex, npub }, index) => fakeAccount(accountIdHex, npub, names[index] ?? null)),
);
window.backend = backend;

const signUp = createSignUp({ service: createFakeIdentityService() });
createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <SignUpProvider signUp={signUp}>
      <App accounts={signUp.accounts(backendAccounts(backend))} />
    </SignUpProvider>
  </BackendProvider>,
);
