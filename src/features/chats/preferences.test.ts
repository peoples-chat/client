// SPDX-License-Identifier: AGPL-3.0-only
// The device's chat choices of m-privacy and m-storage (#1055).
import { beforeEach, describe, expect, it } from "vitest";
import {
  defaultTimerKey,
  defaultTimerSeconds,
  keepMutedArchivedKey,
  keepsMutedArchived,
  setDefaultTimerSeconds,
  setKeepMutedArchived,
} from "./preferences";

beforeEach(() => localStorage.clear());

describe("the default timer for new chats", () => {
  it("is off until one is chosen", () => {
    expect(defaultTimerSeconds()).toBe(0);
  });

  it("is one of the new group's times, kept on the device", () => {
    setDefaultTimerSeconds(7 * 86_400);
    expect(localStorage.getItem(defaultTimerKey)).toBe("604800");
    expect(defaultTimerSeconds()).toBe(7 * 86_400);
    setDefaultTimerSeconds(0);
    expect(localStorage.getItem(defaultTimerKey)).toBeNull();
    expect(defaultTimerSeconds()).toBe(0);
  });

  it("is off for anything else that is stored", () => {
    for (const stored of ["12", "-30", "abc", "1e9"]) {
      localStorage.setItem(defaultTimerKey, stored);
      expect(defaultTimerSeconds()).toBe(0);
    }
    setDefaultTimerSeconds(12);
    expect(localStorage.getItem(defaultTimerKey)).toBeNull();
  });
});

describe("keeping muted chats archived", () => {
  it("is off until it is turned on, and kept on the device", () => {
    expect(keepsMutedArchived()).toBe(false);
    setKeepMutedArchived(true);
    expect(localStorage.getItem(keepMutedArchivedKey)).toBe("true");
    expect(keepsMutedArchived()).toBe(true);
    setKeepMutedArchived(false);
    expect(localStorage.getItem(keepMutedArchivedKey)).toBeNull();
  });
});
