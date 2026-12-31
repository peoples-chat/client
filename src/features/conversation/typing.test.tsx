// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-ios/Conversation/MessageBubble.swift (`extension MessageBubble: Equatable`, `.equatable()`): a
// bubble is drawn again only when it changed. Here: typing redraws the composer, and not the timeline's rows (#952).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import { type AppContextValue, useApp } from "../../app/context";
import { appScreens } from "../../app/screens";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, fakePeople } from "../../backend/fake";
import { seedChats } from "../../backend/fake/chats";
import { toasts } from "../../ui";

/** How often each part was drawn. */
const renders = vi.hoisted(() => ({ message: 0, timeline: 0, mic: 0 }));

vi.mock("./messages/Message", async (original) => {
  const actual = await original<typeof import("./messages/Message")>();
  return {
    ...actual,
    Message(props: ComponentProps<typeof actual.Message>) {
      renders.message += 1;
      return <actual.Message {...props} />;
    },
  };
});

vi.mock("./timeline/Timeline", async (original) => {
  const actual = await original<typeof import("./timeline/Timeline")>();
  return {
    ...actual,
    Timeline(props: ComponentProps<typeof actual.Timeline>) {
      renders.timeline += 1;
      return <actual.Timeline {...props} />;
    },
  };
});

vi.mock("../voice/Recording", async (original) => {
  const actual = await original<typeof import("../voice/Recording")>();
  return {
    ...actual,
    MicButton(props: ComponentProps<typeof actual.MicButton>) {
      renders.mic += 1;
      return <actual.MicButton {...props} />;
    },
  };
});

const self = fakePeople[0]?.accountIdHex ?? "";
const club = seedChats(self).find(({ row }) => row.title === "Book club")?.row.groupIdHex ?? "";
const jsdomWidth = window.innerWidth;

let app: AppContextValue;

const button = (testId: string) => screen.getByTestId<HTMLButtonElement>(testId);

async function openClub(width: 390 | 1280 = 1280, backend = createFakeBackend()) {
  window.innerWidth = width;
  const chats = {
    ...appScreens.sections.chats,
    ListActions: function Actions() {
      app = useApp();
      return null;
    },
  };
  render(
    <BackendProvider backend={backend}>
      <App
        screens={{ Profile: appScreens.Profile, sections: { ...appScreens.sections, chats } }}
        accounts={{ load: async () => [{ accountRef: self, accountIdHex: self, displayName: "Emil Dahl", signedOut: false }] }}
      />
    </BackendProvider>,
  );
  await screen.findByTestId("chats");
  act(() => app.navigation.select(club));
  await screen.findByTestId("conversation");
  await waitFor(() => expect(screen.getAllByTestId("timeline-row").length).toBeGreaterThan(1));
  const field = await screen.findByTestId<HTMLTextAreaElement>("composer-text");
  // The saved draft is read: the mic can be used.
  await waitFor(() => expect(button("voice-mic").disabled).toBe(false));
  return field;
}

/** Types one character at a time, as a keyboard does. */
function type(field: HTMLTextAreaElement, text: string) {
  for (const character of text) fireEvent.change(field, { target: { value: field.value + character } });
}

/** Waits for what typing set off afterwards, such as the draft being saved. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 600)));

beforeEach(() => {
  toasts.dismiss();
  renders.message = 0;
  renders.timeline = 0;
  renders.mic = 0;
});
afterEach(() => {
  cleanup();
  window.innerWidth = jsdomWidth;
});

describe("typing in the composer", () => {
  it("redraws the composer and not the timeline or its rows", async () => {
    const field = await openClub();
    await settle();
    const before = { ...renders };
    expect(before.message).toBeGreaterThan(0);

    type(field, "Hello there");
    await settle();

    // The composer was drawn with each character.
    expect(field.value).toBe("Hello there");
    expect(button("composer-send").disabled).toBe(false);
    expect(renders.message).toBe(before.message);
    expect(renders.timeline).toBe(before.timeline);

    type(field, ", and more");
    fireEvent.change(field, { target: { value: "" } });
    await settle();
    expect(field.value).toBe("");
    expect(button("composer-send").disabled).toBe(true);
    expect(renders.message).toBe(before.message);
    expect(renders.timeline).toBe(before.timeline);
  });

  it("redraws the desktop mic when the text comes and goes, and nothing else around it", async () => {
    const field = await openClub();
    await settle();
    const before = { ...renders };

    type(field, "Hi");
    // A desktop's voice message is sent alone: not while there is text (ComposerVoiceChromePresentation).
    await waitFor(() => expect(button("voice-mic").disabled).toBe(true));
    expect(renders.mic).toBeGreaterThan(before.mic);

    fireEvent.change(field, { target: { value: "" } });
    await waitFor(() => expect(button("voice-mic").disabled).toBe(false));
    await settle();
    expect(renders.message).toBe(before.message);
    expect(renders.timeline).toBe(before.timeline);
  });

  it("on a phone, takes the mic away when the text comes, and not the rows; Send stands there all the time", async () => {
    const field = await openClub(390);
    await settle();
    expect(button("composer-send").disabled).toBe(true);
    const before = { ...renders };

    type(field, "Hi");
    await screen.findByTestId("composer-send");
    expect(screen.queryByTestId("voice-mic")).toBeNull();

    fireEvent.change(field, { target: { value: "" } });
    await screen.findByTestId("voice-mic");
    expect(button("composer-send").disabled).toBe(true);
    await settle();
    expect(renders.message).toBe(before.message);
    expect(renders.timeline).toBe(before.timeline);
  });

  it("does not redraw the rows while a sent message is edited either", async () => {
    const field = await openClub();
    await settle();
    // The arrow up in an empty composer edits the last message of one's own.
    fireEvent.keyDown(field, { key: "ArrowUp" });
    await screen.findByTestId("composer-edit");
    const editField = screen.getByTestId<HTMLTextAreaElement>("composer-text");
    const original = editField.value;
    expect(original).not.toBe("");
    await settle();
    const before = { ...renders };

    type(editField, " (edited)");
    await settle();

    expect(editField.value).toBe(`${original} (edited)`);
    // Changed text can be saved; the same text again cannot.
    expect(button("composer-send").disabled).toBe(false);
    expect(renders.message).toBe(before.message);
    expect(renders.timeline).toBe(before.timeline);

    fireEvent.change(editField, { target: { value: original } });
    await waitFor(() => expect(button("composer-send").disabled).toBe(true));
  });
});

describe("the reactions sheet", () => {
  it("follows who reacted, as the core says it", async () => {
    const backend = createFakeBackend();
    await openClub(1280, backend);
    await settle();
    fireEvent.click(screen.getAllByTestId("who-reacted")[0] as HTMLElement);
    await screen.findByTestId("reactions-sheet");
    const filters = () => screen.queryAllByTestId("reaction-filter").length;
    await waitFor(() => expect(filters()).toBeGreaterThan(1));
    const before = filters();
    const [scopeId = "", groupIdHex = "", messageIdHex = ""] = backend.calls("openReactionDetails")[0] ?? [];
    await act(async () => void (await backend.commands.reactToMessage(scopeId, groupIdHex, messageIdHex, "🦄")));
    await waitFor(() => expect(filters()).toBe(before + 1));
  });
});
