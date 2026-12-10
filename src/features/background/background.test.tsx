// SPDX-License-Identifier: AGPL-3.0-only
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { BackgroundErrorCode } from "../../backend/backend";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, fakePeople, fakePhone } from "../../backend/fake";
import { toasts } from "../../ui";
import { backgroundErrorCode, backgroundErrorToast } from "./background";
import { KeepConnectedRow } from "./KeepConnectedRow";

const account = fakePeople[0]!.accountIdHex;

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
});

describe("background connection errors", () => {
  it.each<[BackgroundErrorCode, string, string | undefined]>([
    ["noActiveAccount", "No active profile", undefined],
    ["notificationPermissionNeeded", "Notification permission needed", undefined],
    ["notificationsNotEnabled", "Couldn't enable notifications", undefined],
    ["foregroundServiceBlocked", "Couldn't keep connected", "Android blocked the foreground service start."],
    ["backgroundUnavailable", "Only Android keeps a connection in the background.", undefined],
  ])("%s has White Noise's words", (code, title, message) => {
    expect(backgroundErrorToast({ code })).toEqual(message ? { title, message } : { title });
    expect(backgroundErrorCode({ code })).toBe(code);
  });

  it("are the general ones for anything else", () => {
    expect(backgroundErrorCode({ code: "RuntimeBusy" })).toBeNull();
    expect(backgroundErrorToast({ code: "RuntimeBusy" }).message).toBeUndefined();
  });
});

function show(system: "android" | "ios" | null, accountRef: string | null = account) {
  const backend = createFakeBackend({}, { phone: system ? fakePhone({ system }) : null });
  render(
    <BackendProvider backend={backend}>
      <KeepConnectedRow accountRef={accountRef} />
    </BackendProvider>,
  );
  return backend;
}

describe("the switch", () => {
  it("is on at first on Android, as in White Noise", async () => {
    show("android");
    expect((await screen.findByTestId("keep-connected")).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Keep connected in the background")).toBeTruthy();
  });

  it.each(["ios", null] as const)("is not there on %s", async (system) => {
    const backend = show(system);
    await waitFor(() => expect(backend.calls("backgroundConnection")).toHaveLength(1));
    expect(screen.queryByTestId("keep-connected")).toBeNull();
  });

  it("turns it off and on for the active account, and says so", async () => {
    const backend = show("android");
    const row = await screen.findByTestId("keep-connected");
    fireEvent.click(row);
    await waitFor(() => expect(row.getAttribute("aria-checked")).toBe("false"));
    expect(backend.calls("setBackgroundConnectionEnabled")).toEqual([[account, false]]);
    expect(toasts.active()?.title).toBe("Background connection disabled");
    fireEvent.click(row);
    await waitFor(() => expect(row.getAttribute("aria-checked")).toBe("true"));
    expect(toasts.active()?.title).toBe("Background connection enabled");
  });

  it("without an account says so and stays as it was", async () => {
    show("android", null);
    const row = await screen.findByTestId("keep-connected");
    fireEvent.click(row);
    await waitFor(() => expect(toasts.active()?.title).toBe("No active profile"));
    expect(toasts.active()?.style).toBe("error");
    expect(row.getAttribute("aria-checked")).toBe("true");
  });

  it("follows a refused service: off, with the reason", async () => {
    const backend = show("android");
    const row = await screen.findByTestId("keep-connected");
    // The back end turned it off as the event says.
    await act(async () => {
      await backend.commands.setBackgroundConnectionEnabled(account, false);
      backend.emit("backgroundConnectionChanged", { stop: "startRejected" });
    });
    await waitFor(() => expect(row.getAttribute("aria-checked")).toBe("false"));
    expect(toasts.active()).toMatchObject({
      style: "error",
      title: "Couldn't keep connected",
      message: "Android blocked the foreground service start.",
    });
  });

  it("follows a runtime that would not start: off, and nothing is said", async () => {
    const backend = show("android");
    const row = await screen.findByTestId("keep-connected");
    await act(async () => {
      await backend.commands.setBackgroundConnectionEnabled(account, false);
      backend.emit("backgroundConnectionChanged", { stop: "exhausted" });
    });
    await waitFor(() => expect(row.getAttribute("aria-checked")).toBe("false"));
    expect(toasts.active()).toBeNull();
  });
});
