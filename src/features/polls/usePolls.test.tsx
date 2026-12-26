// SPDX-License-Identifier: AGPL-3.0-only
// When a poll can be asked. The rest of the screen is in tests/browser/polls.spec.ts.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend } from "../../backend/fake";
import type { Availability } from "../conversation/composer/availability";
import type { Composing } from "../conversation/composer/useComposer";
import { PollButton, usePolls } from "./usePolls";

afterEach(cleanup);

const open: Availability = { canSend: true, inactive: null, blocked: null };
const left: Availability = { canSend: false, inactive: "composer.left", blocked: null };
const waiting: Availability = { canSend: false, inactive: null, blocked: "composer.getting-ready" };

const conversation = { state: () => ({ window: null }) };

const onSent = vi.fn();

function Screen({ availability, editing, model }: { availability: Availability | null; editing?: boolean; model: object }) {
  const composing = { availability, open: { conversation, state: { window: null } }, candidates: [], model } as unknown as Composing;
  const polls = usePolls({ composing, scopeId: "1", accountIdHex: "02", groupIdHex: "03", editing, onSent });
  return (
    <>
      <PollButton polls={polls} />
      {polls.layer}
    </>
  );
}

function show(availability: Availability | null, editing = false) {
  // A message that is chosen to be answered, until another one is.
  const reply = { to: "aa" as string | null };
  const model = { state: () => ({ replyTo: reply.to }), setReply: vi.fn() };
  const createPoll = vi.fn(async () => ({ status: "ok" as const, data: {} as never }));
  const backend = createFakeBackend({ createPoll });
  const view = (now: Availability | null, isEditing = editing) => (
    <BackendProvider backend={backend}>
      <Screen availability={now} editing={isEditing} model={model} />
    </BackendProvider>
  );
  const { rerender } = render(view(availability));
  return { reply, model, createPoll, change: (now: Availability | null) => rerender(view(now)) };
}

const write = () => {
  fireEvent.click(screen.getByTestId("new-poll"));
  fireEvent.change(screen.getByTestId("poll-question-field"), { target: { value: "Tea?" } });
  screen.getAllByTestId("poll-option-field").forEach((field, index) => {
    fireEvent.change(field, { target: { value: String(index) } });
  });
};
const send = () => act(async () => void fireEvent.click(screen.getByTestId("poll-send")));

it("is offered where something can be written, and not while a message is edited", () => {
  show(open);
  expect(screen.getByRole("button", { name: "Ask something" })).toBeTruthy();
  cleanup();
  for (const [availability, editing] of [[open, true], [left, false], [waiting, false], [null, false]] as const) {
    show(availability, editing);
    expect(screen.queryByTestId("new-poll")).toBeNull();
    cleanup();
  }
});

it("closes when the group is left, and stays while a chat only gets ready", () => {
  const { change } = show(open);
  write();
  change(waiting);
  expect(screen.getByTestId("poll-composer")).toBeTruthy();
  change(left);
  expect(screen.queryByTestId("poll-composer")).toBeNull();
});

it("is not sent where nothing can be written any more", async () => {
  const { change, createPoll } = show(open);
  write();
  change(waiting);
  await send();
  expect(createPoll).not.toHaveBeenCalled();
  expect(screen.getByTestId("poll-send-error").textContent).toBe("Couldn’t send the poll. Try again.");
});

it("ends the reply it was, shows the end of the conversation and closes", async () => {
  const { model, createPoll } = show(open);
  write();
  await send();
  expect(createPoll).toHaveBeenCalledWith("1", "03", "Tea?", ["0", "1"], "singleChoice", null, [["e", "aa"], ["q", "aa"]]);
  expect(model.setReply).toHaveBeenCalledWith(null);
  expect(onSent).toHaveBeenCalledOnce();
  expect(screen.queryByTestId("poll-composer")).toBeNull();
});

it("leaves a reply that was chosen meanwhile", async () => {
  const { model, reply, createPoll } = show(open);
  createPoll.mockImplementation(async () => {
    reply.to = "bb";
    return { status: "ok", data: {} as never };
  });
  write();
  await send();
  expect(model.setReply).not.toHaveBeenCalled();
});
