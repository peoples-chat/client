// SPDX-License-Identifier: AGPL-3.0-only
// A screen that throws while rendering: the part that failed says so, and the rest of the app stays (#951).
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackendProvider } from "../backend/context";
import { createFakeBackend } from "../backend/fake";
import { DetailsHeader, PaneHeader } from "../shell/headers";
import { toasts } from "../ui";
import { App } from "./App";
import { type AppContextValue, useApp } from "./context";
import { appScreens, type Screens } from "./screens";
import type { Account } from "./session";

let app: AppContextValue;

const broken = new Set<string>();
function failing(part: string) {
  if (broken.has(part)) throw new TypeError(`${part}: a secret`);
}

const screens: Screens = {
  sections: {
    ...appScreens.sections,
    chats: {
      List: function List() {
        app = useApp();
        failing("list");
        return (
          <button type="button" onClick={() => app.navigation.select("Astrid")}>
            Astrid
          </button>
        );
      },
      Pane: function Pane({ id }) {
        failing(`pane ${id}`);
        return (
          <PaneHeader
            actions={
              <button type="button" onClick={() => app.navigation.setDetails(true)}>
                Info
              </button>
            }
          >
            <h2>{id}</h2>
          </PaneHeader>
        );
      },
      Details: function Details() {
        failing("details");
        return <DetailsHeader title="Chat details" />;
      },
    },
  },
};

const emil: Account = { accountRef: "emil", accountIdHex: "aa", displayName: "Emil Dahl", signedOut: false };
const reload = vi.fn();
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

async function start(width: number) {
  window.innerWidth = width;
  render(
    <StrictMode>
      <BackendProvider backend={createFakeBackend()}>
        <App screens={screens} accounts={{ load: async () => [emil] }} reload={reload} />
      </BackendProvider>
    </StrictMode>,
  );
  await screen.findByTestId("shell");
}

beforeEach(() => {
  localStorage.clear();
  broken.clear();
  reload.mockClear();
  // React and jsdom print what was thrown.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
  vi.restoreAllMocks();
});

describe("a pane that throws while rendering", () => {
  it("says so beside the list, and is tried again", async () => {
    await start(1280);
    broken.add("pane Astrid");
    press("Astrid");
    const failed = screen.getByTestId("pane-failed");
    expect(failed.getAttribute("role")).toBe("alert");
    expect(failed.textContent).toContain("Something went wrong");
    expect(failed.textContent).toContain("This part of the app couldn’t be shown.");
    expect(document.body.textContent).not.toContain("secret");
    expect(screen.getByTestId("main").contains(failed)).toBe(true);
    expect(screen.queryByTestId("back")).toBeNull();
    // The rest is there.
    expect(screen.getByTestId("rail")).toBeTruthy();
    expect(screen.getByTestId("list").hidden).toBe(false);
    expect(screen.getByRole("button", { name: "Astrid" })).toBeTruthy();
    expect(screen.queryByTestId("app-crashed")).toBeNull();

    // It still throws.
    fireEvent.click(within(failed).getByTestId("retry"));
    expect(screen.getByTestId("pane-failed")).toBeTruthy();
    broken.clear();
    fireEvent.click(within(screen.getByTestId("pane-failed")).getByTestId("retry"));
    expect(screen.queryByTestId("pane-failed")).toBeNull();
    expect(screen.getByRole("heading", { name: "Astrid" })).toBeTruthy();
  });

  it("does not keep another chat or another section from opening", async () => {
    await start(1280);
    broken.add("pane Astrid");
    press("Astrid");
    expect(screen.getByTestId("pane-failed")).toBeTruthy();
    act(() => app.navigation.select("Jonas"));
    expect(screen.queryByTestId("pane-failed")).toBeNull();
    expect(screen.getByRole("heading", { name: "Jonas" })).toBeTruthy();
    press("Astrid");
    expect(screen.getByTestId("pane-failed")).toBeTruthy();
    fireEvent.click(screen.getByTestId("rail-settings"));
    expect(screen.queryByTestId("pane-failed")).toBeNull();
    expect(screen.getByTestId("shell").dataset.section).toBe("settings");
  });

  it("has the way back on a phone", async () => {
    await start(390);
    broken.add("pane Astrid");
    press("Astrid");
    expect(screen.getByTestId("pane-failed")).toBeTruthy();
    expect(screen.getByTestId("list").hidden).toBe(true);
    fireEvent.click(screen.getByTestId("back"));
    expect(screen.getByTestId("list").hidden).toBe(false);
    expect(screen.queryByTestId("pane-failed")).toBeNull();
    expect(screen.getByTestId("tabs")).toBeTruthy();
  });
});

describe("details that throw while rendering", () => {
  it("say so beside the chat, and are closed or tried again", async () => {
    await start(1280);
    press("Astrid");
    broken.add("details");
    press("Info");
    const failed = screen.getByTestId("details-failed");
    expect(screen.getByTestId("details").contains(failed)).toBe(true);
    expect(failed.getAttribute("role")).toBe("alert");
    expect(failed.textContent).toContain("Something went wrong");
    expect(document.body.textContent).not.toContain("secret");
    // The chat and the list are still there.
    expect(screen.getByRole("heading", { name: "Astrid" })).toBeTruthy();
    expect(screen.getByTestId("list").hidden).toBe(false);
    expect(screen.queryByTestId("pane-failed")).toBeNull();
    expect(screen.queryByTestId("app-crashed")).toBeNull();

    fireEvent.click(screen.getByTestId("details-close"));
    expect(screen.queryByTestId("details")).toBeNull();
    press("Info");
    broken.clear();
    fireEvent.click(within(screen.getByTestId("details-failed")).getByTestId("retry"));
    expect(screen.queryByTestId("details-failed")).toBeNull();
    expect(screen.getByRole("heading", { name: "Chat details" })).toBeTruthy();
  });

  it("have the way back on a phone", async () => {
    await start(390);
    press("Astrid");
    broken.add("details");
    press("Info");
    expect(screen.getByTestId("details-failed")).toBeTruthy();
    fireEvent.click(screen.getByTestId("details-back"));
    expect(screen.queryByTestId("details")).toBeNull();
    expect(screen.getByRole("heading", { name: "Astrid" })).toBeTruthy();
  });
});

describe("anything else that throws while rendering", () => {
  it("is not a blank window: the app says so and offers a reload", async () => {
    await start(1280);
    broken.add("list");
    act(() => app.navigation.select("Astrid"));
    const failed = screen.getByTestId("app-crashed");
    expect(failed.getAttribute("role")).toBe("alert");
    expect(failed.textContent).toContain("Something went wrong");
    expect(failed.textContent).toContain("The app ran into a problem. Reload it to continue.");
    expect(document.body.textContent).not.toContain("secret");
    expect(screen.queryByTestId("shell")).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(within(failed).getByRole("button", { name: "Reload" }));
    expect(reload).toHaveBeenCalledOnce();
  });
});
