// SPDX-License-Identifier: AGPL-3.0-only
// The app with blocking, reports and notices: the chat list with its notices, the settings with the blocked people, profiles
// with Block, and a conversation whose messages can be reported and whose reports its admins review. Besides what
// fromUrl.ts understands, the address says:
//   ?blocked=2     the account blocked that many people, the second person of the fake first
//   ?team          there is a moderation team to report to
//   ?notices       "history may be incomplete", twice about the account and once about a group
//   ?reports=3     that many reports in "Neighbours", where the account is an admin
//   ?long          long names and explanations
//   ?person=1      that person's profile is open (a number in fakePeople)
// Tests reach the fake back end as `window.fake`, people's keys as `window.people`, the chats' ids by title as
// `window.chats`, the group with the reports as `window.reported` and its reported messages as `window.reportedMessages`.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { useApp } from "../../../src/app/context";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import { BackendProvider } from "../../../src/backend/context";
import { fakeAccount, fakePeople } from "../../../src/backend/fake";
import { seedChats } from "../../../src/backend/fake/chats";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { useChatScope } from "../../../src/features/chats/useChats";
import { ActionFooter, ActionLayer } from "../../../src/features/conversation/actions/ActionLayer";
import { ActionRow } from "../../../src/features/conversation/actions/ActionRow";
import { useActing } from "../../../src/features/conversation/actions/useActing";
import { Composer } from "../../../src/features/conversation/composer/Composer";
import { useComposer } from "../../../src/features/conversation/composer/useComposer";
import { useMessageActions } from "../../../src/features/conversation/messages/actions";
import { Message } from "../../../src/features/conversation/messages/Message";
import { loadedIn } from "../../../src/features/conversation/messages/rules";
import { Timeline, type TimelineHandle, type TimelineRow } from "../../../src/features/conversation/timeline/Timeline";
import { useConversationWindow } from "../../../src/features/conversation/timeline/useConversationWindow";
import { GroupReportsSheet } from "../../../src/features/safety/GroupReports";
import { canReviewReports } from "../../../src/features/safety/rules";
import { useSafety } from "../../../src/features/safety/useSafety";
import { backendAccounts } from "../../../src/features/settings/account/rules";
import { useT } from "../../../src/i18n";
import { PaneHeader } from "../../../src/shell/headers";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import { Avatar, Button } from "../../../src/ui";

declare global {
  interface Window {
    reported: string;
    reportedMessages: string[];
  }
}

const params = new URLSearchParams(window.location.search);
const backend = fakeBackendFromUrl(window.location.search);
const people = fakePeople.map(({ accountIdHex }) => accountIdHex);
const self = people[0] ?? "";
const long = params.has("long");
backend.setAccounts([fakeAccount(self, fakePeople[0]?.npub ?? "", "Emil Dahl")]);
const chats = Object.fromEntries(seedChats(self).map(({ row }) => [row.title, row.groupIdHex]));
const reported = chats.Neighbours ?? "";
Object.assign(window, { fake: backend, people, chats, reported, reportedMessages: [] });

const noticeId = (digit: string) => digit.repeat(48);

/** What the address asks for, in the account's own state: it outlives the scope the app opens. */
async function seed() {
  const answer = await backend.commands.activateAccountScope(self);
  if (answer.status !== "ok") return;
  const blocked = Number(params.get("blocked") ?? 0);
  if (blocked > 0) backend.setBlockedUsers(people.slice(1, 1 + blocked));
  if (params.has("team")) backend.setModerationReporting(true);
  if (params.has("notices")) {
    backend.setRecoveryStatus({
      notices: [
        { noticeId: noticeId("a"), cause: "deliveryLoss", groupIdHex: null, parkedAtMs: null },
        { noticeId: noticeId("b"), cause: "incrementalHistory", groupIdHex: null, parkedAtMs: null },
        { noticeId: noticeId("c"), cause: "epochGap", groupIdHex: reported, parkedAtMs: null },
      ],
    });
  }
  const reports = Number(params.get("reports") ?? 0);
  const reasons = ["spam", "impersonation", "other", "nudity"] as const;
  const now = Math.floor(Date.parse("2026-03-02T09:00:00Z") / 1000);
  // The newest is shown first: the first report is made last.
  for (let index = reports - 1; index >= 0; index--) {
    const text = long
      ? "Buy cheap watches at https://example.com/a/very/long/address/that/does/not/break/anywhere/at/all now"
      : `Cheap watches, offer ${index + 1}`;
    const messageIdHex = backend.receiveMessage(reported, text);
    window.reportedMessages.unshift(messageIdHex);
    backend.receiveReport(reported, {
      reportIdHex: (index + 1).toString(16).padStart(64, "e"),
      messageIdHex,
      messageAuthor: people[1] ?? "",
      reporter: people[2] ?? "",
      reason: reasons[index % reasons.length] ?? "spam",
      explanation: index === 0 ? (long ? "Sends the same advert to every group I am in, several times a day. ".repeat(6) : "Sends this every day.") : "",
      reportedAt: now - index * 3600,
      dismissed: false,
    });
  }
}

function Pane({ id: groupIdHex }: { id: string }) {
  const { state } = useChatScope();
  const scopeId = state.status === "ready" ? (state.data?.scopeId ?? null) : null;
  return scopeId === null ? null : <Conversation key={groupIdHex} scopeId={scopeId} groupIdHex={groupIdHex} />;
}

function Conversation({ scopeId, groupIdHex }: { scopeId: string; groupIdHex: string }) {
  const t = useT();
  const open = useConversationWindow({ scopeId, groupIdHex });
  const composing = useComposer({ open, scopeId, accountIdHex: self, groupIdHex });
  const timeline = useRef<TimelineHandle>(null);
  const [reviewing, setReviewing] = useState(false);
  const header = open.state.window?.header;
  const group = header ? header.selected.peerId === null : true;
  const safety = useSafety({ scopeId, accountIdHex: self, groupIdHex, group });
  const acting = useActing({ composing, scopeId, accountIdHex: self, groupIdHex, group, extraActions: safety.extraActions });
  const actions = useMessageActions(acting.bubble);
  const identities = acting.open.state.window?.identities ?? new Map();
  const isAdmin = header ? canReviewReports(header.capabilities) : false;
  const message = (row: TimelineRow) => (
    <Message {...row} ownAccountIdHex={self} group={group} actions={actions} loaded={loadedIn(acting.open.state.window?.messages)} />
  );
  const title = header?.selected.title.type === "literal" ? header.selected.title.text : "";
  return (
    <>
      <PaneHeader>
        <Avatar name={title} icon="users" size={40} />
        <h2 style={{ flex: 1, fontSize: 17, fontWeight: 600 }}>{title}</h2>
        {isAdmin && (
          <Button size="compact" emphasis="secondary" icon="flag" data-testid="open-reports" onClick={() => setReviewing(true)}>
            {t("safety.reports")}
          </Button>
        )}
      </PaneHeader>
      <Timeline
        ref={timeline}
        open={acting.open}
        renderMessage={(row) => (
          <ActionRow acting={acting} row={row}>
            {message(row)}
          </ActionRow>
        )}
        onVisible={composing.onVisible}
      />
      <ActionFooter acting={acting}>
        <Composer composing={composing} onSent={() => timeline.current?.showLatest()} onEditLast={acting.editLast} />
      </ActionFooter>
      <ActionLayer acting={acting} renderMessage={message} />
      {safety.layer}
      {reviewing && (
        <GroupReportsSheet
          scopeId={scopeId}
          groupIdHex={groupIdHex}
          isAdmin={isAdmin}
          nameOf={(id) => identities.get(id)?.displayName ?? null}
          onClose={() => setReviewing(false)}
        />
      )}
    </>
  );
}

const person = params.get("person");
function Opened() {
  const { navigation } = useApp();
  useEffect(() => {
    if (person !== null) navigation.presentProfile(fakePeople[Number(person)]?.npub ?? person);
  }, [navigation]);
  return null;
}

const { List } = appScreens.sections.chats;
const screens: Screens = {
  ...appScreens,
  sections: {
    ...appScreens.sections,
    chats: {
      ...appScreens.sections.chats,
      List: (props) => (
        <>
          <Opened />
          <List {...props} />
        </>
      ),
      Pane,
    },
  },
};

function Seeded() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    void seed().then(() => setReady(true));
  }, []);
  return ready ? <App screens={screens} accounts={backendAccounts(backend)} /> : null;
}

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <Seeded />
  </BackendProvider>,
);
