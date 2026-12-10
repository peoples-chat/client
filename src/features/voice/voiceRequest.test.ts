// SPDX-License-Identifier: AGPL-3.0-only
// "Voice message" of a call that failed (UI spec U27): the request the chat's composer takes once.
import { afterEach, describe, expect, it, vi } from "vitest";
import { isVoiceRequested, requestVoiceMessage, subscribeVoiceRequest, takeVoiceRequest } from "./voiceRequest";

afterEach(() => {
  takeVoiceRequest("scope", "aa");
  takeVoiceRequest("scope", "bb");
});

describe("voice requests", () => {
  it("is for one chat of one account, and is taken once", () => {
    requestVoiceMessage("scope", "aa");
    expect(isVoiceRequested("scope", "aa")).toBe(true);
    expect(isVoiceRequested("scope", "bb")).toBe(false);
    expect(isVoiceRequested("other", "aa")).toBe(false);
    expect(takeVoiceRequest("scope", "bb")).toBe(false);
    expect(takeVoiceRequest("scope", "aa")).toBe(true);
    expect(takeVoiceRequest("scope", "aa")).toBe(false);
    expect(isVoiceRequested("scope", "aa")).toBe(false);
  });

  it("a later request takes the place of an earlier one", () => {
    requestVoiceMessage("scope", "aa");
    requestVoiceMessage("scope", "bb");
    expect(isVoiceRequested("scope", "aa")).toBe(false);
    expect(takeVoiceRequest("scope", "bb")).toBe(true);
  });

  it("tells the listeners when a request comes and when it is taken", () => {
    const listener = vi.fn();
    const stop = subscribeVoiceRequest(listener);
    requestVoiceMessage("scope", "aa");
    takeVoiceRequest("scope", "aa");
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    requestVoiceMessage("scope", "aa");
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("a chat without a group id takes nothing", () => {
    requestVoiceMessage("scope", "aa");
    expect(takeVoiceRequest("scope", undefined)).toBe(false);
  });
});
