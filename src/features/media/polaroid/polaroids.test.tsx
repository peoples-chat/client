// SPDX-License-Identifier: AGPL-3.0-only
// Photos as polaroids, with the fake back end. How they look and move is in tests/browser/living-chat.spec.ts.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { unwrap } from "../../../backend/call";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import type { FakeEvent } from "../../../backend/fake/conversations";
import { Message } from "../../conversation/messages/Message";
import { Timeline } from "../../conversation/timeline/Timeline";
import { useConversationWindow } from "../../conversation/timeline/useConversationWindow";
import { ana, fakeReference, self, withMedia } from "../fixtures";
import { useMedia } from "../useMedia";
import { forgetPiles } from "./pile";

const groupIdHex = seedChats(self).find(({ row }) => row.title === "Book club")?.row.groupIdHex ?? "";
const actions = { openProfile: vi.fn(), openChat: vi.fn(), openExternal: vi.fn() };
const photo = (name = "a.jpg") => fakeReference(name, "image/jpeg", { dim: "1600x900" });
const three = ["one.jpg", "two.jpg", "three.jpg"].map((name) => photo(name));

afterEach(() => {
  cleanup();
  forgetPiles();
  vi.restoreAllMocks();
});

async function show(events: FakeEvent[]) {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  await backend.commands.setMediaConnectivity(true);
  const ids = events.map((event) => backend.receiveEvent(groupIdHex, event));
  function Screen() {
    const open = useConversationWindow({ scopeId, groupIdHex });
    const media = useMedia({ open, scopeId, accountIdHex: self, groupIdHex, showMessage: vi.fn() });
    const { attachments, photos, text } = media;
    return (
      <>
        <Timeline
          open={open}
          renderMessage={(row) => <Message {...row} ownAccountIdHex={self} group actions={actions} parts={{ attachments, photos, text }} />}
        />
        {media.layer}
      </>
    );
  }
  render(
    <BackendProvider backend={backend}>
      <Screen />
    </BackendProvider>,
  );
  await screen.findAllByTestId("timeline-row");
  const rowOf = (index: number) => document.querySelector<HTMLElement>(`[data-message-id="${ids[index]}"]`) as HTMLElement;
  return { backend, ids, rowOf, scopeId };
}

const front = () => screen.getAllByTestId("polaroid-card").find((card) => !card.hasAttribute("inert")) as HTMLElement;

async function lookAt() {
  const tile = within(front()).getByTestId("media-tile");
  await waitFor(() => expect(tile.dataset.state).toBe("ready"));
  fireEvent.click(tile);
  return screen.findByTestId("look");
}

describe("the photos of a message", () => {
  it("lie on the page without a bubble, with who, what and when on the card", async () => {
    const { rowOf } = await show([withMedia(ana, "From the lake", photo())]);
    const row = within(rowOf(0));
    expect(row.queryByTestId("bubble")).toBeNull();
    const card = row.getByTestId("polaroid");
    expect(card.textContent).toContain("BenFrom the lake");
    expect(within(card).getByTestId("message-meta").textContent).toMatch(/\d/);
  });

  it("have a bubble below them for what does not fit on the card", async () => {
    const words = "The whole weekend was like this, and nobody wanted to go home, so we stayed until the last boat went";
    const { rowOf } = await show([withMedia(ana, words, photo())]);
    const row = within(rowOf(0));
    expect(row.getByTestId("bubble").textContent).toContain(words);
    expect(row.getByTestId("polaroid").textContent).not.toContain("The whole");
    expect(row.queryByTestId("media")).toBeNull();
  });

  it("stay in a bubble when a film is among them", async () => {
    const { rowOf } = await show([withMedia(ana, "", photo(), fakeReference("b.mp4", "video/mp4", {}))]);
    expect(within(rowOf(0)).getByTestId("bubble")).toBeTruthy();
    expect(screen.queryByTestId("polaroid-card")).toBeNull();
  });
});

describe("a pile", () => {
  it("is gone through with the arrow keys, round and round, and only the front one can be pressed", async () => {
    await show([withMedia(ana, "", ...three)]);
    const pile = screen.getByRole("group", { name: "3 photos" });
    expect(front().textContent).toContain("1 of 3");
    fireEvent.keyDown(pile, { key: "ArrowRight" });
    expect(front().textContent).toContain("2 of 3");
    fireEvent.keyDown(pile, { key: "ArrowLeft" });
    fireEvent.keyDown(pile, { key: "ArrowLeft" });
    expect(front().textContent).toContain("3 of 3");
    fireEvent.click(screen.getByTestId("pile-next"));
    expect(screen.getAllByTestId("polaroid-card").filter((card) => !card.hasAttribute("inert"))).toHaveLength(1);
    expect(front().textContent).toContain("1 of 3");
  });
});

describe("looking closer", () => {
  it("goes through the pile, and puts it back with the same one on top", async () => {
    await show([withMedia(ana, "", ...three)]);
    const look = await lookAt();
    expect(look.getAttribute("aria-label")).toBe("Image, 1 of 3");
    fireEvent.keyDown(look, { key: "ArrowRight" });
    await waitFor(() => expect(look.getAttribute("aria-label")).toBe("Image, 2 of 3"));
    fireEvent.click(within(look).getByRole("button", { name: "Put it back" }));
    await waitFor(() => expect(screen.queryByTestId("look")).toBeNull());
    expect(front().textContent).toContain("2 of 3");
    expect(screen.getByTestId("album").style.visibility).toBe("");
  });

  it("leads to the whole picture in the viewer, at the one that is on top", async () => {
    await show([withMedia(ana, "", ...three)]);
    fireEvent.keyDown(screen.getByTestId("album"), { key: "ArrowRight" });
    const look = await lookAt();
    fireEvent.click(within(look).getByTestId("look-open"));
    const viewer = await screen.findByTestId("viewer");
    expect(screen.queryByTestId("look")).toBeNull();
    await waitFor(() => expect(within(viewer).getByTestId("viewer-page").textContent).toBe("2 of 3"));
  });

  it("ends when Escape is pressed", async () => {
    await show([withMedia(ana, "", photo())]);
    fireEvent.keyDown(await lookAt(), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("look")).toBeNull());
  });

  it("can be zoomed with + and -, the wheel, a pinch and a double press, and arrows pan instead of flipping while zoomed", async () => {
    await show([withMedia(ana, "", ...three)]);
    const look = await lookAt();
    expect(look.dataset.zoomed).toBe("false");
    expect(look.dataset.scale).toBe("1");

    // + zooms in; while zoomed, arrows pan and do not flip the pile.
    fireEvent.keyDown(look, { key: "+" });
    expect(look.dataset.zoomed).toBe("true");
    expect(look.dataset.scale).toBe("2");
    expect(look.getAttribute("aria-label")).toBe("Image, 200 %, 1 of 3");
    fireEvent.keyDown(look, { key: "ArrowRight" });
    expect(look.getAttribute("aria-label")).toBe("Image, 200 %, 1 of 3");

    // - zooms back out; once fitted, arrows flip again.
    fireEvent.keyDown(look, { key: "-" });
    expect(look.dataset.zoomed).toBe("false");
    expect(look.dataset.scale).toBe("1");
    fireEvent.keyDown(look, { key: "ArrowRight" });
    await waitFor(() => expect(look.getAttribute("aria-label")).toBe("Image, 2 of 3"));

    // Trackpad pinch (ctrl+wheel) zooms even on a pile.
    fireEvent(look, new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true }));
    expect(look.dataset.zoomed).toBe("true");
    expect(Number(look.dataset.scale)).toBeGreaterThan(1);
    fireEvent.keyDown(look, { key: "-" });
    fireEvent.keyDown(look, { key: "-" });
    expect(look.dataset.zoomed).toBe("false");

    // Two-finger pinch zooms in.
    fireEvent.pointerDown(look, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerDown(look, { pointerId: 2, button: 0, clientX: 200, clientY: 100 });
    fireEvent.pointerMove(look, { pointerId: 2, clientX: 300, clientY: 100 });
    fireEvent.pointerUp(look, { pointerId: 1 });
    fireEvent.pointerUp(look, { pointerId: 2 });
    expect(look.dataset.zoomed).toBe("true");
    expect(Number(look.dataset.scale)).toBeCloseTo(2);
  });

  it("adds up both fingers' moves in a pinch, even when they come before it is drawn again", async () => {
    await show([withMedia(ana, "", photo())]);
    const look = await lookAt();
    fireEvent.pointerDown(look, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerDown(look, { pointerId: 2, button: 0, clientX: 200, clientY: 100 });
    // 100 apart, then 150, then 200: twice as large, though React draws only after both.
    act(() => {
      fireEvent.pointerMove(look, { pointerId: 1, clientX: 50, clientY: 100 });
      fireEvent.pointerMove(look, { pointerId: 2, clientX: 250, clientY: 100 });
    });
    expect(Number(look.dataset.scale)).toBeCloseTo(2);
  });

  it("turns back what was half swiped when a second finger comes down to pinch", async () => {
    if (!HTMLElement.prototype.setPointerCapture) HTMLElement.prototype.setPointerCapture = () => {};
    await show([withMedia(ana, "", ...three)]);
    const look = await lookAt();
    const poses = () => [...look.querySelectorAll<HTMLElement>(".look-near .polaroid")].map(({ style }) => style.transform);
    await waitFor(() => expect(poses().every(Boolean)).toBe(true));
    const lying = poses();

    fireEvent.pointerDown(look, { pointerId: 1, isPrimary: true, button: 0, clientX: 300, clientY: 300 });
    fireEvent.pointerMove(look, { pointerId: 1, isPrimary: true, clientX: 220, clientY: 300 });
    expect(poses()).not.toEqual(lying);
    fireEvent.pointerDown(look, { pointerId: 2, isPrimary: false, button: 0, clientX: 400, clientY: 300 });
    await waitFor(() => expect(poses()).toEqual(lying));
    expect(look.getAttribute("aria-label")).toBe("Image, 1 of 3");
  });

  it("can be zoomed with the wheel on a single photo, and Escape puts it back while zoomed", async () => {
    await show([withMedia(ana, "", photo())]);
    const look = await lookAt();
    fireEvent(look, new WheelEvent("wheel", { deltaY: -300, bubbles: true, cancelable: true }));
    expect(look.dataset.zoomed).toBe("true");
    expect(Number(look.dataset.scale)).toBeGreaterThan(1);
    fireEvent.keyDown(look, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("look")).toBeNull());
  });

  it("ends when the message is deleted", async () => {
    const { backend, ids, scopeId } = await show([withMedia(self, "", photo())]);
    await lookAt();
    await act(async () => void (await unwrap(backend.commands.deleteMessage(scopeId, groupIdHex, ids[0] ?? ""))));
    await waitFor(() => expect(screen.queryByTestId("look")).toBeNull());
    expect(screen.queryByTestId("polaroid")).toBeNull();
  });
});
