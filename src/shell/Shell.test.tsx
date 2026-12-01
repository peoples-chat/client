// SPDX-License-Identifier: AGPL-3.0-only
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BackendProvider } from "../backend/context";
import { createFakeBackend } from "../backend/fake";
import { Shell } from "./Shell";

afterEach(cleanup);

function show(backend = createFakeBackend()) {
  render(
    <BackendProvider backend={backend}>
      <Shell />
    </BackendProvider>,
  );
}

describe("Shell", () => {
  it("starts on the chats, with empty panes", () => {
    show();
    expect(screen.getByRole("heading", { name: "Chats" })).toBeTruthy();
    expect(screen.getByText("No chats yet")).toBeTruthy();
    expect(screen.getByText("No chat selected")).toBeTruthy();
  });

  it("moves between the sections and marks the current one", () => {
    show();
    fireEvent.click(screen.getByTestId("tab-calls"));
    expect(screen.getByRole("heading", { name: "Calls" })).toBeTruthy();
    expect(screen.getByTestId("rail-calls").getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("rail-chats").getAttribute("aria-current")).toBeNull();
  });

  it("shows the versions the back end reports in the settings", async () => {
    show(createFakeBackend({ appInfo: async () => ({ version: "1.2.3", mdkVersion: "4.5.6", mdkCommit: "abc" }) }));
    fireEvent.click(screen.getByTestId("open-settings"));
    expect((await screen.findByTestId("version")).textContent).toBe("Version 1.2.3, MDK 4.5.6");
    fireEvent.click(screen.getByTestId("back"));
    expect(screen.getByRole("heading", { name: "Chats" })).toBeTruthy();
  });

  it("says when the versions are loading or failed, and tries again", async () => {
    const backend = createFakeBackend();
    const gate = backend.hold("appInfo");
    backend.refuse("appInfo");
    show(backend);
    fireEvent.click(screen.getByTestId("open-settings"));
    expect(screen.getByRole("status").textContent).toBe("Loading…");
    gate.release();
    expect((await screen.findByRole("alert")).textContent).toBe("Something went wrong. Please try again.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect((await screen.findByTestId("version")).textContent).toBe("Version 0.1.0, MDK 0.19.0");
  });
});
