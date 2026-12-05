// SPDX-License-Identifier: AGPL-3.0-only
// The switch of the background connection where the notification settings (#248) will put it: under Messages, on an
// Android phone of the fake. Not part of the app; the heading and the section name are sample text.
// `?system=ios` is an iPhone, which has none. `?blocked` is an Android that does not take the service.
import { createRoot } from "react-dom/client";
import "../../../src/app/theme/theme";
import { BackendProvider } from "../../../src/backend/context";
import { createFakeBackend, fakePeople, fakePhone } from "../../../src/backend/fake";
import { KeepConnectedRow } from "../../../src/features/background/KeepConnectedRow";
import { SectionHeading, ToastHost } from "../../../src/ui";
import "../../../src/styles/tokens.css";
import "../../../src/styles/base.css";

const query = new URLSearchParams(location.search);
const system = query.get("system") === "ios" ? "ios" : "android";
// As the back end does when Android does not take the start: the choice stays off.
let blockedEnabled = true;
const blockedStatus = () => ({ status: "ok" as const, data: { available: true, enabled: blockedEnabled, notificationsAllowed: true } });
const overrides = query.has("blocked")
  ? {
      backgroundConnection: async () => blockedStatus(),
      setBackgroundConnectionEnabled: async (_account: string | null, enabled: boolean) => {
        blockedEnabled = false;
        return enabled ? { status: "error" as const, error: { code: "foregroundServiceBlocked" as const } } : blockedStatus();
      },
    }
  : {};
const backend = createFakeBackend(overrides, { phone: fakePhone({ system }) });
window.addEventListener("test:start-rejected", () => backend.emit("backgroundConnectionChanged", { stop: "startRejected" }));

const page = `
  .bg { max-width: 640px; margin: 0 auto; padding-top: 16px; }
  .bg h1 { font-size: 17px; font-weight: 600; margin: 0; padding: 12px 20px; border-bottom: 1px solid var(--color-border); }
`;

createRoot(document.getElementById("root")!).render(
  <BackendProvider backend={backend}>
    <style>{page}</style>
    <main className="bg" data-testid="settings">
      <h1>Notifications</h1>
      <SectionHeading>Messages</SectionHeading>
      <KeepConnectedRow accountRef={fakePeople[0]!.accountIdHex} />
    </main>
    <ToastHost />
  </BackendProvider>,
);
