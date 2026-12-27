// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-iosTests/ConversationChromePresentationTests.swift (the line under the title) and the
// order of ConversationView.composerArea
// The conversation as the app mounts it: what its parts make together. Where it scrolls and how it looks is in
// tests/browser/app.spec.ts: jsdom has no layout.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import { type AppContextValue, useApp } from "../../app/context";
import { appScreens } from "../../app/screens";
import { unwrap } from "../../backend/call";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../backend/fake";
import { seedChats } from "../../backend/fake/chats";
import type { ConversationState } from "../../backend/conversation";
import { fakeReference } from "../media/fixtures";
import { withoutBlockedAuthors } from "../safety/blockedAuthors";
import { toasts } from "../../ui";
import { supportsMedia } from "./attach/options";
import { composerOf } from "./composer/model";
import { compactRetention, headerSecondary, memberSubtitle } from "./header";
import { t } from "../../i18n";

const self = fakePeople[0]?.accountIdHex ?? "";
const ana = fakePeople[1]?.accountIdHex ?? "";
const carla = fakePeople[3]?.accountIdHex ?? "";
const groupOf = (title: string) => seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const trip = groupOf("Weekend trip");
const club = groupOf("Book club");
const choir = groupOf("Choir");
const direct = groupOf("Ana");
/** As the fake numbers a chat's earlier messages. */
const earlier = (groupIdHex: string, index: number) => groupIdHex + (0x1000 + index).toString(16).padStart(32, "0");

let backend: FakeBackend;
let app: AppContextValue;

async function show(prepare?: (fake: FakeBackend) => void) {
  backend = createFakeBackend();
  prepare?.(backend);
  const chats = {
    ...appScreens.sections.chats,
    ListActions: function Actions() {
      app = useApp();
      return null;
    },
  };
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App
          screens={{ Profile: appScreens.Profile, sections: { ...appScreens.sections, chats } }}
          accounts={{
            load: async () => [{ accountRef: self, accountIdHex: self, displayName: "Emil Dahl", signedOut: false }],
          }}
        />
      </BackendProvider>
    </StrictMode>,
  );
  await screen.findByTestId("chats");
}

async function open(group: string) {
  act(() => app.navigation.select(group));
  await screen.findByTestId("conversation");
}

/** In the conversation: the chat list says the last message too. */
const said = (text: string) => within(screen.getByTestId("conversation")).findByText(text);
const saidNow = (text: string) => within(screen.getByTestId("conversation")).queryByText(text);

const windows = (group: string) =>
  backend.calls("openConversationWindow").filter(([, groupIdHex]) => groupIdHex === group);

beforeEach(() => toasts.dismiss());
afterEach(cleanup);

describe("an open chat", () => {
  it("has its messages, the composer with every feature's control, and no placeholder", async () => {
    await show();
    await open(club);
    expect(await said("The next one is on Friday")).toBeTruthy();
    expect(screen.getByTestId("composer-text")).toBeTruthy();
    // One + for attachments, polls and stickers; the emoji after the text; the mic.
    expect(screen.getAllByTestId("attach-button")).toHaveLength(1);
    expect(screen.queryByTestId("new-poll")).toBeNull();
    expect(screen.getByTestId("emoji-button")).toBeTruthy();
    expect(screen.getByTestId("voice-mic")).toBeTruthy();
    expect(screen.getByTestId("open-conversation-search")).toBeTruthy();
    expect(screen.getByTestId("open-group-details")).toBeTruthy();
  });

  it("is another conversation for another chat", async () => {
    await show();
    await open(club);
    await said("The next one is on Friday");
    fireEvent.change(screen.getByTestId("composer-text"), { target: { value: "for the club" } });
    await open(direct);
    expect(await said("See you at eight")).toBeTruthy();
    expect(saidNow("The next one is on Friday")).toBeNull();
    expect((screen.getByTestId("composer-text") as HTMLTextAreaElement).value).toBe("");
  });

  it("takes the tray's emoji where the caret is, and its delete key removes what is before it", async () => {
    await show();
    await open(club);
    const field = screen.getByTestId<HTMLTextAreaElement>("composer-text");
    fireEvent.change(field, { target: { value: "Hello there" } });
    field.setSelectionRange(5, 5);
    fireEvent.click(screen.getByTestId("emoji-button"));
    const [first] = await screen.findAllByTestId("emoji-cell");
    const emoji = first?.textContent ?? "";
    fireEvent.click(first as HTMLElement);
    await waitFor(() => expect(field.value).toBe(`Hello${emoji} there`));
    await waitFor(() => expect(field.selectionStart).toBe(5 + emoji.length));

    fireEvent.click(screen.getByTestId("emoji-delete"));
    await waitFor(() => expect(field.value).toBe("Hello there"));
    // A selection goes by itself.
    await waitFor(() => expect(field.selectionStart).toBe(5));
    field.setSelectionRange(0, 6);
    fireEvent.click(screen.getByTestId("emoji-delete"));
    await waitFor(() => expect(field.value).toBe("there"));
  });

  it("keeps its composer while shown, and drops it once left and saved; what was typed comes back", async () => {
    await show();
    await open(club);
    await said("The next one is on Friday");
    const place = { backend, scopeId: windows(club)[0]?.[0] ?? "", groupIdHex: club };
    const shown = composerOf(place);
    // StrictMode mounted it twice: it is still the same one.
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(composerOf(place)).toBe(shown);

    fireEvent.change(screen.getByTestId("composer-text"), { target: { value: "for the club" } });
    await open(direct);
    await said("See you at eight");
    await waitFor(() => expect(composerOf(place)).not.toBe(shown));
    await open(club);
    await waitFor(() => expect((screen.getByTestId("composer-text") as HTMLTextAreaElement).value).toBe("for the club"));
  });
});

describe("Sent under the user's newest message (U10)", () => {
  const sentWords = () => within(screen.getByTestId("conversation")).queryAllByTestId("message-sent");
  const rowSaying = (text: string) => screen.getByText(text).closest<HTMLElement>("[data-testid='timeline-row']");
  const send = (text: string) => {
    fireEvent.change(screen.getByTestId("composer-text"), { target: { value: text } });
    fireEvent.click(screen.getByTestId("composer-send"));
  };

  for (const [where, group] of [["a chat of two", direct], ["a group", club]] as const) {
    it(`is once in ${where}, under the newest message that went out, and stays under a reply`, async () => {
      await show();
      await open(group);
      send("first of mine");
      await said("first of mine");
      send("second of mine");
      await waitFor(() => expect(sentWords()).toHaveLength(1));
      expect(within(rowSaying("second of mine") ?? document.body).getByTestId("message-sent").textContent).toBe("Sent");
      act(() => void backend.receiveMessage(group, "an answer"));
      await said("an answer");
      expect(sentWords()).toHaveLength(1);
      expect(within(rowSaying("second of mine") ?? document.body).getByTestId("message-sent")).toBeTruthy();
    });
  }

  it("is not on an older one while the newest failed: that keeps its mark", async () => {
    await show();
    await open(direct);
    send("went out");
    await waitFor(() => expect(sentWords()).toHaveLength(1));
    act(() => backend.failNextSend());
    send("did not");
    await waitFor(() => expect(within(rowSaying("did not") ?? document.body).getByTestId("failed-notice")).toBeTruthy());
    expect(sentWords()).toHaveLength(0);
  });
});

describe("messages that expire or are pruned", () => {
  /** The id of a message of the open chat, by its text. */
  async function idOf(group: string, text: string) {
    const scopeId = windows(group)[0]?.[0] ?? "";
    const found = await unwrap(backend.commands.timelineMessages(scopeId, { groupIdHex: group, search: text }));
    return found.messages[0]?.messageIdHex ?? "";
  }

  it("leave the open chat at once when the sweep says they expired (messagesExpired)", async () => {
    await show();
    await open(club);
    await said("The next one is on Friday");
    const id = await idOf(club, "The next one is on Friday");
    const opened = windows(club).length;
    act(() => backend.expireMessages(club, [id]));
    await waitFor(() => expect(saidNow("The next one is on Friday")).toBeNull());
    expect(windows(club)).toHaveLength(opened + 1);
    // The rest stays, and so does the composer.
    expect(screen.getByTestId("composer-text")).toBeTruthy();
    expect(within(screen.getByTestId("conversation")).getAllByTestId("message").length).toBeGreaterThan(0);
  });

  it("are no reason to open the window again when they were of another chat or another account", async () => {
    await show();
    await open(club);
    await said("The next one is on Friday");
    const opened = windows(club).length;
    act(() => {
      backend.emit("messagesExpired", { accountIdHex: self, groupIdsHex: [trip, direct] });
      backend.emit("messagesExpired", { accountIdHex: ana, groupIdsHex: [club] });
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(windows(club)).toHaveLength(opened);
    act(() => backend.emit("messagesExpired", { accountIdHex: self, groupIdsHex: [trip, club.toUpperCase()] }));
    await waitFor(() => expect(windows(club)).toHaveLength(opened + 1));
  });

  it("leave the conversation's search too", async () => {
    await show();
    await open(club);
    await said("The next one is on Friday");
    fireEvent.click(screen.getByTestId("open-conversation-search"));
    fireEvent.change(await screen.findByTestId("conversation-search-field"), { target: { value: "The next one is on Friday" } });
    const status = () => screen.getByTestId("conversation-search-status").textContent;
    await waitFor(() => expect(status()).toBe("1 of 1"));
    const id = await idOf(club, "The next one is on Friday");
    act(() => backend.expireMessages(club, [id]));
    await waitFor(() => expect(status()).toBe("No matches"), { timeout: 3000 });
  });
});

describe("the message a search result or a notification names", () => {
  it("is where the conversation opens, and is asked for once", async () => {
    await show();
    const target = earlier(trip, 10);
    act(() => app.presentChat({ groupIdHex: trip, messageIdHex: target }));
    await screen.findByTestId("conversation");
    // The newest fifty would not have it: the window was opened at it.
    await waitFor(() => expect(document.querySelector(`[data-message-id="${target}"]`)).not.toBeNull());
    expect(JSON.stringify(windows(trip).at(-1))).toContain(target);
    await waitFor(() => expect(app.navigation.state().messageTarget).toBeNull());
  });

  it("is taken too when its chat is open already, without opening the chat again", async () => {
    await show();
    await open(club);
    await said("The next one is on Friday");
    const opened = windows(club).length;
    act(() => app.presentChat({ groupIdHex: club, messageIdHex: earlier(club, 1) }));
    await waitFor(() => expect(app.navigation.state().messageTarget).toBeNull());
    expect(windows(club)).toHaveLength(opened);
    expect(saidNow("The next one is on Friday")).not.toBeNull();
  });

  it("of another chat is left for that chat", async () => {
    await show();
    await open(club);
    await said("The next one is on Friday");
    act(() => app.presentChat({ groupIdHex: trip, messageIdHex: earlier(trip, 10) }));
    await waitFor(() => expect(document.querySelector(`[data-message-id="${earlier(trip, 10)}"]`)).not.toBeNull());
  });
});

describe("the line under the title", () => {
  it("counts a group's people, and says of a chat of two that it is encrypted", async () => {
    await show();
    await open(club);
    await waitFor(() => expect(screen.getByTestId("chat-secondary").textContent).toBe("4 people"));
    await open(direct);
    await said("See you at eight");
    expect(screen.getByTestId("chat-secondary").textContent).toBe("End-to-end encrypted");
  });

  it("has the timer of messages that disappear, said in full to a screen reader", async () => {
    await show();
    await open(club);
    await said("The next one is on Friday");
    const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
    backend.setGroupAdmins(self, club, [self]);
    await act(async () => {
      await unwrap(backend.commands.updateMessageRetention(scopeId, club, 3600));
      // As MDK says after the commit.
      backend.emit("groupStateUpdated", { accountIdHex: self, groupIdHex: club });
    });
    await waitFor(() => expect(screen.getByTestId("chat-timer").textContent).toBe("1h"));
    expect(screen.getByTestId("chat-secondary").querySelector(".ui-visually-hidden")?.textContent).toBe(
      "4 people, disappearing messages: 1 hour",
    );
  });

  it("says Connecting while the runtime starts again", async () => {
    await show();
    await open(club);
    await waitFor(() => expect(screen.getByTestId("chat-secondary").textContent).toBe("4 people"));
    act(() => backend.setRuntimePhase("starting"));
    await waitFor(() => expect(screen.getByTestId("chat-secondary").textContent).toBe("Connecting…"));
    act(() => backend.setRuntimePhase("running"));
    await waitFor(() => expect(screen.getByTestId("chat-secondary").textContent).toBe("4 people"));
  });

  it("is decided as White Noise decides it", () => {
    expect(memberSubtitle(5, false, t)).toBe("5 people");
    expect(memberSubtitle(1, false, t)).toBe("1 person");
    expect(memberSubtitle(0, false, t)).toBe("Just you");
    expect(memberSubtitle(2, true, t)).toBeNull();
    expect(memberSubtitle(null, false, t)).toBeNull();
    expect(headerSecondary({ warmingUp: true, subtitle: "5 people", retentionSeconds: 60 })).toEqual({ type: "connecting" });
    expect(headerSecondary({ warmingUp: false, subtitle: "5 people", retentionSeconds: 60 })).toEqual({
      type: "retention",
      seconds: 60,
      subtitle: "5 people",
    });
    expect(headerSecondary({ warmingUp: false, subtitle: null, retentionSeconds: 60 })).toEqual({
      type: "retention",
      seconds: 60,
      subtitle: null,
    });
    expect(headerSecondary({ warmingUp: false, subtitle: null, retentionSeconds: 0 })).toEqual({ type: "subtitle", subtitle: null });
  });

  it("shortens the timer: whole weeks as weeks, else the two largest units", () => {
    expect(compactRetention(30, "en")).toBe("30s");
    expect(compactRetention(5 * 60, "en")).toBe("5m");
    expect(compactRetention(8 * 3600, "en")).toBe("8h");
    expect(compactRetention(86_400, "en")).toBe("1d");
    expect(compactRetention(7 * 86_400, "en")).toBe("1w");
    expect(compactRetention(30 * 86_400, "en")).toBe("30d");
    expect(compactRetention(90 * 60, "en")).toBe("1h 30m");
    expect(compactRetention(86_400 + 3600 + 60, "en")).toBe("1d 1h");
  });
});

describe("a chat whose messages disappear (m-chat, m-group-chat)", () => {
  async function setTimer(group: string, seconds: number) {
    const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
    backend.setGroupAdmins(self, group, [self]);
    await act(async () => {
      await unwrap(backend.commands.updateMessageRetention(scopeId, group, seconds));
      backend.emit("groupStateUpdated", { accountIdHex: self, groupIdHex: group });
    });
  }

  it("has the standing line above its first message, and none without a timer", async () => {
    await show();
    await open(club);
    await said("The next one is on Friday");
    expect(screen.queryByTestId("timer-line")).toBeNull();
    await setTimer(club, 7 * 86_400);
    const line = await screen.findByTestId("timer-line");
    // In the timer picker's words (durationText): the board's "1 week" is White Noise's "7 days".
    expect(line.textContent).toBe("Messages disappear after 7 days");
    // At the top: before every message of the timeline.
    const [first] = screen.getAllByTestId("timeline-row");
    expect(line.compareDocumentPosition(first as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await setTimer(club, 0);
    await waitFor(() => expect(screen.queryByTestId("timer-line")).toBeNull());
  });

  it("of two people has the timer in the header as well as the line", async () => {
    await show();
    await open(direct);
    await said("See you at eight");
    expect(screen.queryByTestId("chat-timer")).toBeNull();
    await setTimer(direct, 3600);
    await waitFor(() => expect(screen.getByTestId("chat-timer").textContent).toBe("1h"));
    expect(screen.getByTestId("chat-secondary").querySelector(".ui-visually-hidden")?.textContent).toBe(
      "Disappearing messages: 1 hour",
    );
    expect(screen.getByTestId("timer-line").textContent).toBe("Messages disappear after 1 hour");
  });
});

describe("the composer's buttons (m-chat, d-chats)", () => {
  /** The window's width, and whether the screen is touched. */
  function device(width: number, touch: boolean) {
    vi.stubGlobal("innerWidth", width);
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: touch && query.includes("pointer: coarse"),
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    }));
  }
  afterEach(() => vi.unstubAllGlobals());

  /** The composer's row, by test id, in the order it shows them. */
  const row = () =>
    [...(document.querySelector(".composer-row")?.querySelectorAll("[data-testid]") ?? [])]
      .map((element) => element.getAttribute("data-testid"))
      .filter((id) => ["attach-button", "composer-text", "emoji-button", "composer-camera", "voice-mic", "composer-send"].includes(id ?? ""));

  it("on a phone with an empty field are attach, field with the smiley inside it, camera, mic and Send, which takes the text alone", async () => {
    device(390, true);
    await show();
    await open(club);
    await screen.findByTestId("composer-camera");
    expect(row()).toEqual(["attach-button", "composer-text", "emoji-button", "composer-camera", "voice-mic", "composer-send"]);
    // The smiley is in the field, not beside it.
    expect(screen.getByTestId("emoji-button").closest(".composer-field")).not.toBeNull();
    expect(screen.getByTestId("composer-camera").closest(".composer-field")).toBeNull();
    fireEvent.change(screen.getByTestId("composer-text"), { target: { value: "Hello" } });
    expect(row()).toEqual(["attach-button", "composer-text", "emoji-button", "composer-send"]);
  });

  it("on a phone the camera opens the system camera, and what it took goes into the draft", async () => {
    device(390, true);
    await show();
    await open(trip);
    fireEvent.click(await screen.findByTestId("composer-camera"));
    const input = screen.getByTestId<HTMLInputElement>("composer-camera-input");
    expect(input.getAttribute("capture")).toBe("environment");
    expect(input.accept).toBe("image/*,video/*");
    expect(input.multiple).toBe(false);
    const photo = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "Camera.jpg", { type: "image/jpeg" });
    fireEvent.change(input, { target: { files: [photo] } });
    await waitFor(() => expect(backend.calls("stageDraftAttachment").map(([, , request]) => request.fileName)).toEqual(["Camera.jpg"]), {
      timeout: 5000,
    });
  });

  it("has no camera where the screen is not touched", async () => {
    device(390, false);
    await show();
    await open(club);
    await screen.findByTestId("composer-text");
    expect(screen.queryByTestId("composer-camera")).toBeNull();
    // A narrow window of a computer: the smiley still sits in the field.
    expect(screen.getByTestId("emoji-button").closest(".composer-field")).not.toBeNull();
  });

  it("on a desktop are attach, field, smiley, mic and Send, the smiley beside the field and no camera", async () => {
    device(1280, false);
    await show();
    await open(club);
    await screen.findByTestId("voice-mic");
    expect(row()).toEqual(["attach-button", "composer-text", "emoji-button", "voice-mic", "composer-send"]);
    expect(screen.getByTestId("emoji-button").closest(".composer-field")).toBeNull();
  });
});

describe("in the composer's place", () => {
  it("of an invitation is the answer, and accepting keeps the messages and brings the composer", async () => {
    await show();
    await open(choir);
    await screen.findByTestId("invitation-prompt");
    act(() => void backend.receiveMessage(choir, "Hi Emil, can I add you?"));
    expect(await said("Hi Emil, can I add you?")).toBeTruthy();
    expect(screen.queryByTestId("invitation-prompt")).toBeNull();
    expect(screen.queryByTestId("composer-text")).toBeNull();
    // An invitation is read: nothing is done to its messages.
    expect(screen.queryByTestId("action-row")).toBeNull();
    fireEvent.click(screen.getByTestId("accept-invitation"));
    await waitFor(() => expect(screen.queryByTestId("invitation")).toBeNull());
    expect(await screen.findByTestId("composer-text")).toBeTruthy();
    expect(saidNow("Hi Emil, can I add you?")).not.toBeNull();
    await waitFor(() => expect(screen.getAllByTestId("action-row").length).toBeGreaterThan(0));
  });

  it("of a chat with a blocked person is why nothing can be sent, with Unblock and the profile", async () => {
    await show();
    await open(direct);
    await screen.findByTestId("composer-text");
    act(() => backend.setBlockedUsers([ana]));
    const notice = await screen.findByTestId("blocked-conversation");
    expect(notice.textContent).toContain("You blocked this user. Unblock them to send messages.");
    expect(screen.queryByTestId("composer-text")).toBeNull();
    fireEvent.click(screen.getByTestId("blocked-view-profile"));
    expect(await screen.findByTestId("profile-sheet")).toBeTruthy();
    fireEvent.click(screen.getByTestId("blocked-unblock"));
    await waitFor(() => expect(backend.calls("unblockUser")).toHaveLength(1));
    expect(await screen.findByTestId("composer-text")).toBeTruthy();
    expect(screen.queryByTestId("blocked-conversation")).toBeNull();
  });

  it("of a group with a blocked member stays the composer", async () => {
    await show();
    await open(club);
    await screen.findByTestId("composer-text");
    act(() => backend.setBlockedUsers([ana]));
    await waitFor(() => expect(backend.calls("openBlockedUsers").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("blocked-conversation")).toBeNull();
    expect(screen.getByTestId("composer-text")).toBeTruthy();
  });
});

describe("a message's menu and the media viewer (1.5.3, 1.5.5)", () => {
  it("offers Report on another's message in a group, and no Block: that is in the person's details (5.2.s)", async () => {
    await show();
    await open(club);
    const text = await said("The next one is on Friday");
    const row = text.closest("[data-testid=timeline-row]") as HTMLElement;
    fireEvent.contextMenu(within(row).getByTestId("bubble"));
    const menu = await screen.findByTestId("action-menu");
    expect(within(menu).getByTestId("action-report")).toBeTruthy();
    expect(within(menu).queryByTestId("action-block")).toBeNull();
  });

  it("the viewer's Forward closes it and opens the forward sheet for the message", async () => {
    await show();
    act(() => {
      backend.receiveEvent(club, {
        timeline: {
          sender: ana,
          plaintext: "Sunset",
          media: [{ type: "accepted", attachmentIndex: 0, reference: fakeReference("sunset.jpg", "image/jpeg") }],
        },
      });
    });
    await unwrap(backend.commands.setMediaConnectivity(true));
    await open(club);
    const tile = await screen.findByTestId("media-tile");
    await waitFor(() => expect(tile.getAttribute("data-state")).toBe("ready"));
    fireEvent.click(tile);
    fireEvent.click(await screen.findByTestId("look-open"));
    const viewer = await screen.findByTestId("viewer");
    fireEvent.click(await within(viewer).findByTestId("viewer-forward"));
    expect(screen.queryByTestId("viewer")).toBeNull();
    expect(await screen.findByTestId("forward-sheet")).toBeTruthy();
  });
});

describe("what a blocked person wrote", () => {
  const tokens = (content: string) => ({
    blocks: [{ type: "paragraph" as const, inlines: [{ type: "text" as const, content }] }],
    truncated: false,
    blankLinesBefore: [0],
  });

  it("is not shown in a group, nor quoted by an answer to it, and comes back with an unblock", async () => {
    await show();
    await open(club);
    await said("The next one is on Friday");
    let theirs = "";
    act(() => {
      theirs = backend.receiveEvent(club, { timeline: { sender: ana, plaintext: "Buy cheap watches", contentTokens: tokens("Buy cheap watches") } });
    });
    const quoted = (await said("Buy cheap watches")).closest("[data-testid=timeline-row]");
    expect(quoted).not.toBeNull();
    act(() => {
      backend.receiveEvent(club, {
        timeline: {
          sender: carla,
          plaintext: "Please stop",
          contentTokens: tokens("Please stop"),
          replyToMessageIdHex: theirs,
          replyPreview: {
            messageIdHex: theirs,
            replyToMessageIdHex: null,
            sender: ana,
            plaintext: "Buy cheap watches",
            contentTokens: tokens("Buy cheap watches"),
            kind: 9,
            sticker: null,
            media: [],
            deleted: false,
            deletionSource: "unknown",
            invalidationStatus: null,
            thread: null,
          },
        },
      });
    });
    const answer = () => (saidNow("Please stop") as HTMLElement).closest("[data-testid=timeline-row]") as HTMLElement;
    await said("Please stop");
    expect(within(answer()).getByTestId("quote").textContent).toContain("Buy cheap watches");

    act(() => backend.setBlockedUsers([ana.toUpperCase()]));
    await waitFor(() => expect(saidNow("Buy cheap watches")).toBeNull());
    // The answer stays, with nothing in the quote's place.
    expect(saidNow("Please stop")).not.toBeNull();
    expect(within(answer()).queryByTestId("quote")).toBeNull();
    // The others' messages are untouched.
    expect(saidNow("The next one is on Friday")).not.toBeNull();

    act(() => backend.setBlockedUsers([]));
    // The message, and the quote of it.
    await waitFor(() => expect(within(screen.getByTestId("conversation")).getAllByText("Buy cheap watches")).toHaveLength(2));
    expect(within(answer()).getByTestId("quote").textContent).toContain("Buy cheap watches");
  });

  it("is decided row by row: theirs go, an answer loses its quote, and the rest are the same objects", () => {
    const row = (id: string, sender: string, quotes?: string) =>
      ({
        timeline: {
          messageIdHex: id,
          sender,
          replyToMessageIdHex: quotes ? "q" : null,
          replyPreview: quotes ? { sender: quotes } : null,
        },
      }) as unknown as ConversationState["messages"][number];
    const [mine, theirs, answer, other] = [row("1", self), row("2", ana.toUpperCase()), row("3", carla, ana), row("4", carla, self)];
    const window = { messages: [mine, theirs, answer, other] } as ConversationState;
    expect(withoutBlockedAuthors(window, new Set())).toBe(window);
    expect(withoutBlockedAuthors(window, new Set([carla.slice(0, 10)]))).toBe(window);
    const shown = withoutBlockedAuthors(window, new Set([ana])).messages;
    expect(shown.map(({ timeline }) => timeline.messageIdHex)).toEqual(["1", "3", "4"]);
    expect(shown[0]).toBe(mine);
    expect(shown[2]).toBe(other);
    expect(shown[1]?.timeline.replyPreview).toBeNull();
    expect(shown[1]?.timeline.replyToMessageIdHex).toBeNull();
  });
});

describe("history another device brought", () => {
  it("has a rule over the first message that came by itself after it", async () => {
    await show();
    await open(choir);
    const slot = "ab".repeat(16);
    act(() => {
      backend.receiveEvent(choir, {
        timeline: { plaintext: "Who brings the ladder?", importedFrom: { deviceSlotIdHex: slot, deviceLabel: "MacBook" } },
      });
      backend.receiveEvent(choir, { timeline: { plaintext: "Great, see you then." } });
    });
    await said("Great, see you then.");
    const divider = await screen.findByTestId("imported-divider");
    expect(divider.textContent).toBe("Messages above came from MacBook");
    // Over the live one, after the imported one.
    const rows = [...document.querySelectorAll("[data-testid=timeline-row]")];
    const live = rows.find((row) => row.textContent?.includes("Great, see you then."));
    expect(live?.contains(divider)).toBe(true);
    expect(screen.getAllByTestId("imported-divider")).toHaveLength(1);
  });
});

describe("whether a group takes media", () => {
  const media = { required: true, version: "v2", allowedLocatorKinds: ["blossom-v1"] };
  it("needs encrypted media of a known version, kept where the app can put it", () => {
    expect(supportsMedia(media)).toBe(true);
    expect(supportsMedia({ ...media, required: false })).toBe(false);
    expect(supportsMedia({ ...media, version: null })).toBe(false);
    expect(supportsMedia({ ...media, allowedLocatorKinds: ["other"] })).toBe(false);
  });
});
