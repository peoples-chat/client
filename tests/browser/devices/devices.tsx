// SPDX-License-Identifier: AGPL-3.0-only
// The app with linked devices: Settings → Devices, the sheets of linking, the chat list's banner and the unlinked notice.
// Besides what fromUrl.ts understands, the address says:
//   ?devices       this device is linked to three others: named, unnamed and inactive
//   ?signins       a new sign-in, and one from before this device
//   ?request       a device that signed in with the key asks to be linked from outside a link by code (MDK's emoji there)
//   ?setup         this device's setup just finished after a sign-in with the key: it is the new one (with ?signins and
//                  without ?devices, it is offered Link this device)
//   ?compromise    somebody else may have the key
//   ?stalled       this device cannot catch up with the others
//   ?overdue       the key package was not refreshed for a week
//   ?counts        chats that take no other device, and that hold a removed one
//   ?moves         this device moves to another device list
//   ?progress      a newly linked device is being added to chats
//   ?other         a second profile, Bo, to which a device asks to be linked
//   ?unlinked      a second profile, Bo, that another device unlinked this one from
//   ?history       the chat "Neighbours" holds history from another device, and more is coming
//   ?long          long names
//   ?sync          each chat's state for the devices (#424): one on all of them, two waiting, three closed
//   ?bringing      this new device's chats are still coming over: 7 of 12, 2 not ready (#424)
// Tests reach the fake back end as `window.fake` (the timing of its other device in a link by code as `window.linkTiming`),
// the account as `window.account`, the second as `window.bo`, the chat
// "Neighbours" as `window.neighbours`, and the store of linked devices as `window.deviceLinks`.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import type { DeviceLinkPrompt, LinkedDevice } from "../../../src/backend/backend";
import { BackendProvider } from "../../../src/backend/context";
import { fakeAccount, fakeLinkCode, fakeLinkedDevice, fakePeople, fakeSignIn } from "../../../src/backend/fake";
import { seedChats } from "../../../src/backend/fake/chats";
import type { FakeLinkedDeviceChat } from "../../../src/backend/fake/devices";
import { fakeLinkTiming } from "../../../src/backend/fake/areas/linking";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import {
  ChatHistoryReceivingNotice,
  ImportedHistoryDivider,
  importBoundary,
  type ImportedRow,
} from "../../../src/features/devices/ImportedHistory";
import { deviceLinksOf } from "../../../src/features/devices/useDeviceLinks";
import { createIdentityService } from "../../../src/features/onboarding/backendService";
import { SignInProvider, SignUpProvider } from "../../../src/features/onboarding/context";
import { createSignIn } from "../../../src/features/onboarding/setup/signIn";
import { createSignUp } from "../../../src/features/onboarding/signUp";
import { markBackedUp } from "../../../src/features/settings/account/backup";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import { PaneHeader } from "../../../src/shell/headers";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import { Avatar } from "../../../src/ui";

declare global {
  interface Window {
    account: string;
    bo: string;
    neighbours: string;
  }
}

const params = new URLSearchParams(window.location.search);
const backend = fakeBackendFromUrl(window.location.search);
const [ava, bo] = fakePeople;
const self = ava?.accountIdHex ?? "";
const second = bo?.accountIdHex ?? "";
const long = params.has("long");
const accounts = [fakeAccount(self, ava?.npub ?? "", "Emil Dahl")];
if (params.has("other")) accounts.push(fakeAccount(second, bo?.npub ?? "", "Work profile"));
if (params.has("unlinked")) {
  accounts.push({ ...fakeAccount(second, bo?.npub ?? "", "Work profile"), signedOut: true, unlinked: true });
}
backend.setAccounts(accounts);
const chats = Object.fromEntries(seedChats(self).map(({ row }) => [row.title, row.groupIdHex]));
Object.assign(window, {
  fake: backend,
  account: self,
  bo: second,
  neighbours: chats.Neighbours ?? "",
  linkTiming: fakeLinkTiming,
  // The app's store of linked devices, for what the onboarding tells it (#424).
  deviceLinks: deviceLinksOf(backend),
});

const slot = (digit: string) => digit.repeat(64);
const day = 86_400;
// 2 March 2026, 09:30 UTC, as the tests' clock.
const now = Math.floor(Date.parse("2026-03-02T09:30:00Z") / 1000);

const devices: LinkedDevice[] = [
  fakeLinkedDevice(slot("1"), {
    isThisDevice: true,
    label: long ? "The phone I carry everywhere, even to the mountains in winter" : "Phone",
    platform: "iOS",
    linkedAt: now - 120 * day,
    lastActiveAt: null,
  }),
  fakeLinkedDevice(slot("2"), {
    label: long ? "MacBook on the kitchen table next to the window with the plants" : "MacBook",
    platform: "macOS",
    linkedAt: now - 29 * day,
    linkedBySlotIdHex: slot("1"),
    lastActiveAt: now - 3 * 3600,
  }),
  fakeLinkedDevice(slot("3"), { label: "", platform: "Linux", linkedAt: now - 50 * day, lastActiveAt: now - day }),
  fakeLinkedDevice(slot("4"), {
    label: "Old tablet",
    platform: "Android",
    linkedAt: now - 200 * day,
    lastActiveAt: now - 40 * day,
    status: "inactive",
    inactive: true,
  }),
];

const comparing = (promptId: string): DeviceLinkPrompt => ({
  promptId,
  slotIdHex: slot("5"),
  requestedAt: now - 60,
  state: { type: "comparing", code: fakeLinkCode },
});

/** ?sync's chats: one on all three devices, two waiting (the book club on `bookClub` of them), three closed. */
const syncChats = (bookClub: number): FakeLinkedDeviceChat[] => [
  { groupIdHex: chats["Weekend trip"] ?? "", devicesHere: 3 },
  { groupIdHex: chats.Ana ?? "", devicesHere: 1, closed: { reason: "accountDevicesOff", activation: "eligible" } },
  { groupIdHex: chats["Book club"] ?? "", devicesHere: bookClub },
  { groupIdHex: chats.Ben ?? "", devicesHere: 1, closed: { reason: "accountDevicesOff", activation: "membersNeedUpdate" } },
  { groupIdHex: chats.Neighbours ?? "", devicesHere: 1 },
  { groupIdHex: chats["Old flat"] ?? "", devicesHere: 1, closed: { reason: "chatRelays", activation: "alreadyEnabled" } },
];

/** What the address asks for, in the accounts' own state: it outlives the scope the app opens. */
function seed() {
  const snapshot = { newDevice: null, prompts: [], moves: [], deviceGroupStalled: false, chatProgress: [] };
  backend.setDevices(self, {
    snapshot: {
      ...snapshot,
      prompts: params.has("request") ? [comparing("request-1")] : [],
      deviceGroupStalled: params.has("stalled"),
      moves: params.has("moves")
        ? [
            {
              moveId: "move-1",
              state: "joining",
              oldSiblings: [{ slotIdHex: slot("6"), label: "Old laptop", questionSuppressed: true }],
              overriddenRejectionSlots: [],
            },
          ]
        : [],
      chatProgress: [
        ...(params.has("progress") ? [{ slotIdHex: slot("2"), onNewDevice: false, total: 12, remaining: 5, closed: 0 }] : []),
        ...(params.has("bringing") ? [{ slotIdHex: slot("1"), onNewDevice: true, total: 12, remaining: 5, closed: 2 }] : []),
      ],
    },
    ...(params.has("sync") && {
      // Measured against the three active devices of ?devices.
      // An invitation not yet accepted, and a chat the account left, are not listed (docs/devices.md).
      chats: syncChats(2),
      chatsAfterCheck: syncChats(3),
    }),
    linkedDevices: params.has("devices") || params.has("stalled") ? devices : [],
    signIns: params.has("signins")
      ? [
          fakeSignIn(slot("7"), { client: "peoples.chat on Android", appearedAt: now - 2 * 3600 }),
          fakeSignIn(slot("8"), { client: "", beforeThisDevice: true, lastSeenAt: now - 3 * day, signedIn: false }),
        ]
      : [],
    compromise: params.has("compromise")
      ? [{ reason: "rejectedSignIn", slotIdHex: slot("7"), keyPackageRefHex: null, occurredAt: now - 5 * 3600 }]
      : [],
    keyPackageRefreshOverdue: params.has("overdue"),
    chatsClosed: params.has("counts") ? 2 : 0,
    leftoverChats: params.has("counts") ? 1 : 0,
    historyImports: params.has("history")
      ? [{ groupIdHex: chats.Neighbours ?? "", state: { type: "receiving", retrying: false } }]
      : [],
  });
  // The seeded chats have messages, which a device that just signed in with the key would not have yet. Backed up, so the
  // card that backs up the profile (#410, before it in the list's order) does not take the bring-chats card's place.
  if (params.has("signins")) markBackedUp(self, "file");
  if (params.has("other")) {
    backend.setDevices(second, { snapshot: { ...snapshot, prompts: [comparing("other-1")] } });
  }
}

/** A conversation of imported messages, then live ones, with the rule between. */
const history: (ImportedRow & { id: string; text: string })[] = [
  { id: "1", text: "Who brings the ladder on Saturday?", importedFrom: { deviceSlotIdHex: slot("2"), deviceLabel: "MacBook" } },
  { id: "2", text: "I can, after ten.", importedFrom: { deviceSlotIdHex: slot("2"), deviceLabel: "MacBook" } },
  { id: "3", text: "Great, see you then.", importedFrom: null },
];

function Pane({ id: groupIdHex }: { id: string }) {
  const boundary = importBoundary(history);
  const title = Object.entries(chats).find(([, id]) => id === groupIdHex)?.[0] ?? "";
  return (
    <>
      <PaneHeader>
        <Avatar name={title} icon="users" size={40} />
        <h2 style={{ flex: 1, fontSize: 17, fontWeight: 600 }}>{title}</h2>
      </PaneHeader>
      <ChatHistoryReceivingNotice groupIdHex={groupIdHex} />
      <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "12px 0" }} data-testid="history">
        {history.map((row, index) => (
          <div key={row.id}>
            {boundary?.index === index && <ImportedHistoryDivider source={boundary.source} />}
            <p style={{ margin: "0 16px", padding: "8px 12px", borderRadius: 16, background: "var(--color-bubble-in)" }}>
              {row.text}
            </p>
          </div>
        ))}
      </div>
    </>
  );
}

const screens: Screens = {
  ...appScreens,
  sections: { ...appScreens.sections, chats: { ...appScreens.sections.chats, Pane } },
};

function Seeded() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    seed();
    // As a sign-in's setup tells the store once its chats are open (src/app/ConnectedApp.tsx).
    if (params.has("setup")) deviceLinksOf(backend).noteSetupFinished(self);
    setReady(true);
  }, []);
  return ready ? <App screens={screens} accounts={signUp.accounts(signIn.accounts(backendAccounts(backend)))} /> : null;
}

// As src/app/ConnectedApp.tsx: an unlinked last profile leads to onboarding.
const signUp = createSignUp({ service: createIdentityService(backend) });
const signIn = createSignIn({ backend, linksDevices: true });

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <SignUpProvider signUp={signUp}>
      <SignInProvider signIn={signIn}>
        <Seeded />
      </SignInProvider>
    </SignUpProvider>
  </BackendProvider>,
);
