// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerBar.swift (selectAttachmentOption)
// The phone's drawer of + as the redrawn m-attach and m-attach-more draw it (#1006): one row of four, the rest behind More.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend } from "../../../backend/fake";
import { AttachButton } from "./AttachButton";
import type { AttachmentOption } from "./options";

afterEach(cleanup);

const focused = (testId: string) => expect(document.activeElement).toBe(screen.getByTestId(testId));

function drawerWith(options: readonly AttachmentOption[]) {
  const onOption = vi.fn();
  render(
    <BackendProvider backend={createFakeBackend()}>
      <AttachButton options={options} mediaEnabled onFiles={() => {}} onOption={onOption} />
    </BackendProvider>,
  );
  act(() => fireEvent.click(screen.getByTestId("attach-button")));
  const names = () => [...screen.getByTestId("attach-sheet").querySelectorAll(".attach-option")].map((option) => option.textContent);
  return { onOption, names };
}

describe("the drawer of +", () => {
  test("is Photos and videos, Camera, File, Poll and More; More opens Location and Contact, with Back and no Close", () => {
    const { onOption, names } = drawerWith(["photosAndVideos", "camera", "files", "poll", "location", "contact"]);
    const sheet = screen.getByRole("dialog", { name: "Send something" });
    expect(names()).toEqual(["Photos and videos", "Camera", "File", "Ask everyone something", "More"]);
    focused("attach-option-photosAndVideos");

    act(() => fireEvent.click(screen.getByTestId("attach-option-more")));
    expect(screen.getByRole("dialog", { name: "More" })).toBe(sheet);
    expect(names()).toEqual(["Location", "Contact"]);
    focused("attach-option-location");
    expect(within(sheet).queryByTestId("sheet-close")).toBeNull();

    // Back is to the row, with More in focus.
    act(() => fireEvent.click(within(sheet).getByTestId("sheet-back")));
    expect(names()).toEqual(["Photos and videos", "Camera", "File", "Ask everyone something", "More"]);
    focused("attach-option-more");

    // An option behind More is its feature's, and the drawer goes.
    act(() => fireEvent.click(screen.getByTestId("attach-option-more")));
    act(() => fireEvent.click(screen.getByTestId("attach-option-location")));
    expect(onOption).toHaveBeenCalledWith("location");
    expect(screen.queryByTestId("attach-sheet")).toBeNull();
  });

  test("shows everything in one row, without More, when it fits (5.2.30)", () => {
    const { onOption, names } = drawerWith(["photosAndVideos", "camera", "files", "poll"]);
    expect(names()).toEqual(["Photos and videos", "Camera", "File", "Ask everyone something"]);
    expect(screen.queryByTestId("attach-option-more")).toBeNull();
    act(() => fireEvent.click(screen.getByTestId("attach-option-poll")));
    expect(onOption).toHaveBeenCalledWith("poll");
  });

  test("Escape on More's page steps back to the row", () => {
    const { names } = drawerWith(["photosAndVideos", "files", "poll", "location", "contact"]);
    expect(names()).toEqual(["Photos and videos", "File", "Ask everyone something", "More"]);
    act(() => fireEvent.click(screen.getByTestId("attach-option-more")));
    act(() => fireEvent.keyDown(document, { key: "Escape" }));
    expect(names()).toEqual(["Photos and videos", "File", "Ask everyone something", "More"]);
  });
});
