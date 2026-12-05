// SPDX-License-Identifier: AGPL-3.0-only
// The app's own screens, for the tests of leaving, ending and recovering groups. Besides what fakeBackendFromUrl takes:
//   ?state=blocked      "Weekend trip": a leave that cannot finish
//   ?state=ending       "Neighbours" is ending; ended: it has ended; failed: the account's request to end it failed
//   ?state=blockers     "Neighbours": a member's app holds the end back
//   ?state=recovery     "Neighbours": syncing stopped, a relay refused a change, recovery failed, an offer to rejoin
//   ?state=quarantined  three groups could not be opened
//   ?state=notDelivered "Weekend trip": an invitation MDK gave up before the app listened
// Tests reach the fake back end as `window.fake`.
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import "../../../src/app/theme/theme";
import { BackendProvider } from "../../../src/backend/context";
import { createFakeBackend, fakePeople } from "../../../src/backend/fake";
import { seedChats } from "../../../src/backend/fake/chats";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";

const params = new URLSearchParams(window.location.search);
const backend = fakeBackendFromUrl(window.location.search, createFakeBackend());
backend.avatarUrl = () => "";
Object.assign(window, { fake: backend });

const [person, bo] = fakePeople as [(typeof fakePeople)[number], (typeof fakePeople)[number]];
const { accountIdHex } = person;
const groupId = (title: string) => seedChats(accountIdHex).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const neighbours = groupId("Neighbours");

function apply(state: string) {
  if (state === "blocked") {
    backend.setGroupLifecycle(accountIdHex, groupId("Weekend trip"), { leaveRequestedAtMs: 1, leaveBlocked: true });
  } else if (state === "ending") {
    backend.setGroupLifecycle(accountIdHex, neighbours, { disbanding: true, disbandRequest: { type: "pending", requestedAtMs: 1 } });
  } else if (state === "ended") {
    backend.setGroupLifecycle(accountIdHex, neighbours, { disbanded: true });
  } else if (state === "failed") {
    backend.setGroupLifecycle(accountIdHex, neighbours, { disbandRequest: { type: "failed", requestedAtMs: 1, reason: "noLongerAdmin" } });
  } else if (state === "blockers") {
    backend.setGroupLifecycle(accountIdHex, neighbours, { disbandingBlockers: [bo.accountIdHex] });
  } else if (state === "recovery") {
    backend.setGroupLifecycle(accountIdHex, neighbours, {
      convergenceParked: true,
      delivery: {
        groupIdHex: neighbours,
        owedRelayUrls: [],
        relayCount: 2,
        since: 0,
        refusedRelays: [{ relayUrl: "wss://relay.example", cause: "tooLarge", sizeClass: null }],
      },
      recovery: {
        automaticRecoveryFailed: true,
        pendingReinvites: 1,
        failedReinvites: 0,
        rejoinInvitations: [
          { welcomeIdHex: "ab".repeat(32), welcomerAccountIdHex: bo.accountIdHex, epoch: "7", localStateToken: "cd".repeat(32) },
        ],
        historyMayBeIncomplete: false,
        historyNoticeIds: [],
      },
    });
  } else if (state === "quarantined") {
    backend.setQuarantinedGroups(accountIdHex, [
      { groupIdHex: "11".repeat(16), reason: "openMlsLoadFailed", recovers: true },
      { groupIdHex: "22".repeat(16), reason: "memberValidationFailed" },
      { groupIdHex: "33".repeat(16), reason: "rewindRestoreFailed" },
    ]);
  } else if (state === "notDelivered") {
    const trip = groupId("Weekend trip");
    backend.setGroupLifecycle(accountIdHex, trip, {
      notDelivered: [
        { groupIdHex: trip, commitIdHex: "c1", queuedIntentIdHex: null, intentKind: "invite", reason: "not_delivered", at: 1 },
      ],
    });
  }
}
for (const state of params.getAll("state")) apply(state);
// A state can also come once a chat is open: a chat that is leaving or ending is not in the list to be opened from.
Object.assign(window, { applyState: apply });

const self = { accountRef: accountIdHex, accountIdHex, displayName: "Emil Dahl", signedOut: false };

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <App accounts={{ load: async () => [self] }} />
  </BackendProvider>,
);
