// SPDX-License-Identifier: AGPL-3.0-only
// The people to mention, drawn by name as the design's board 5.2.6 has people; White Noise shows a short key beside each
// (whitenoise-ios/whitenoise-ios/Conversation/ComposerMentionSupport.swift).
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { fakePeople } from "../../../backend/fake";
import { Composer, type ComposerSource } from "./Composer";
import type { MentionCandidate } from "./mentions";

const [, bo, cleo, dani] = fakePeople;
if (!bo || !cleo || !dani) throw new Error("the fake knows too few people");

function composing(text: string, candidates: MentionCandidate[]): ComposerSource {
  const state = { text };
  return {
    model: {
      state: () => state,
      subscribe: () => () => {},
      setText: () => {},
      pickMention: () => {},
      setReply: () => {},
      overage: () => null,
      send: () => false,
      resolveConflict: () => {},
    },
    state: { replyTo: null, draft: "ready", conflicted: false, pending: [], deliveries: new Map(), attachments: [] },
    availability: { canSend: true, inactive: null, blocked: null },
    candidates,
    open: { state: { window: null } },
  } as unknown as ComposerSource;
}

const candidate = (person: typeof bo, displayName: string, address: string | null, sharedChats = 1): MentionCandidate => ({
  accountIdHex: person.accountIdHex,
  npub: person.npub,
  displayName,
  distinction: { address, sharedChats },
});

afterEach(cleanup);

describe("the people to mention", () => {
  it("are by name only, without a key", () => {
    render(<Composer composing={composing("Hi @", [candidate(bo, "Bo Marsh", "bo@example.com"), candidate(dani, "Dani Roe", null)])} />);
    const list = screen.getByTestId("composer-mentions");
    expect(within(list).getAllByTestId("composer-mention").map((row) => row.textContent)).toEqual(["BMBo Marsh", "DRDani Roe"]);
    expect(list.textContent).not.toContain("npub1");
    expect(within(list).queryByTestId("person-second-line")).toBeNull();
  });

  it("of one name have a second line: the address, else how many chats they share with you (5.2.6)", () => {
    render(
      <Composer
        composing={composing("Hi @sam", [
          candidate(bo, "Sam Lund", "sam@lund.dk"),
          candidate(cleo, "Sam Lund", null, 3),
          candidate(dani, "Samira", "samira@example.com"),
        ])}
      />,
    );
    const rows = within(screen.getByTestId("composer-mentions")).getAllByTestId("composer-mention");
    const second = (row: HTMLElement) => within(row).queryByTestId("person-second-line")?.textContent ?? null;
    expect(rows.map(second)).toEqual(["sam@lund.dk", "In 3 chats with you", null]);
  });
});
