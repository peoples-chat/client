import type { Relay, RelayListKind, RelayOperator, RelayStatus } from "../core/types";
import { useNavigation } from "../navigation/Navigator";
import { useAppState } from "../state";
import { ActionRow, InfoRow, SectionTitle } from "../ui/rows";
import { ScreenHeader } from "../ui/ScreenHeader";
import layout from "../ui/layout.module.css";
import styles from "./Relays.module.css";

/**
 * Relays and servers, reached from Settings → Privacy (#88): the account's relays as the core
 * reports them, with who runs each and whether it can be reached. They are in two lists, each
 * with what it is for (#186). Adding a relay, and the media and notification servers, are not
 * built yet, so the intro doesn't offer to swap relays.
 */
export function Relays() {
  const navigation = useNavigation();
  const { relays } = useAppState();
  const account = relays.filter((relay) => relay.lists.includes("account"));
  const inbox = relays.filter((relay) => relay.lists.includes("inbox"));

  return (
    <div className={layout.screen} data-testid="relays-screen">
      <ScreenHeader title="Relays and servers" bordered onLeading={navigation.back} />
      <main className={layout.scroll}>
        <p className={styles.intro}>{intro(account.length)}</p>
        <RelayList kind="account" title="Account relays" relays={account} />
        <RelayList kind="inbox" title="Inbox relays" relays={inbox} />
        <ActionRow icon="plus" label="Add a relay" accent chevron={false} disabled />
        <SectionTitle>Other servers</SectionTitle>
        <ActionRow icon="image" label="Media" description="Not used yet" disabled />
        <ActionRow icon="bell" label="Notifications" description="Not used yet" disabled />
      </main>
    </div>
  );
}

/** What each list is for, after White Noise for iOS (Settings/RelaysView.swift). */
const PURPOSES: Record<RelayListKind, string> = {
  account: "Other people find your profile on these relays. Chats you start send their messages through them.",
  inbox: "People send you invitations to new chats on these relays. A relay can be in both lists.",
};

/** The start of a row's `data-testid`. */
const TEST_IDS: Record<RelayListKind, string> = { account: "relay", inbox: "inbox-relay" };

function RelayList({ kind, title, relays }: { kind: RelayListKind; title: string; relays: Relay[] }) {
  return (
    <section data-testid={`relays-${kind}`}>
      <SectionTitle>{title}</SectionTitle>
      <p className={styles.purpose} data-testid={`relays-${kind}-purpose`}>
        {PURPOSES[kind]}
      </p>
      {relays.length === 0 && (
        <p className={styles.purpose} data-testid={`relays-${kind}-empty`}>
          No relays yet.
        </p>
      )}
      {relays.map((relay) => (
        <InfoRow
          key={relay.url}
          icon="globe"
          label={relayName(relay.url)}
          description={<Description relay={relay} />}
          testId={`${TEST_IDS[kind]}-${relayName(relay.url)}`}
        />
      ))}
    </section>
  );
}

const OPERATORS: Record<RelayOperator, string> = {
  peoplesChat: "Run by peoples.chat",
  independent: "Independent",
};

const STATUSES: Record<RelayStatus, string> = {
  connected: "Connected",
  connecting: "Connecting",
  unreachable: "Not reachable",
};

/** "Independent. Connected", in red when the relay can't be reached. */
function Description({ relay }: { relay: Relay }) {
  const text = `${OPERATORS[relay.operator]}. ${STATUSES[relay.status]}`;
  return relay.status === "unreachable" ? <span className={styles.unreachable}>{text}</span> : text;
}

const COUNTS = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

/** The count of account relays in words, as the design writes it. */
function intro(count: number): string {
  if (count === 1) return "Your messages travel through one relay. It can't read your messages.";
  const relays = count === 0 ? "relays" : `${COUNTS[count] ?? count} relays`;
  return `Your messages travel through ${relays}. None of them can read your messages.`;
}

/** A relay's address without `wss://`, as the design shows it. */
function relayName(url: string): string {
  return url.replace(/^wss?:\/\//i, "").replace(/\/$/, "");
}
