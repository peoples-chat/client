// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-macTests/ForwardingTests.swift (unavailableFilesAreReportedBeforeAnythingIsSent,
// decliningTheUnavailableFilesPromptSendsNothing, aMessageWhoseOnlyFileIsUnavailableHasNothingLeftToForward) and the states of
// whitenoise-ios/whitenoise-ios/Conversation/MessageMutationSheets.swift (ForwardMessageSheet), with the fake back end. How it
// looks is in tests/browser/forward.spec.ts.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TimelineMessageRecord } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, type FakeBackend } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import type { FakeEvent } from "../../../backend/fake/conversations";
import { ana, fakeReference, self, withMedia } from "../../media/fixtures";
import { ForwardSheet } from "./ForwardSheet";

const idOf = (title: string) => seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const source = idOf("Book club");
const weekend = idOf("Weekend trip");

afterEach(() => cleanup());

async function show(events: FakeEvent[], prepare: (backend: FakeBackend) => void = () => {}) {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  const ids = events.map((event) => backend.receiveEvent(source, event));
  const all = (await unwrap(backend.commands.timelineMessages(scopeId, { groupIdHex: source, limit: 200 }))).messages;
  const rows = ids.map((id) => all.find(({ messageIdHex }) => messageIdHex === id) as TimelineMessageRecord);
  prepare(backend);
  const onClose = vi.fn();
  render(
    <BackendProvider backend={backend}>
      <ForwardSheet scopeId={scopeId} groupIdHex={source} rows={rows} onClose={onClose} />
    </BackendProvider>,
  );
  return { backend, scopeId, rows, onClose };
}

const chatRow = (title: string) => screen.getAllByTestId("forward-chat").find((row) => row.textContent?.includes(title)) as HTMLElement;
const choose = (...titles: string[]) => {
  for (const title of titles) fireEvent.click(chatRow(title));
};
const forwardButton = () => screen.getByTestId("forward-send") as HTMLButtonElement;

describe("the chats", () => {
  it("load, then show those the user can write in, with search", async () => {
    await show([withMedia(ana, "Hello")]);
    expect(screen.getByTestId("loading-state")).toBeTruthy();
    await screen.findAllByTestId("forward-chat");
    const titles = screen.getAllByTestId("forward-chat").map((row) => row.textContent);
    expect(titles).toHaveLength(5);
    expect(titles.join()).not.toMatch(/Choir|Old flat|Running group/);
    expect(document.activeElement).toBe(screen.getByTestId("forward-search"));

    fireEvent.change(screen.getByTestId("forward-search"), { target: { value: "WEEK" } });
    expect(screen.getAllByTestId("forward-chat").map((row) => row.textContent)).toEqual(["Weekend trip"]);
    fireEvent.change(screen.getByTestId("forward-search"), { target: { value: "nothing like it" } });
    expect(screen.getByTestId("empty-state").textContent).toContain("No matching chats");
  });

  it("say when there are none", async () => {
    await show([withMedia(ana, "Hello")], (backend) => backend.fail("forwardDestinations", { code: "Runtime", details: "x" }));
    await screen.findByTestId("error-state");
    expect(screen.getByTestId("error-state").textContent).toContain("Couldn't load chats");
    fireEvent.click(within(screen.getByTestId("error-state")).getByRole("button"));
    await screen.findAllByTestId("forward-chat");
  });

  it("are five at most, and each is a checkbox", async () => {
    await show([withMedia(ana, "Hello")]);
    await screen.findAllByTestId("forward-chat");
    expect(forwardButton().disabled).toBe(true);
    choose("Weekend trip", "Ana", "Book club", "Ben");
    expect(chatRow("Neighbours").getAttribute("aria-checked")).toBe("false");
    choose("Neighbours");
    expect(screen.getAllByTestId("forward-chat").filter((row) => row.getAttribute("aria-checked") === "true")).toHaveLength(5);
    expect(forwardButton().disabled).toBe(false);
    choose("Ana");
    expect(chatRow("Ana").getAttribute("aria-checked")).toBe("false");
  });
});

describe("a forward", () => {
  it("sends to every chosen chat and closes", async () => {
    const { backend, onClose } = await show([withMedia(ana, "Hello")]);
    await screen.findAllByTestId("forward-chat");
    choose("Weekend trip", "Neighbours");
    fireEvent.click(forwardButton());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(backend.calls("sendTextWithClientToken").map(([, group, text]) => [group, text])).toEqual([
      [idOf("Weekend trip"), "Hello"],
      [idOf("Neighbours"), "Hello"],
    ]);
  });

  it("cannot be closed while it is sent, and keeps only the chats that failed", async () => {
    const { backend, onClose } = await show([withMedia(ana, "Hello")]);
    await screen.findAllByTestId("forward-chat");
    choose("Weekend trip", "Neighbours");
    backend.fail("sendTextWithClientToken", { code: "Runtime", details: "PRIVATE" });
    const gate = backend.hold("sendTextWithClientToken");
    fireEvent.click(forwardButton());
    await waitFor(() => expect(backend.calls("sendTextWithClientToken")).toHaveLength(1));
    expect(forwardButton().getAttribute("aria-busy")).toBe("true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect((chatRow("Ana") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => gate.release());
    await screen.findByTestId("forward-error");
    expect(screen.getByTestId("forward-error").textContent).toBe("Send failed");
    expect(chatRow("Weekend trip").getAttribute("aria-checked")).toBe("true");
    expect(chatRow("Neighbours").getAttribute("aria-checked")).toBe("false");
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(forwardButton());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("names the files that are not available before anything is sent, and sends the rest when asked", async () => {
    const { backend, scopeId, rows, onClose } = await show([
      withMedia(ana, "Both files", fakeReference("clip.mov", "video/quicktime"), fakeReference("missing.pdf", "application/pdf")),
    ]);
    const id = rows[0]?.messageIdHex ?? "";
    backend.setAttachment(source, { messageIdHex: id, sourceMessageIdHex: id, attachmentIndex: 1 }, { state: "unavailable" });
    await screen.findAllByTestId("forward-chat");
    choose("Weekend trip");
    fireEvent.click(forwardButton());
    const question = await screen.findByTestId("forward-unavailable");
    expect(question.textContent).toContain("Files unavailable");
    expect(question.textContent).toContain("These files aren’t available and will be left out:\nmissing.pdf");
    expect(backend.calls("sendForward")).toHaveLength(0);

    fireEvent.click(within(question).getByTestId("confirm"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(backend.calls("sendForward").map(([, , to]) => to)).toEqual([[weekend]]);
    const [sent] = (await unwrap(backend.commands.timelineMessages(scopeId, { groupIdHex: weekend, limit: 200 }))).messages.slice(-1);
    expect(sent?.plaintext).toBe("Both files");
    expect(sent?.media.map((one) => one.type === "accepted" && one.reference.fileName)).toEqual(["clip.mov"]);
  });

  it("sends nothing when the question is declined", async () => {
    const { backend, rows, onClose } = await show([withMedia(ana, "", fakeReference("photo.jpg", "image/jpeg"), fakeReference("gone.png", "image/png"))]);
    const id = rows[0]?.messageIdHex ?? "";
    backend.setAttachment(source, { messageIdHex: id, sourceMessageIdHex: id, attachmentIndex: 1 }, { state: "unavailable" });
    await screen.findAllByTestId("forward-chat");
    choose("Weekend trip");
    fireEvent.click(forwardButton());
    fireEvent.click(within(await screen.findByTestId("forward-unavailable")).getByTestId("cancel"));
    await waitFor(() => expect(screen.queryByTestId("forward-unavailable")).toBeNull());
    expect(backend.calls("sendForward")).toHaveLength(0);
    expect(onClose).not.toHaveBeenCalled();
    expect(forwardButton().disabled).toBe(false);
  });

  it("offers only OK when nothing would be left to forward", async () => {
    const { backend, rows } = await show([withMedia(ana, "", fakeReference("gone.pdf", "application/pdf"))]);
    const id = rows[0]?.messageIdHex ?? "";
    backend.setAttachment(source, { messageIdHex: id, sourceMessageIdHex: id, attachmentIndex: 0 }, { state: "unavailable" });
    await screen.findAllByTestId("forward-chat");
    choose("Weekend trip");
    fireEvent.click(forwardButton());
    const question = await screen.findByTestId("forward-unavailable");
    expect(question.textContent).toContain("These files aren’t available, so there is nothing to forward:\ngone.pdf");
    expect(within(question).queryByTestId("confirm")).toBeNull();
    expect(within(question).getByTestId("cancel").textContent).toBe("OK");
    fireEvent.click(within(question).getByTestId("cancel"));
    expect(backend.calls("sendForward")).toHaveLength(0);
  });
});
