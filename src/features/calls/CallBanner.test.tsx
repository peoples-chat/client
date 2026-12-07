// SPDX-License-Identifier: AGPL-3.0-only
// "Call in progress … Join" (#1013, boards 1.5.7 and 2.1.3) over the fake back end: who is talking, Join, a call that is
// full, and a call elsewhere, which shows nothing.
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../backend/fake";
import { toasts } from "../../ui";
import { CallBanner } from "./CallBanner";

/** The fake's first chat is the group "Weekend trip"; its second the direct chat with Ana. */
const GROUP = (1).toString(16).padStart(32, "0");
const DIRECT = (2).toString(16).padStart(32, "0");

afterEach(cleanup);

async function opened() {
  const backend = createFakeBackend();
  const result = await backend.commands.activateAccountScope(fakePeople[0]?.accountIdHex ?? "");
  if (result.status !== "ok") throw new Error("no scope");
  return { backend, scopeId: result.data.scopeId };
}

function show(backend: FakeBackend, scopeId: string, groupIdHex = GROUP) {
  return render(
    <BackendProvider backend={backend}>
      <CallBanner scopeId={scopeId} groupIdHex={groupIdHex} />
    </BackendProvider>,
  );
}

const who = () => screen.getByTestId("call-banner-who").textContent;
const join = () => screen.getByTestId("call-banner-join") as HTMLButtonElement;

describe("the call banner of a group chat", () => {
  it("says who is talking, by first name, and joins the call", async () => {
    const { backend, scopeId } = await opened();
    show(backend, scopeId);
    const callId = backend.calling.play("group-joinable") ?? "";
    const banner = await screen.findByTestId("call-banner");
    expect(banner.getAttribute("aria-label")).toBe("Call in progress");
    expect(banner.textContent).toContain("Call in progress");
    // The profiles of Bo Marsh and Cleo Hart, as m-group-chat's "Astrid and Mor are talking".
    await waitFor(() => expect(who()).toBe("Bo and Cleo are talking"));
    expect(join().textContent).toBe("Join");
    expect(join().disabled).toBe(false);
    await act(async () => join().click());
    expect(backend.calls("acceptCall")).toEqual([[scopeId, callId]]);
    // In the call now: the banner gives way to the call's screen.
    await waitFor(() => expect(screen.queryByTestId("call-banner")).toBeNull());
  });

  it("says one person is talking", async () => {
    const { backend, scopeId } = await opened();
    show(backend, scopeId);
    const callId = backend.calling.play("group-joinable") ?? "";
    await screen.findByTestId("call-banner");
    act(() => backend.calling.leave(callId, fakePeople[2]?.accountIdHex ?? ""));
    await waitFor(() => expect(who()).toBe("Bo is talking"));
  });

  it("says plainly that a call of four is full, and offers no Join", async () => {
    const { backend, scopeId } = await opened();
    show(backend, scopeId);
    backend.calling.play("group-full");
    const banner = await screen.findByTestId("call-banner");
    expect(banner.getAttribute("data-full")).toBe("true");
    expect(who()).toBe("The call is full");
    expect(join().disabled).toBe(true);
  });

  it("is not shown for a call in another chat", async () => {
    const { backend, scopeId } = await opened();
    show(backend, scopeId, DIRECT);
    backend.calling.play("group-joinable");
    await act(async () => {});
    expect(screen.queryByTestId("call-banner")).toBeNull();
  });

  it("says why joining was refused", async () => {
    const { backend, scopeId } = await opened();
    show(backend, scopeId);
    backend.calling.play("group-joinable");
    await screen.findByTestId("call-banner");
    backend.fail("acceptCall", { code: "Call", problem: "full" });
    await act(async () => join().click());
    await waitFor(() => expect(toasts.active()?.title).toBe("This call is full. Up to four people can be in a call."));
    act(() => toasts.dismiss());
  });
});
