// SPDX-License-Identifier: AGPL-3.0-only
// The one band at the top of the app (#409): the first that holds of no internet with a radio on, no internet, and the
// runtime starting again.
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackendProvider } from "../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../backend/fake";
import { App } from "./App";
import { bandOf } from "./connectivity";
import type { Account } from "./session";

const [ava] = fakePeople;
if (!ava) throw new Error("the fake knows nobody");
const self: Account = { accountRef: ava.accountIdHex, accountIdHex: ava.accountIdHex, displayName: "Ava", signedOut: false };

let backend: FakeBackend;

function show() {
  backend = createFakeBackend();
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App accounts={{ load: async () => [self] }} />
      </BackendProvider>
    </StrictMode>,
  );
}

const bands = () => ["radio-banner", "offline-band", "connecting-band"].filter((id) => screen.queryByTestId(id));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("which band", () => {
  it("is the first that holds, in the order radio, offline, connecting", () => {
    expect(bandOf({ offline: true, radio: true, connecting: true })).toBe("radio");
    expect(bandOf({ offline: true, radio: false, connecting: true })).toBe("offline");
    expect(bandOf({ offline: false, radio: true, connecting: true })).toBe("connecting");
    expect(bandOf({ offline: false, radio: false, connecting: true })).toBe("connecting");
    // A radio without the internet gone is no band.
    expect(bandOf({ offline: false, radio: true, connecting: false })).toBeNull();
    expect(bandOf({ offline: false, radio: false, connecting: false })).toBeNull();
  });
});

describe("the band in the app", () => {
  it("says Connecting… while the runtime starts again, as a chat's header does, and goes when it runs", async () => {
    show();
    await screen.findByTestId("shell");
    expect(bands()).toEqual([]);
    act(() => backend.setRuntimePhase("starting"));
    expect((await screen.findByTestId("connecting-band")).textContent).toBe("Connecting…");
    act(() => backend.setRuntimePhase("running"));
    await waitFor(() => expect(bands()).toEqual([]));
  });

  it("is only one: no internet comes before Connecting…, which returns when the internet does", async () => {
    show();
    await screen.findByTestId("shell");
    act(() => backend.setRuntimePhase("starting"));
    await screen.findByTestId("connecting-band");
    vi.useFakeTimers();
    await act(async () => {
      await backend.commands.networkChanged(false);
      vi.advanceTimersByTime(3000);
    });
    expect(bands()).toEqual(["offline-band"]);
    expect(screen.getByTestId("offline-band").textContent).toBe("Waiting for internet connection");
    await act(() => backend.commands.networkChanged(true));
    expect(bands()).toEqual(["connecting-band"]);
  });

  // The radio's band is told once, over the chat list (UI spec U23, #427); it still comes before the other two.
  it("is only the radio's, over the chat list, while the internet is down, a radio on and the runtime starting", async () => {
    show();
    await screen.findByTestId("shell");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await act(async () => {
      await backend.commands.networkChanged(false);
      vi.advanceTimersByTime(3000);
    });
    await waitFor(() => expect(bands()).toEqual(["offline-band"]));
    act(() => backend.radio.pairNow());
    await waitFor(() => expect(bands()).toEqual(["radio-banner"]));
    act(() => backend.setRuntimePhase("starting"));
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(bands()).toEqual(["radio-banner"]);
    expect(screen.getByTestId("chats").contains(screen.getByTestId("radio-banner"))).toBe(true);
    await act(() => backend.commands.networkChanged(true));
    await waitFor(() => expect(bands()).toEqual(["connecting-band"]));
  });
});
