// SPDX-License-Identifier: AGPL-3.0-only
// What another app shared, in the app over the fake back end: a newer share replaces an older one, whose copies are released
// once, also under StrictMode (the Fable review of 2026-12-02, F14).
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../../app/App";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, fakePhone } from "../../backend/fake";
import { fakeShare } from "../../backend/fake/areas/share";
import { toasts } from "../../ui";
import { SignUpProvider } from "../onboarding/context";
import { createFakeIdentityService } from "../onboarding/fakeService";
import { createSignUp } from "../onboarding/signUp";
import { backendAccounts } from "../settings/account/rules";

const file = (handle: string) => ({ handle, fileName: `${handle}.jpg`, mediaType: "image/jpeg", byteCount: 1000 });

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
  localStorage.clear();
});

describe("a share from another app", () => {
  it("releases the older share's copies once when a newer one comes, under StrictMode", async () => {
    const share = fakeShare({ incoming: { text: null, files: [file("first-1"), file("first-2")], failed: 0 } });
    const backend = createFakeBackend({}, { phone: fakePhone({ share }) });
    render(
      <StrictMode>
        <BackendProvider backend={backend}>
          <SignUpProvider signUp={createSignUp({ service: createFakeIdentityService() })}>
            <App accounts={backendAccounts(backend)} />
          </SignUpProvider>
        </BackendProvider>
      </StrictMode>,
    );
    await screen.findByTestId("share-to");
    expect(backend.calls("releasePickedMedia")).toEqual([]);

    share.incoming = { text: null, files: [file("second-1")], failed: 0 };
    act(() => backend.emit("shareReceived", {}));
    await waitFor(() => expect(share.released).toEqual(["first-1", "first-2"]));
    // Each copy is asked to go once: an updater that StrictMode runs twice would ask twice.
    expect(backend.calls("releasePickedMedia")).toEqual([["first-1"], ["first-2"]]);
    expect(screen.getByTestId("share-to")).toBeTruthy();
  });
});
