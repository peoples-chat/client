// SPDX-License-Identifier: AGPL-3.0-only
// The chat list and a chat on radio (#1032), over the fake back end's radio: boards 1.4.1, 1.4.2, 1.4.3, 1.5.2, 1.6.1 and
// 2.1.1. After the earlier peoples.chat client's tests of its chat screen, composer and message list (origin/main:
// src/ui/MessageList.test.tsx, src/screens tests). White Noise has no radio. How it looks is in tests/browser/radio-chat.spec.ts.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import { type AppContextValue, useApp } from "../../app/context";
import { appScreens } from "../../app/screens";
import { unwrap } from "../../backend/call";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../backend/fake";
import { type FakeChat, seedChats } from "../../backend/fake/chats";
import type { FakeEvent } from "../../backend/fake/conversations";
import { setLanguage } from "../../i18n";
import { toasts } from "../../ui";
import { fakeChat } from "../chats/fixtures";
import { Message } from "../conversation/messages/Message";
import { Timeline } from "../conversation/timeline/Timeline";
import { useConversationWindow } from "../conversation/timeline/useConversationWindow";
import { fakeReference } from "../media/fixtures";
import { RADIO_TEXT_BYTES, radioBytes, waitingKey } from "./rules";

const self = fakePeople[0]?.accountIdHex ?? "";
const bob = fakePeople[1]?.accountIdHex ?? "";
const carol = fakePeople[2]?.accountIdHex ?? "";
const groupOf = (title: string) => seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
// Ana's chat is with Bob, Ben's with Carol: both have a MeshCore radio in the fake.
const ana = groupOf("Ana");
const ben = groupOf("Ben");
const trip = groupOf("Weekend trip");

let backend: FakeBackend;
let app: AppContextValue;

beforeEach(() => {
  setLanguage("en");
  toasts.dismiss();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function show(prepare?: (fake: FakeBackend) => void, chats?: (accountIdHex: string) => FakeChat[]) {
  backend = createFakeBackend({}, chats ? { seedChats: chats } : {});
  prepare?.(backend);
  const section = {
    ...appScreens.sections.chats,
    ListActions: function Actions() {
      app = useApp();
      const Usual = appScreens.sections.chats.ListActions;
      return Usual ? <Usual /> : null;
    },
  };
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App
          screens={{ Profile: appScreens.Profile, sections: { ...appScreens.sections, chats: section } }}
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

const row = (group: string) => screen.getByTestId(`chat-${group}`);
const inChat = () => within(screen.getByTestId("conversation"));
const bubbleOf = (text: string) => {
  const bubble = inChat().getByText(text).closest<HTMLElement>("[data-testid=bubble]");
  if (!bubble) throw new Error(`no bubble says ${text}`);
  return bubble;
};
const offline = (fake: FakeBackend) => {
  fake.radio.pairNow();
  fake.radio.setInternet(false);
};

describe("the chat list on radio (1.4.1, 1.4.2)", () => {
  it("marks the direct chats that go by radio, and not a group", async () => {
    await show(offline);
    await waitFor(() => expect(within(row(ana)).getByTestId("radio-mark")).toBeTruthy());
    expect(within(row(ana)).getByRole("img", { name: "Reachable by radio" })).toBeTruthy();
    expect(within(row(ben)).getByTestId("radio-mark")).toBeTruthy();
    expect(within(row(trip)).queryByTestId("radio-mark")).toBeNull();
  });

  it("marks a contact the paired radio heard lately while the internet is up, and nothing without a radio", async () => {
    await show((fake) => fake.radio.hear(carol, 25 * 60 * 60 * 1000));
    await screen.findByTestId(`chat-${ana}`);
    expect(screen.queryAllByTestId("radio-mark")).toHaveLength(0);
    act(() => backend.radio.pairNow());
    await waitFor(() => expect(within(row(ana)).getByTestId("radio-mark")).toBeTruthy());
    // Carol was heard more than a day ago.
    expect(within(row(ben)).queryByTestId("radio-mark")).toBeNull();
  });

  it("loses the mark when the contact's radio can't be reached and wasn't heard lately", async () => {
    await show((fake) => {
      offline(fake);
      fake.radio.hear(bob, 25 * 60 * 60 * 1000);
    });
    await waitFor(() => expect(within(row(ana)).getByTestId("radio-mark")).toBeTruthy());
    act(() => backend.radio.setContactRadio(bob, false));
    await waitFor(() => expect(within(row(ana)).queryByTestId("radio-mark")).toBeNull());
  });

  it("says that the user's last message waits for internet", async () => {
    const chats = (accountIdHex: string) => [
      fakeChat({ title: "Familien", message: { plaintext: "Dinner?", sender: accountIdHex, deliveryState: "pending" } }, 1),
      fakeChat({ title: "Astrid Holm", direct: true, message: "All fine here." }, 2),
    ];
    await show(offline, chats);
    const familien = await screen.findByTestId(`chat-${(1).toString(16).padStart(32, "0")}`);
    await waitFor(() => expect(familien.textContent).toContain("Message waits for internet"));
    act(() => backend.radio.setInternet(true));
    await waitFor(() => expect(familien.textContent).not.toContain("Message waits for internet"));
    expect(familien.textContent).toContain("Dinner?");
  });
});

describe("the banner (1.4.2)", () => {
  it("is the radio's in place of the offline band while a radio is connected", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await show();
    await act(async () => {
      await backend.commands.networkChanged(false);
      vi.advanceTimersByTime(3000);
    });
    expect(await screen.findByTestId("offline-band")).toBeTruthy();
    expect(screen.queryByTestId("radio-banner")).toBeNull();
    act(() => backend.radio.pairNow());
    const banner = await screen.findByTestId("radio-banner");
    expect(banner.textContent).toBe("Internet’s out. Radio’s on!Short messages still get to your people.");
    expect(screen.queryByTestId("offline-band")).toBeNull();
    await act(() => backend.commands.networkChanged(true));
    await waitFor(() => expect(screen.queryByTestId("radio-banner")).toBeNull());
  });

  // UI spec U23 (#427): told once. The banner is over the chat list, under its search field, and not over the window.
  it("sits over the chat list, and an open chat on radio says it in its header but has no band", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await show(offline);
    await act(async () => {
      await backend.commands.networkChanged(false);
      vi.advanceTimersByTime(3000);
    });
    const banner = await screen.findByTestId("radio-banner");
    const list = screen.getByTestId("chats");
    expect(list.contains(banner)).toBe(true);
    expect(screen.getByTestId("chat-search").compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("root-main").contains(banner)).toBe(true);
    await open(ana);
    expect((await screen.findByTestId("radio-notice")).getAttribute("aria-label")).toContain("Internet is down. Messages now go by radio.");
    expect(inChat().queryByTestId("radio-banner")).toBeNull();
    expect(screen.queryByTestId("offline-band")).toBeNull();
    expect(screen.getAllByTestId("radio-banner").every((one) => list.contains(one))).toBe(true);
  });
});

describe("a chat on radio (1.5.2)", () => {
  it("says it is reachable by radio, why, and has the radio composer", async () => {
    await show(offline);
    await open(ana);
    expect((await screen.findByTestId("radio-reach")).textContent).toBe("Reachable by radio");
    expect(within(screen.getByTestId("chat-title").parentElement as HTMLElement).getByTestId("radio-reach")).toBeTruthy();
    expect(screen.getByTestId("radio-notice").getAttribute("aria-label")).toContain("Internet is down. Messages now go by radio.");
    const attach = inChat().getByTestId("attach-waits");
    expect(attach.getAttribute("aria-label")).toBe("Attachments wait for internet");
    expect((attach as HTMLButtonElement).disabled).toBe(true);
    const field = inChat().getByTestId("composer-text");
    expect(field.getAttribute("placeholder")).toBe("Keep it short and sweet");
    expect(inChat().getByTestId("composer-send").getAttribute("aria-label")).toBe("Send by radio");
    expect(inChat().getByTestId("composer-send").closest(".composer-send-radio")).not.toBeNull();
  });

  it("counts the bytes against the radio's limit, and a longer text waits for the internet", async () => {
    await show(offline);
    await open(ana);
    const field = await inChat().findByTestId("composer-text");
    await screen.findByTestId("radio-reach");
    fireEvent.change(field, { target: { value: "Are you okay?" } });
    expect(inChat().queryByTestId("composer-radio-count")).toBeNull();
    // Near the end of what fits it counts.
    fireEvent.change(field, { target: { value: "a".repeat(80) } });
    expect(inChat().getByTestId("composer-radio-count").textContent).toBe("80/96" + "80 of 96 bytes for radio");
    // Two bytes a letter.
    fireEvent.change(field, { target: { value: "ø".repeat(49) } });
    expect(inChat().getByTestId("composer-radio-count").textContent).toBe(
      "Waits for internet" + "Too long for radio: 98 of 96 bytes. It waits for the internet.",
    );
    expect(inChat().getByTestId("composer-send").getAttribute("aria-label")).toBe("Send when the internet is back");
    expect(inChat().getByTestId("composer-send").closest(".composer-send-radio")).toBeNull();
  });

  it("sends a text by radio, with the radio's mark, bubble and confirmed tick, until its relay copy", async () => {
    await show(offline);
    await open(ana);
    await screen.findByTestId("radio-reach");
    fireEvent.change(inChat().getByTestId("composer-text"), { target: { value: "All fine here." } });
    fireEvent.click(inChat().getByTestId("composer-send"));
    // The row is the composer's own until MDK's takes its place.
    await waitFor(() =>
      expect(within(bubbleOf("All fine here.")).getByRole("img", { name: "Confirmed by the other radio" })).toBeTruthy(),
    );
    expect(bubbleOf("All fine here.").classList.contains("message-bubble-radio")).toBe(true);
    expect(within(bubbleOf("All fine here.")).getByTestId("message-radio").textContent).toBe("Radio");
    // The relay copy: published, it is sent as any message, and keeps its radio mark.
    act(() => backend.radio.setInternet(true));
    await waitFor(() => expect(within(bubbleOf("All fine here.")).getByRole("img", { name: "Sent" })).toBeTruthy());
    expect(within(bubbleOf("All fine here.")).getByTestId("message-radio")).toBeTruthy();
    expect(inChat().queryByTestId("radio-notice")).toBeNull();
  });

  it("says when the other radio didn't confirm", async () => {
    await show((fake) => {
      offline(fake);
      fake.radio.setOutcome("timedOut");
    });
    await open(ana);
    await screen.findByTestId("radio-reach");
    fireEvent.change(inChat().getByTestId("composer-text"), { target: { value: "Hello?" } });
    fireEvent.click(inChat().getByTestId("composer-send"));
    expect((await inChat().findByTestId("radio-timed-out")).textContent).toBe(
      "Not confirmed by radio. It goes by internet once a server is back.",
    );
  });

  it("shows a text received by radio with the radio's mark", async () => {
    await show(offline);
    await open(ana);
    await screen.findByTestId("radio-reach");
    act(() => void backend.radio.receiveByRadio(ana, "Power is out on the whole street."));
    const bubble = (await inChat().findByText("Power is out on the whole street.")).closest<HTMLElement>("[data-testid=bubble]");
    if (!bubble) throw new Error("no bubble");
    expect(within(bubble).getByTestId("message-radio").textContent).toBe("Radio");
    expect(bubble.classList.contains("message-bubble-radio")).toBe(false);
  });

  it("says why a chat can't go by radio, and that messages wait", async () => {
    await show((fake) => {
      offline(fake);
      fake.radio.setContactRadio(bob, false);
    });
    await open(ana);
    expect((await screen.findByTestId("radio-reach")).textContent).toBe("Not reachable");
    expect(inChat().getByTestId("radio-notice").textContent).toBe(
      "Internet is down. Ana hasn’t shared a radio. Messages wait until it is back.",
    );
    // The usual composer: nothing goes by radio.
    expect(inChat().getByTestId("composer-text").getAttribute("placeholder")).toBe("Message");
    expect(inChat().queryByTestId("attach-waits")).toBeNull();
  });

  it("says in a group only that messages wait, and a text of the user's waits there", async () => {
    await show(offline);
    await open(trip);
    expect((await inChat().findByTestId("radio-notice")).textContent).toBe("Internet is down. Messages wait until it is back.");
    expect(screen.queryByTestId("radio-reach")).toBeNull();
    fireEvent.change(inChat().getByTestId("composer-text"), { target: { value: "See you all" } });
    fireEvent.click(inChat().getByTestId("composer-send"));
    await inChat().findByText("See you all");
    // MDK's row, once it has the message: it waits for a relay.
    await waitFor(() => expect(bubbleOf("See you all").closest("[data-message-id^=pending]")).toBeNull());
    expect(within(bubbleOf("See you all")).getByRole("img", { name: "Waits for internet" })).toBeTruthy();
    expect(bubbleOf("See you all").classList.contains("message-bubble-waiting")).toBe(true);
  });

  it("shows once how a message travels, until it is put away", async () => {
    await show(offline);
    await open(ana);
    const panel = await screen.findByTestId("radio-panel");
    expect(panel.textContent).toContain("Your message goes hand to hand to Ana");
    fireEvent.click(screen.getByTestId("radio-panel-away"));
    await waitFor(() => expect(screen.queryByTestId("radio-panel")).toBeNull());
  });

  it("opens Radio and privacy from the notice", async () => {
    await show(offline);
    await open(ana);
    fireEvent.click(await screen.findByTestId("radio-notice"));
    const sheet = await screen.findByTestId("radio-privacy-sheet");
    expect(within(sheet).getByText("Radio and privacy")).toBeTruthy();
    expect(within(sheet).getAllByRole("listitem").map((item) => item.querySelector("b")?.textContent)).toEqual([
      "Only the chat can read them",
      "Sent by someone in the chat",
      "The same keys until you are online",
      "Seen by anyone in range",
      "Delivery is not guaranteed",
    ]);
  });

  it("has the By radio pill in a desktop's header while the internet is up (2.1.1)", async () => {
    await show((fake) => fake.radio.pairNow());
    await open(ana);
    expect((await screen.findByTestId("radio-mesh-pill")).textContent).toBe("By radio");
    await open(trip);
    await waitFor(() => expect(screen.queryByTestId("radio-mesh-pill")).toBeNull());
  });
});

describe("Radio and privacy", () => {
  it("is a page under Radio in the settings once a radio is paired, saying what radio does not protect", async () => {
    await show((fake) => fake.radio.pairNow());
    fireEvent.click(await screen.findByTestId("rail-profile"));
    fireEvent.click(await screen.findByTestId("settings-radio"));
    fireEvent.click(await screen.findByTestId("radio-privacy-row"));
    const page = await screen.findByTestId("radio-privacy");
    expect(page.textContent).toContain("Radio protects less than the internet:");
    expect(page.textContent).toContain(
      "Radio proves only that a message comes from someone in the chat. Over the internet it also proves which device sent it.",
    );
    expect(within(page).getAllByRole("listitem")).toHaveLength(5);
  });
});

describe("contacts (1.4.3, 1.6.1)", () => {
  it("marks in New chat the contacts whose radio was heard lately", async () => {
    await show((fake) => fake.radio.pairNow());
    fireEvent.click(await screen.findByTestId("new-chat"));
    const bobRow = await screen.findByTestId(`person-${bob}`);
    await waitFor(() => expect(within(bobRow).getByTestId("person-radio-mark")).toBeTruthy());
    expect(within(bobRow).getByRole("img", { name: "Reachable by radio" })).toBeTruthy();
    const dave = fakePeople[3]?.accountIdHex ?? "";
    expect(within(await screen.findByTestId(`person-${dave}`)).queryByTestId("person-radio-mark")).toBeNull();
  });

  it("has the Radio row in a contact's details: Heard 5 minutes ago", async () => {
    await show((fake) => fake.radio.pairNow());
    await open(ana);
    fireEvent.click(screen.getByTestId("open-details"));
    const radio = await screen.findByTestId("contact-radio");
    expect(radio.textContent).toBe("RadioHeard 5 minutes ago");
  });

  it("has no Radio row without a paired radio", async () => {
    await show();
    await open(ana);
    fireEvent.click(screen.getByTestId("open-details"));
    await screen.findByTestId("chat-details-timer");
    expect(screen.queryByTestId("contact-radio")).toBeNull();
  });
});

describe("a message of media that waits (1.5.2)", () => {
  async function shown(events: FakeEvent[], offlineNow: boolean) {
    const fake = createFakeBackend();
    const { scopeId } = await unwrap(fake.commands.activateAccountScope(self));
    const group = groupOf("Neighbours");
    for (const event of events) fake.receiveEvent(group, event);
    function Screen() {
      const open = useConversationWindow({ scopeId, groupIdHex: group });
      return (
        <Timeline
          open={open}
          renderMessage={(row) => (
            <Message
              {...row}
              ownAccountIdHex={self}
              group
              offline={offlineNow}
              actions={{ openProfile: vi.fn(), openChat: vi.fn(), openExternal: vi.fn() }}
            />
          )}
        />
      );
    }
    render(
      <BackendProvider backend={fake}>
        <Screen />
      </BackendProvider>,
    );
    await screen.findAllByTestId("timeline-row");
  }

  const photo = (): FakeEvent => ({
    timeline: {
      sender: self,
      direction: "sent",
      sourceMessageIdHex: null,
      plaintext: "",
      media: [{ type: "accepted", attachmentIndex: 0, reference: fakeReference("mast.jpg", "image/jpeg") }],
    },
  });

  it("is the dashed Photo waits for internet while no relay can be reached", async () => {
    await shown([photo()], true);
    expect(screen.getByTestId("message-waiting").textContent).toBe("Photo waits for internet");
  });

  it("is the usual message with the internet", async () => {
    await shown([photo()], false);
    expect(screen.queryByTestId("message-waiting")).toBeNull();
  });

  it("is named by its kind", () => {
    const one = (name: string, type: string) => [
      { type: "accepted" as const, attachmentIndex: 0, reference: fakeReference(name, type) },
    ];
    expect(waitingKey(one("a.jpg", "image/jpeg"))).toBe("radio.waits-photo");
    expect(waitingKey(one("a.mp4", "video/mp4"))).toBe("radio.waits-video");
    expect(waitingKey(one("a.m4a", "audio/mp4"))).toBe("radio.waits-voice");
    expect(waitingKey(one("a.pdf", "application/pdf"))).toBe("radio.waits-file");
    expect(waitingKey([...one("a.jpg", "image/jpeg"), ...one("b.jpg", "image/jpeg")])).toBe("radio.waits-file");
  });
});

describe("the radio's text limit", () => {
  it("is 96 bytes of the trimmed text, as the packet carries", () => {
    expect(RADIO_TEXT_BYTES).toBe(96);
    expect(radioBytes("  hi  ")).toBe(2);
    expect(radioBytes("ø")).toBe(2);
  });
});
