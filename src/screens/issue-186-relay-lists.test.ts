// Issue #186: Settings → Privacy → Relays and servers shows the account relays and the inbox relays
// as two lists, and says what each is for.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Relay } from "../core/types";
import { Relays } from "./Relays";

const state = vi.hoisted(() => ({ relays: [] as Relay[] }));

vi.mock("../navigation/Navigator", () => ({ useNavigation: () => ({ back() {}, push() {} }) }));
vi.mock("../state", () => ({ useAppState: () => state }));

const RELAYS: Relay[] = [
  { url: "wss://relay.peoples.chat", operator: "peoplesChat", status: "connected", lists: ["account", "inbox"] },
  { url: "wss://in.example", operator: "independent", status: "connecting", lists: ["inbox"] },
  { url: "wss://nos.example", operator: "independent", status: "unreachable", lists: ["account"] },
  { url: "wss://old.example", operator: "independent", status: "connected", lists: [] },
];

/** The screen's markup with `relays` as the core's, split at the start of the inbox list. */
function lists(relays: Relay[]): { account: string; inbox: string } {
  state.relays = relays;
  const html = renderToStaticMarkup(createElement(Relays));
  const [before, inbox] = html.split('data-testid="relays-inbox"');
  return { account: before.split('data-testid="relays-account"')[1], inbox: inbox.split("</section>")[0] };
}

/** The test ids of the rows in `html`. */
function rows(html: string): string[] {
  return [...html.matchAll(/data-testid="((?:inbox-)?relay-[^"]*)"/g)]
    .map((match) => match[1])
    .filter((id) => !/-(label|description)$/.test(id));
}

/** The text of the element with the test id `id`. */
function text(html: string, id: string): string {
  const at = html.indexOf(`data-testid="${id}"`);
  expect(at, id).toBeGreaterThan(-1);
  return html.slice(html.indexOf(">", at) + 1).split(/<\/(?:p|div)>/)[0].replace(/<[^>]*>/g, "");
}

describe("issue #186: account relays and inbox relays", () => {
  it("are two lists, with a relay on both in both, and one on neither in none", () => {
    const { account, inbox } = lists(RELAYS);
    expect(rows(account)).toEqual(["relay-relay.peoples.chat", "relay-nos.example"]);
    expect(rows(inbox)).toEqual(["inbox-relay-relay.peoples.chat", "inbox-relay-in.example"]);
  });

  it("say in both lists who runs each relay and whether it can be reached", () => {
    const { account, inbox } = lists(RELAYS);
    expect(text(account, "relay-relay.peoples.chat-description")).toContain("Run by peoples.chat. Connected");
    expect(text(account, "relay-nos.example-description")).toContain("Independent. Not reachable");
    expect(text(inbox, "inbox-relay-relay.peoples.chat-description")).toContain("Run by peoples.chat. Connected");
    expect(text(inbox, "inbox-relay-in.example-description")).toContain("Independent. Connecting");
  });

  it("say what each list is for", () => {
    const { account, inbox } = lists(RELAYS);
    expect(text(account, "relays-account-purpose")).toBe(
      "Other people find your profile on these relays. Chats you start send their messages through them.",
    );
    expect(text(inbox, "relays-inbox-purpose")).toBe(
      "People send you invitations to new chats on these relays. A relay can be in both lists.",
    );
  });

  it("say so when a list is empty", () => {
    const { account, inbox } = lists([RELAYS[2]]);
    expect(account).not.toContain("relays-account-empty");
    expect(text(inbox, "relays-inbox-empty")).toBe("No relays yet.");
  });
});
