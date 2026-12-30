// SPDX-License-Identifier: AGPL-3.0-only
// The device's chat choices of m-privacy and m-storage (#1055). The core keeps them, and has the tests of what it
// takes and refuses (core/crates/domain/src/session/settings.rs).
import { beforeEach, describe, expect, it } from "vitest";
import { forgetDeviceSettings } from "../../backend/deviceSettings";
import { defaultTimerSeconds, keepsMutedArchived, setDefaultTimerSeconds, setKeepMutedArchived } from "./preferences";

beforeEach(() => forgetDeviceSettings());

describe("the default timer for new chats", () => {
  it("is off until one is chosen", () => {
    expect(defaultTimerSeconds()).toBe(0);
  });

  it("is one of the new group's times", () => {
    setDefaultTimerSeconds(7 * 86_400);
    expect(defaultTimerSeconds()).toBe(7 * 86_400);
    setDefaultTimerSeconds(0);
    expect(defaultTimerSeconds()).toBe(0);
  });

  it("is off for anything else", () => {
    setDefaultTimerSeconds(7 * 86_400);
    setDefaultTimerSeconds(12);
    expect(defaultTimerSeconds()).toBe(0);
  });
});

describe("keeping muted chats archived", () => {
  it("is off until it is turned on", () => {
    expect(keepsMutedArchived()).toBe(false);
    setKeepMutedArchived(true);
    expect(keepsMutedArchived()).toBe(true);
    setKeepMutedArchived(false);
    expect(keepsMutedArchived()).toBe(false);
  });
});
