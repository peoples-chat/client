// SPDX-License-Identifier: AGPL-3.0-only
// Polls of every kind, for tests.
import type { PollProjection } from "../../backend/backend";
import { fakePeople } from "../../backend/fake";
import type { FakeEvent } from "../../backend/fake/conversations";
import { plainMessageBody } from "../conversation/messages/plainBody";

const person = (index: number) => fakePeople[index]?.accountIdHex ?? "";
const [self, ana, ben, carla] = [person(0), person(1), person(2), person(3)];

export function fakePoll(poll: Partial<Omit<PollProjection, "options">> & { options?: string[] } = {}): PollProjection {
  const { options = ["Tacos", "Ramen", "Pizza"], pendingSelection = null, ...rest } = poll;
  return {
    question: "Where should we have lunch on Friday?",
    pollType: "singleChoice",
    participants: 0,
    localSelection: [],
    creator: ana,
    endsAt: null,
    open: true,
    ...rest,
    pendingSelection,
    options: options.map((label, index) => ({ id: String(index), label, votes: 0 })),
  };
}

export function pollEvent(poll: PollProjection | null, sender = ana): FakeEvent {
  return {
    timeline: {
      kind: 1068,
      sender,
      direction: sender === self ? "sent" : "received",
      plaintext: poll?.question ?? "Lunch?",
      body: plainMessageBody(""),
      poll,
    },
  };
}

interface Asked {
  event: FakeEvent;
  votes?: [voter: string, options: string[]][];
}

/** `now` in seconds. With `blank` those that show no poll, too. */
export function pollEvents(now: number, blank = false): Asked[] {
  const asked: Asked[] = [
    {
      event: pollEvent({
        ...fakePoll({ question: "Which day suits you?", open: false, endsAt: now - 3600, participants: 4, localSelection: ["1"] }),
        options: [
          { id: "0", label: "Monday", votes: 1 },
          { id: "1", label: "Tuesday", votes: 3 },
        ],
      }),
    },
    {
      event: pollEvent(
        fakePoll({
          question: "Which books shall we read this spring, together or each at their own pace?",
          options: ["The Left Hand of Darkness", "A book with a title so long that it takes more than one line of a bubble", "Kallocain"],
          pollType: "multipleChoice",
          endsAt: now + 86_400,
          creator: self,
        }),
        self,
      ),
      votes: [
        [ana, ["0", "1"]],
        [ben, ["1"]],
        [self, ["1"]],
      ],
    },
    {
      event: pollEvent(fakePoll()),
      votes: [
        [ana, ["1"]],
        [ben, ["0"]],
        [carla, ["0"]],
      ],
    },
  ];
  if (!blank) return asked;
  return [
    { event: pollEvent(null) },
    { event: { timeline: { ...pollEvent(fakePoll()).timeline, deleted: true, deletionSource: "author" } } },
    ...asked,
  ];
}
