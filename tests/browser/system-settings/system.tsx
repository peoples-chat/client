// SPDX-License-Identifier: AGPL-3.0-only
// The app with one account, for the settings of relays, notifications, storage and developer tools. Besides
// what fromUrl.ts understands, the address says:
//   ?storage           attachments are kept in three chats, and the database has free pages and pictures
//   ?migration=paused  the move of old attachments: running, paused or compacting
//   ?packages          the relays have two key packages besides this device's
//   ?consent=granted   the device answered the diagnostics question: granted or declined
//   ?developer         developer tools are on
//   ?long              long names
//   ?unpublished=inbox the account has not published a relay list: nip65, inbox or both
//   ?unreachable=wss://relay.three.example  a relay of the lists does not answer (repeatable)
//   ?profiles          a second profile on the device
// Tests reach the fake back end as `window.fake`, and the chats' ids by title as `window.chats`.
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import "../../../src/app/theme/theme";
import type { AccountKeyPackage, RetainedAttachmentSummary } from "../../../src/backend/backend";
import { BackendProvider } from "../../../src/backend/context";
import { fakeAccount, fakePeople } from "../../../src/backend/fake";
import { seedChats } from "../../../src/backend/fake/chats";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import { setDeveloperMode } from "../../../src/features/settings/system/rules";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import { kindOf } from "../../../src/backend/fake/kinds";

const params = new URLSearchParams(window.location.search);
const backend = fakeBackendFromUrl(window.location.search);
const self = fakePeople[0];
const selfId = self?.accountIdHex ?? "";
const other = fakePeople[1];
backend.setAccounts([
  fakeAccount(selfId, self?.npub ?? "", "Emil Dahl"),
  ...(params.has("profiles") && other ? [fakeAccount(other.accountIdHex, other.npub, "Ana Berg")] : []),
]);
const chats = Object.fromEntries(seedChats(selfId).map(({ row }) => [row.title, row.groupIdHex]));
Object.assign(window, { fake: backend, chats });

const MB = 1_000_000;
const now = Math.floor(Date.now() / 1000);
const DAY = 86_400;
const long = params.has("long");

function attachment(
  chat: string,
  index: number,
  byteCount: number,
  mediaType: string,
  fileName: string,
  daysAgo: number,
): RetainedAttachmentSummary {
  const messageIdHex = index.toString(16).padStart(64, "a");
  return {
    groupIdHex: chats[chat] ?? "",
    target: { messageIdHex, sourceMessageIdHex: messageIdHex, attachmentIndex: 0 },
    byteCount,
    mediaType,
    fileName,
    receivedAt: now - daysAgo * DAY,
    kind: kindOf(mediaType, fileName),
  };
}

if (params.has("developer")) setDeveloperMode(selfId, true);

async function seed() {
  const answer = await backend.commands.activateAccountScope(selfId);
  if (answer.status !== "ok") return;
  const unpublished = params.get("unpublished");
  if (unpublished === "nip65" || unpublished === "both") backend.unpublishRelayList("nip65");
  if (unpublished === "inbox" || unpublished === "both") backend.unpublishRelayList("inbox");
  for (const relay of params.getAll("unreachable")) backend.setRelayStatus(relay, "offline");
  if (params.has("storage")) {
    backend.setRetainedAttachments([
      attachment("Weekend trip", 1, 182 * MB, "video/mp4", long ? `${"Trailhead at sunrise ".repeat(6)}.mov` : "Trailhead.mov", 0),
      attachment("Ana", 2, 24 * MB, "application/pdf", "Itinerary.pdf", 9),
      attachment("Weekend trip", 3, 3 * MB, "image/jpeg", "", 40),
      attachment("Ana", 4, 900_000, "audio/mp4", "", 200),
    ]);
    backend.setStorageUsage({ databaseBytes: 18 * MB, databaseFreeBytes: 6 * MB, cacheBytes: 6 * MB });
  }
  const migration = params.get("migration");
  if (migration === "running" || migration === "paused" || migration === "compacting") {
    backend.setStorageUsage({ migration, migrationBytes: migration === "compacting" ? 0 : 640 * MB });
  }
  if (params.has("packages")) {
    const id = (digit: string) => digit.repeat(64);
    const others = (["b", "c"] as const).map(
      (digit, index): AccountKeyPackage => ({
        accountIdHex: selfId,
        keyPackageId: id("1"),
        keyPackageRefHex: id(digit === "b" ? "5" : "6"),
        keyPackageEventId: id(digit),
        publishedAt: now - (index + 3) * DAY,
        keyPackageBytes: 620,
        sourceRelays: ["wss://relay.one.example", "wss://relay.two.example"],
        local: index === 0,
        relay: true,
        localState: index === 0 ? "retainedPrivateMaterial" : "notLocal",
      }),
    );
    const local = backend.commands.localAccountKeyPackages;
    const withOthers: typeof local = async (scopeId) => {
      const read = await local(scopeId);
      return read.status === "ok" ? { status: "ok", data: [...read.data, ...others] } : read;
    };
    backend.commands.localAccountKeyPackages = withOthers;
    backend.commands.refreshAccountKeyPackages = withOthers;
  }
  const consent = params.get("consent");
  if (consent === "granted" || consent === "declined") await backend.commands.setUsageDiagnosticsConsent(consent === "granted");
}

void seed().then(() =>
  createRoot(document.getElementById("root") as HTMLElement).render(
    <BackendProvider backend={backend}>
      <App accounts={backendAccounts(backend)} />
    </BackendProvider>,
  ),
);
