// SPDX-License-Identifier: AGPL-3.0-only
// The app with its own screens and the fake's accounts, as it is once its session has a source of accounts
// (docs/account-settings.md). Besides what fromUrl.ts understands, the address says:
//   ?accounts=1   how many accounts there are
//   ?readonly     the first one has no key here
//   ?keymissing   the last one was signed out at the start, because its private key is not on this device
//   ?unread       what is unread in the others
//   ?listAccounts=hold  the screens wait for the list; ?listAccounts=fail: they do not get it
//   ?wipe=issueswhat removing an account leaves behind; ?wipe=stays: its data is still here
//   ?radio=far    the USB radio is on another preset; ?radio=none: no radio is plugged in or nearby
//   ?radio=upper  the USB radio is outside Denmark's limits; ?radioContacts=one, ?radioApply=refuse|ignore and
//                 ?contactsMove: below (#487)
//   ?airtime=ms   the airtime the radio path used this hour
//   ?tap=a,b      taps the elements with these test ids in turn (below)
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import "../../../src/app/theme/theme";
import type { AccountAttentionState, Commands, RemoteSignerHealth } from "../../../src/backend/backend";
import { BackendProvider } from "../../../src/backend/context";
import { FAKE_BLUETOOTH_PORT, FAKE_FAR_BLUETOOTH_PORT, FAKE_PHONE_USB_PORT } from "../../../src/backend/fake/areas/radio";
import {
  FAKE_OTHER_PORT,
  FAKE_RADIO_PORT,
  fakeAccount,
  fakePeople,
  fakeRadio,
  fakeRemoteSignerStatus,
} from "../../../src/backend/fake";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { SignUpProvider } from "../../../src/features/onboarding/context";
import { createFakeIdentityService } from "../../../src/features/onboarding/fakeService";
import { createSignUp } from "../../../src/features/onboarding/signUp";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";

const params = new URLSearchParams(window.location.search);
const backend = fakeBackendFromUrl(window.location.search);
const names = ["Emil Dahl", "Astrid Holm", "Jonas Kjær", "Sofie Lund", "Mikkel Østergaard"];

const count = Number(params.get("accounts") ?? 3);
backend.setAccounts(
  fakePeople.slice(0, count).map((person, index) => ({
    ...fakeAccount(person.accountIdHex, person.npub, names[index] ?? null),
    localSigning: !((params.has("readonly") || params.has("signer")) && index === 0),
    externalSigning: params.has("signer") && index === 0,
    // The start signed it out: its key is not on this device.
    ...(params.has("keymissing") && index === count - 1 ? { signedOut: true, running: false, keyMissing: true } : {}),
  })),
);

// ?signer=unreachable: a remote signer holds the first one's key, and is in that state.
const signer = params.get("signer");
const first = fakePeople[0];
if (signer && first) {
  const page = { url: "https://signer.example/check?token=t", host: "signer.example", requestId: "r1" };
  backend.setRemoteSignerUser(first.accountIdHex);
  backend.setRemoteSignerStatus(first.accountIdHex, fakeRemoteSignerStatus(signer as RemoteSignerHealth, page));
}

const unread: AccountAttentionState[] = [
  { type: "ready", unreadCount: 0, unreadMentionCount: 0, unreadConversations: 0, attentionOnlyConversations: 0, hasUnread: false, badgeCount: 0 },
  { type: "ready", unreadCount: 120, unreadMentionCount: 0, unreadConversations: 3, attentionOnlyConversations: 0, hasUnread: true, badgeCount: 120 },
  { type: "unavailable", reason: "readFailed" },
];
if (params.has("unread")) {
  backend.commands.openAccountAttention = async (channel) =>
    backend.openSubscription(null, channel, {
      accounts: fakePeople.slice(0, count).map(({ accountIdHex }, index) => ({
        accountIdHex,
        state: unread[index] ?? (unread[0] as AccountAttentionState),
      })),
      applicationBadgeCount: null,
    });
}

// ?radio=far: the radio on the USB port is on another preset than the EU/UK (Narrow) the app expects (#1031).
if (params.get("radio") === "far") {
  backend.radio.plug(FAKE_RADIO_PORT, {
    ...fakeRadio,
    name: "Far radio",
    frequencyKhz: 869_525,
    bandwidthHz: 250_000,
    spreadingFactor: 11,
    codingRate: 5,
  });
}
// ?radio=upper: the USB radio is on 869.9 MHz at 22 dBm, above Denmark's 25 mW there (#487).
if (params.get("radio") === "upper") {
  backend.radio.plug(FAKE_RADIO_PORT, { ...fakeRadio, name: "Upper radio", frequencyKhz: 869_900 });
}
// ?radioContacts=one: only one contact has a MeshCore radio, too few for a consensus (#487).
if (params.get("radioContacts") === "one") backend.radio.setContactRadio(fakePeople[1]?.accountIdHex ?? "", false);
// ?radioApply=refuse: the radio refuses new settings; ?radioApply=ignore: it says yes and keeps its own (#487).
const radioApply = params.get("radioApply");
if (radioApply === "refuse" || radioApply === "ignore") backend.radio.onSettings(radioApply);
// ?contactsMove: a button outside the app, `harness-contacts-move`, moves the contacts' radios to the preset of
// ?radio=far, as their new records would (#487).
if (params.has("contactsMove")) {
  const move = document.createElement("button");
  move.textContent = "Contacts move";
  move.dataset.testid = "harness-contacts-move";
  move.style.cssText = "position:fixed;left:0;bottom:0;opacity:0.01;z-index:-1";
  move.onclick = () =>
    backend.radio.setContactPreset({ frequencyKhz: 869_525, bandwidthHz: 250_000, spreadingFactor: 11, codingRate: 5 });
  document.body.append(move);
}
// ?radioDrop: a button outside the app, `harness-radio-drop`, has the paired Bluetooth radio drop its link and come back,
// for the radio log (#498).
if (params.has("radioDrop")) {
  const drop = document.createElement("button");
  drop.textContent = "Radio drops";
  drop.dataset.testid = "harness-radio-drop";
  drop.style.cssText = "position:fixed;left:0;bottom:0;opacity:0.01;z-index:-1";
  drop.onclick = () => {
    backend.radio.unplug(FAKE_BLUETOOTH_PORT);
    backend.radio.plug(FAKE_BLUETOOTH_PORT, fakeRadio);
  };
  document.body.append(drop);
}
// ?airtime=12400: the app used this many milliseconds of the hour's airtime, the oldest of it freeing up in 23 minutes
// (#1071).
const airtime = Number(params.get("airtime") ?? 0);
if (airtime > 0) backend.radio.setAirtime(airtime, Date.now() + 23 * 60_000);
// ?radio=none: no radio is plugged in, or near the phone (#1043), or on its USB port (#1072).
if (params.get("radio") === "none") {
  for (const port of [FAKE_RADIO_PORT, FAKE_OTHER_PORT, FAKE_BLUETOOTH_PORT, FAKE_FAR_BLUETOOTH_PORT, FAKE_PHONE_USB_PORT]) {
    backend.radio.unplug(port);
  }
}

// ?push=wss://relay…: the build names a push server that reads from this relay (Relays and servers, #1057).
const push = params.get("push");
if (push) backend.setPushServer(push);

const wipe = params.get("wipe");
if (wipe) {
  const remove = backend.commands.removeAccount;
  const changed: Commands["removeAccount"] = async (accountRef) => {
    if (wipe === "stays") return { status: "ok", data: { removed: false, outcome: null, next: { type: "stay" } } };
    const answer = await remove(accountRef);
    if (answer.status === "error") return answer;
    return {
      status: "ok",
      data: {
        ...answer.data,
        outcome: {
          groupsLeft: 1,
          groupLeaveFailures: ["a1", "b2", "c3", "d4", "e5"].map((byte) => ({ groupIdHex: byte.repeat(16), reason: "r" })),
          keyPackagesDeleted: 2,
          keyPackageFailures: [],
          localCleanup: { completed: false, reason: "r" },
          groupsLeftToSiblings: 2,
          siblingsNotReached: true,
        },
      },
    };
  };
  backend.commands.removeAccount = changed;
}

// The session has read the accounts by then; only the screens' own reads wait or fail.
const source = { load: backendAccounts(backend).load };
const reads = params.get("listAccounts");
if (reads) {
  const list = backend.commands.listAccounts;
  const session = { ...backend, commands: { ...backend.commands, listAccounts: list } };
  source.load = backendAccounts(session).load;
  backend.commands.listAccounts = () =>
    reads === "hold" ? new Promise(() => {}) : Promise.resolve({ status: "error", error: { code: "StorageBusy", details: "" } });
}

const service = createFakeIdentityService();
const signUp = createSignUp({ service });

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <SignUpProvider signUp={signUp}>
      <App accounts={signUp.accounts(source)} />
    </SignUpProvider>
  </BackendProvider>,
);

// ?tap=chat-list-profile,switcher-settings,settings-radio  taps these test ids in turn, each once it is there: to reach a page in a browser
// nothing can tap, such as Safari on the iOS simulator (#1044).
const taps = params.get("tap")?.split(",").filter(Boolean) ?? [];
void (async () => {
  for (const id of taps) {
    for (let tries = 0; tries < 100; tries += 1) {
      const element = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      if (element) {
        element.click();
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
})();
