// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (openLocationPicker, sendSharedLocation),
// ComposerShareSheets.swift (LocationPickerView) and MessageBubble.swift (sharedLocationBody: no link text, no preview), and
// whitenoise-android/…/share/LocationBubble.kt (the card that opens the maps app)
// Sharing a location in an open conversation, as the app mounts it.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import { type AppContextValue, useApp } from "../../app/context";
import { appScreens } from "../../app/screens";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople, fakePhone } from "../../backend/fake";
import { seedChats } from "../../backend/fake/chats";
import { toasts } from "../../ui";
import { composerOf } from "../conversation/composer/model";

const external = vi.hoisted(() => ({ openMaps: vi.fn(async (_url: string) => true) }));
vi.mock("../../backend/external", async (actual) => ({
  ...(await actual<typeof import("../../backend/external")>()),
  openMaps: external.openMaps,
}));

const self = fakePeople[0]?.accountIdHex ?? "";
const club = seedChats(self).find(({ row }) => row.title === "Book club")?.row.groupIdHex ?? "";
const sent = "https://www.google.com/maps/search/?api=1&query=52.520008%2C13.404954";

let backend: FakeBackend;
let app: AppContextValue;

/** The web view's geolocation, answering as given. */
function geolocation(answer: "found" | "denied" | "unavailable") {
  const getCurrentPosition = vi.fn((ok: PositionCallback, fail?: PositionErrorCallback | null) => {
    if (answer === "found") ok({ coords: { latitude: 52.520008, longitude: 13.404954, accuracy: 20 } } as GeolocationPosition);
    else fail?.({ code: answer === "denied" ? 1 : 2 } as GeolocationPositionError);
  });
  Object.defineProperty(navigator, "geolocation", { value: { getCurrentPosition }, configurable: true });
  return getCurrentPosition;
}

/** A phone's screen, or a computer's. */
function device(touch: boolean) {
  vi.stubGlobal("innerWidth", touch ? 390 : 1280);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: touch && query.includes("pointer: coarse"),
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
}

async function show({ phone, previews = false }: { phone: "ios" | "android" | null; previews?: boolean }) {
  device(phone !== null);
  backend = createFakeBackend({}, { phone: phone === null ? null : fakePhone({ system: phone }) });
  if (previews) await backend.commands.setLinkPreviewsEnabled(true);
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
  act(() => app.navigation.select(club));
  await screen.findByTestId("composer-text");
}

/** The options of + on a phone: its row, then what is behind More. */
async function options(): Promise<string[]> {
  fireEvent.click(await screen.findByTestId("attach-button"));
  const sheet = await screen.findByTestId("attach-sheet");
  const ids = () => [...sheet.querySelectorAll(".attach-option")].map((option) => option.getAttribute("data-testid"));
  const row = ids();
  if (!row.includes("attach-option-more")) return row as string[];
  fireEvent.click(screen.getByTestId("attach-option-more"));
  return [...row, ...ids()] as string[];
}

const textSends = () => backend.calls("sendTextWithClientToken").map(([, , text]) => text);

beforeEach(() => {
  toasts.dismiss();
  external.openMaps.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "geolocation");
});

describe("Location in the attach sheet", () => {
  it("is offered on a phone, behind More", async () => {
    geolocation("found");
    await show({ phone: "ios" });
    expect(await options()).toContain("attach-option-location");
  });

  it("is not offered on a computer, whose web view has no position the app asked for", async () => {
    geolocation("found");
    await show({ phone: null });
    fireEvent.click(await screen.findByTestId("attach-button"));
    expect(await screen.findByRole("menuitem", { name: "Ask everyone something" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Location" })).toBeNull();
  });

  it("is not offered where the web view has no geolocation", async () => {
    await show({ phone: "android" });
    expect(await options()).not.toContain("attach-option-location");
  });
});

describe("sharing the position", () => {
  it("finds it, shows it, and sends White Noise's link only after Send this location, answering the reply", async () => {
    const asked = geolocation("found");
    await show({ phone: "ios" });
    const scopeId = backend.calls("openConversationWindow").find(([, groupIdHex]) => groupIdHex === club)?.[0] ?? "";
    const composer = composerOf({ backend, scopeId, groupIdHex: club });
    fireEvent.change(screen.getByTestId("composer-text"), { target: { value: "half-written" } });
    act(() => composer.setReply(`${club}reply`));

    await options();
    fireEvent.click(screen.getByTestId("attach-option-location"));
    const sheet = await screen.findByRole("dialog", { name: "Share location" });
    expect(await within(sheet).findByTestId("share-location-coordinates")).toHaveProperty("textContent", "52.520008, 13.404954");
    expect(asked).toHaveBeenCalled();
    expect(textSends()).toEqual([]);

    fireEvent.click(within(sheet).getByTestId("share-location-send"));
    await waitFor(() => expect(backend.calls("replyToMessageWithClientToken").map(([, , to, text]) => [to, text])).toEqual([[`${club}reply`, sent]]));
    expect(screen.queryByTestId("share-location")).toBeNull();
    // What was typed stays; the answer is given.
    expect(composer.state().text).toBe("half-written");
    expect(composer.state().replyTo).toBeNull();
  });

  it("sends nothing when closed", async () => {
    geolocation("found");
    await show({ phone: "ios" });
    await options();
    fireEvent.click(screen.getByTestId("attach-option-location"));
    const sheet = await screen.findByTestId("share-location");
    await within(sheet).findByTestId("share-location-coordinates");
    fireEvent.click(within(sheet).getByTestId("sheet-close"));
    expect(screen.queryByTestId("share-location")).toBeNull();
    expect(textSends()).toEqual([]);
  });

  it("says when access was refused or there is no position, and tries again", async () => {
    const asked = geolocation("denied");
    await show({ phone: "android" });
    await options();
    fireEvent.click(screen.getByTestId("attach-option-location"));
    const sheet = await screen.findByTestId("share-location");
    expect(await within(sheet).findByText("Location access is unavailable.")).toBeTruthy();
    expect(within(sheet).queryByTestId("share-location-send")).toBeNull();

    expect(asked).toHaveBeenCalled();
    const again = geolocation("unavailable");
    fireEvent.click(within(sheet).getByTestId("share-location-retry"));
    expect(await within(sheet).findByText("Your current location could not be found.")).toBeTruthy();
    expect(again).toHaveBeenCalled();
    expect(textSends()).toEqual([]);
  });
});

describe("a location in a message", () => {
  async function received(phone: "ios" | "android" | null) {
    geolocation("found");
    await show({ phone });
    await unwrapSend(sent);
    return within(screen.getByTestId("conversation")).findByTestId("location-card");
  }

  async function unwrapSend(text: string) {
    await act(async () => {
      backend.receiveMessage(club, text);
    });
  }

  it("is a card with its coordinates and Open in maps, in place of the link", async () => {
    const card = await received("ios");
    expect(card.textContent).toContain("Location");
    expect(card.textContent).toContain("52.520008, 13.404954");
    expect(card.textContent).toContain("Open in maps");
    expect(within(screen.getByTestId("conversation")).queryByText(sent)).toBeNull();
  });

  it("opens Apple Maps on an iPhone, the maps app on Android, Google Maps on a computer", async () => {
    fireEvent.click(await received("ios"));
    await waitFor(() => expect(external.openMaps).toHaveBeenLastCalledWith("https://maps.apple.com/?ll=52.520008,13.404954&q=52.520008,13.404954"));
    cleanup();
    fireEvent.click(await received("android"));
    await waitFor(() => expect(external.openMaps).toHaveBeenLastCalledWith("geo:52.520008,13.404954?q=52.520008,13.404954"));
    cleanup();
    fireEvent.click(await received(null));
    await waitFor(() => expect(external.openMaps).toHaveBeenLastCalledWith(sent));
  });

  it("says so when no maps app opened", async () => {
    external.openMaps.mockResolvedValueOnce(false);
    fireEvent.click(await received(null));
    expect(await screen.findByText("Couldn’t open maps")).toBeTruthy();
  });

  it("has no link preview, so its link is never fetched; another link still has one", async () => {
    geolocation("found");
    await show({ phone: "ios", previews: true });
    await unwrapSend(sent);
    await within(screen.getByTestId("conversation")).findByTestId("location-card");
    await unwrapSend("https://example.com/");
    await waitFor(() => expect(backend.calls("linkPreview").flatMap(([links]) => links)).toContain("https://example.com/"));
    expect(backend.calls("linkPreview").flatMap(([links]) => links)).not.toContain(sent);
  });
});
