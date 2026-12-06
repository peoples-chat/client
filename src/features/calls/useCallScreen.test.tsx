// SPDX-License-Identifier: AGPL-3.0-only
// Sharing the screen in a call (#1068) over the fake back end: only a computer can, the picker lists screens then
// windows, macOS's refusal says how to allow it, and what is shared follows the back end's call list.
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, FAKE_ANSWER_MS, FAKE_CONNECT_MS, type FakeBackend, fakePeople, fakePhone } from "../../backend/fake";
import { fakeScreenSources } from "../../backend/fake/areas/calls";
import { t } from "../../i18n";
import { sourceLabel } from "./ScreenPicker";
import { useCall } from "./useCall";
import { useCallScreen } from "./useCallScreen";

beforeEach(() => vi.useFakeTimers());

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

async function scope(backend: FakeBackend) {
  const opened = await backend.commands.activateAccountScope(fakePeople[0]?.accountIdHex ?? "");
  if (opened.status !== "ok") throw new Error("no scope");
  return opened.data.scopeId;
}

function render(backend: FakeBackend, scopeId: string) {
  const wrapper = ({ children }: { children: ReactNode }) => <BackendProvider backend={backend}>{children}</BackendProvider>;
  return renderHook(
    () => {
      const call = useCall(scopeId);
      return { call, screen: useCallScreen(scopeId, call.machine, call.screen) };
    },
    { wrapper },
  );
}

/** A voice call to Astrid, answered and connected. */
async function connected(backend: FakeBackend) {
  const callId = backend.calling.play("answered") ?? "";
  await settle(FAKE_ANSWER_MS + FAKE_CONNECT_MS);
  return callId;
}

describe("sharing the screen", () => {
  it("is offered on a computer, not on a phone", async () => {
    const computer = createFakeBackend();
    const { result } = render(computer, await scope(computer));
    await settle();
    expect(result.current.screen.available).toBe(true);
    cleanup();

    const phone = createFakeBackend({}, { phone: fakePhone() });
    const onPhone = render(phone, await scope(phone));
    await settle();
    expect(onPhone.result.current.screen.available).toBe(false);
  });

  it("lists the screens and windows, shares the chosen one in place of the camera, and stops", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    const callId = await connected(backend);
    expect(result.current.call.machine.phase).toBe("connected");
    expect(result.current.screen.picker.status).toBe("closed");

    act(() => result.current.screen.choose());
    expect(result.current.screen.picker.status).toBe("loading");
    await settle();
    expect(result.current.screen.picker).toEqual({ status: "ready", sources: fakeScreenSources });

    const window = fakeScreenSources[2];
    if (!window) throw new Error("no window");
    await act(() => result.current.screen.share(window));
    await settle();
    expect(backend.calls("shareCallScreen")).toEqual([[scopeId, callId, window.id]]);
    expect(result.current.screen.picker.status).toBe("closed");
    expect(result.current.screen.sharing).toEqual({ callId, source: window });
    expect(backend.calling.sharedScreen()).toEqual({ callId, source: window });

    await act(() => result.current.screen.stop());
    await settle();
    expect(backend.calls("stopCallScreen")).toEqual([[scopeId, callId]]);
    expect(result.current.screen.sharing).toBeNull();
    expect(backend.calling.sharedScreen()).toBeNull();
  });

  it("says how to allow screen recording when macOS refuses, and opens System Settings", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    await connected(backend);
    backend.calling.screen({ access: false });

    act(() => result.current.screen.choose());
    await settle();
    expect(result.current.screen.picker).toEqual({ status: "noAccess" });
    act(() => result.current.screen.openSettings());
    expect(backend.calls("openScreenAccessSettings")).toHaveLength(1);

    // Allowed, the picker reads again.
    backend.calling.screen({ access: true });
    act(() => result.current.screen.choose());
    await settle();
    expect(result.current.screen.picker.status).toBe("ready");
  });

  it("says why when what was chosen is gone", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    await connected(backend);
    act(() => result.current.screen.choose());
    await settle();
    backend.calling.screen({ sources: [] });
    await act(() => result.current.screen.share({ id: "102", kind: "window", title: "Photos" }));
    const picker = result.current.screen.picker;
    expect(picker.status).toBe("failed");
    expect(picker.status === "failed" && picker.error).toBeTruthy();
    expect(result.current.screen.sharing).toBeNull();
  });

  it("stops by itself when the window goes away, and with the call", async () => {
    const backend = createFakeBackend();
    const scopeId = await scope(backend);
    const { result } = render(backend, scopeId);
    const callId = await connected(backend);
    const [entire] = fakeScreenSources;
    if (!entire) throw new Error("no screen");
    await act(() => result.current.screen.share(entire));
    await settle();
    expect(result.current.screen.sharing?.callId).toBe(callId);

    act(() => backend.calling.endScreenShare());
    await settle();
    expect(result.current.screen.sharing).toBeNull();

    await act(() => result.current.screen.share(entire));
    await settle();
    act(() => result.current.screen.choose());
    await settle();
    act(() => backend.calling.hangUp(callId));
    await settle();
    expect(result.current.screen.sharing).toBeNull();
    expect(result.current.screen.picker.status).toBe("closed");
    expect(backend.calling.sharedScreen()).toBeNull();
  });
});

describe("the names of what can be shared", () => {
  const screen = (id: string) => ({ id, kind: "screen" as const, title: "" });

  it("are a window's title, Entire screen for the one screen, and numbers for several", () => {
    expect(sourceLabel({ id: "9", kind: "window", title: "Photos" }, fakeScreenSources, t)).toBe("Photos");
    expect(sourceLabel(screen("0"), fakeScreenSources, t)).toBe("Entire screen");
    const two = [screen("1"), screen("2")];
    expect(sourceLabel(screen("2"), two, t)).toBe("Screen 2");
    expect(sourceLabel(screen("1"), two, t)).toBe("Screen 1");
  });
});
