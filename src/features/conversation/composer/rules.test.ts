// SPDX-License-Identifier: AGPL-3.0-only
// What can be written, what a size error is, and messages that were not sent.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CommandError, ComposerClosed } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import type { ConversationState } from "../../../backend/conversation";
import { createFakeBackend, fakePeople } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import type { MessageKey } from "../../../i18n";
import { en } from "../../../i18n/en";
import { toasts } from "../../../ui";
import { createOutgoing } from "../attach/outgoing";
import { createConversationWindow } from "../timeline/conversationWindow";
import { availabilityOf } from "./availability";
import { discardSend, retrySend } from "./failedSend";
import { createComposer } from "./model";
import { maxMessageLength, textOverage } from "./sizeLimit";

const self = fakePeople[0]?.accountIdHex ?? "";
const pass = (milliseconds = 0) => vi.advanceTimersByTimeAsync(milliseconds);

beforeEach(() => void vi.useFakeTimers({ now: new Date("2026-03-02T09:30:00Z") }));
afterEach(() => {
  toasts.dismiss();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function open(title = "Weekend trip") {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  const groupIdHex = seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
  const conversation = createConversationWindow({ backend, scopeId, groupIdHex });
  conversation.start();
  const model = createComposer({ backend, scopeId, groupIdHex });
  model.follow();
  await pass();
  const messages = () => conversation.state().window?.messages ?? [];
  const outgoing = createOutgoing(backend, scopeId, self);
  const place = { backend, scopeId, groupIdHex, outgoing, messages, canSend: () => true };
  return { ...place, place, model, window: conversation.state().window as ConversationState };
}

describe("what can be written", () => {
  test("in a chat, and not yet in one that is opening", async () => {
    const { window } = await open();
    expect(availabilityOf(window)).toEqual({ canSend: true, inactive: null, blocked: null });
    expect(availabilityOf(null)).toMatchObject({ canSend: false, inactive: null, blocked: "composer.getting-ready" });
  });

  test("not in an invitation", async () => {
    expect(availabilityOf((await open("Choir")).window)).toBeNull();
  });

  // Why is the core's (window.rs `composer`); the page says it.
  const cases: [ComposerClosed, MessageKey][] = [
    ["ended", "composer.ended"],
    ["ending", "composer.ending"],
    ["leaving", "composer.leaving"],
    ["rejoinRequired", "errors.rejoin-required"],
    ["left", "composer.left"],
    ["inactive", "composer.inactive"],
  ];
  test.each(cases)("closed: %s", async (reason, text) => {
    const { window } = await open();
    const closed = { ...window, header: { ...window.header, composer: { state: "closed" as const, reason } } };
    expect(availabilityOf(closed)).toEqual({ canSend: false, inactive: text, blocked: null });
  });

  test("getting ready", async () => {
    const { window } = await open();
    const waiting = { ...window, header: { ...window.header, composer: { state: "gettingReady" as const } } };
    expect(availabilityOf(waiting)).toEqual({ canSend: false, inactive: null, blocked: "composer.getting-ready" });
  });
});

test("how much too long a text is, by the core's limit", async () => {
  expect(textOverage("a".repeat(8000))).toBeNull();
  expect(textOverage("a".repeat(8001))).toBe(1);
  // One limit: the core's, which refuses a longer text (`MessageTooLong`).
  const outgoing = readFileSync("core/crates/domain/src/conversation/outgoing.rs", "utf8");
  expect(outgoing).toContain(`pub const MAX_MESSAGE_LENGTH: usize = ${maxMessageLength.toLocaleString("en").replace(",", "_")};`);
  expect(outgoing).toContain(`pub const MAX_MESSAGE_LENGTH_U32: u32 = ${maxMessageLength.toLocaleString("en").replace(",", "_")};`);
  const { messageLengthMaximum } = await createFakeBackend().commands.limits();
  expect(messageLengthMaximum).toBe(maxMessageLength);
});

describe("a message MDK could not deliver", () => {
  async function failed() {
    const opened = await open();
    opened.backend.failNextSend();
    opened.model.setText("Hello");
    opened.model.send(true);
    await pass(1);
    const row = opened.messages().at(-1);
    expect(row?.timeline.delivery).toBe("failed");
    const id = row?.timeline.messageIdHex ?? "";
    /** As the bubble shows it: the core's window says while it is tried again (conversation/messages/retry.rs). */
    const status = () => opened.messages().find(({ timeline }) => timeline.messageIdHex === id)?.timeline.delivery;
    return { ...opened, id, status };
  }

  test("is tried again by the core, which shows it as sending meanwhile and as sent once relays took it", async () => {
    const { place, backend, id, status } = await failed();
    backend.holdRetries(true);
    const retried = retrySend(place, id);
    await pass();
    expect(backend.calls("retryFailedSend").map(([, , message]) => message)).toEqual([id]);
    expect(status()).toBe("sending");
    // Another press and Delete do nothing meanwhile.
    await retrySend(place, id);
    const deleteForMe = vi.fn();
    await discardSend(place, id, deleteForMe);
    expect(backend.calls("discardFailedSend")).toEqual([]);
    expect(deleteForMe).not.toHaveBeenCalled();
    expect(toasts.active()?.title).toBe("This message is still sending. Try again in a moment.");
    toasts.dismiss();
    backend.deliverNextRetry();
    backend.holdRetries(false);
    await pass();
    await retried;
    // Its text was not sent again.
    expect(backend.calls("sendTextWithClientToken")).toEqual([]);
    expect(backend.calls("sendOutgoingText")).toHaveLength(1);
    expect(toasts.active()).toBeNull();
    expect(status()).toBe("sent");
  });

  test("that cannot be delivered says so in the end, and can be tried again", async () => {
    const { place, backend, id, status } = await failed();
    const retried = retrySend(place, id);
    await pass(2500 * 6);
    await retried;
    expect(toasts.active()?.title).toBe("Send failed");
    expect(status()).toBe("failed");
    backend.deliverNextRetry();
    await retrySend(place, id);
    expect(status()).toBe("sent");
  });

  test("says the error the core had last", async () => {
    const { place, backend, id } = await failed();
    const error: CommandError = { code: "AccountWorkerBusy" };
    backend.commands.retryFailedSend = async () => ({ status: "ok", data: { outcome: "failed", error } });
    await retrySend(place, id);
    expect(toasts.active()).toMatchObject({ title: "Send failed", message: en.errors["account-busy"] });
  });

  test("is left alone when the account is no longer the active one", async () => {
    const { place, backend, id } = await failed();
    await unwrap(backend.commands.deactivateAccountScope());
    await retrySend(place, id);
    expect(backend.calls("retryFailedSend")).toHaveLength(1);
    expect(toasts.active()).toBeNull();
  });

  test("waits for the network", async () => {
    const { place, backend, id } = await failed();
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    await retrySend(place, id);
    expect(backend.calls("retryFailedSend")).toEqual([]);
    expect(toasts.active()?.title).toBe("You're offline. Try again once you're connected.");
  });

  test("is discarded, unless it may still go out", async () => {
    const { place, backend, messages, id } = await failed();
    const deleteForMe = vi.fn();
    backend.holdDiscards(true);
    await discardSend(place, id, deleteForMe);
    expect(toasts.active()?.title).toBe("This message is still sending. Try again in a moment.");
    expect(messages().at(-1)?.timeline.messageIdHex).toBe(id);
    backend.holdDiscards(false);
    toasts.dismiss();
    await discardSend(place, id, deleteForMe);
    await pass();
    expect(messages().map(({ timeline }) => timeline.messageIdHex)).not.toContain(id);
    expect(deleteForMe).not.toHaveBeenCalled();
    expect(toasts.active()).toBeNull();
    backend.fail("discardFailedSend", { code: "AccountWorkerBusy" });
    await discardSend(place, id, deleteForMe);
    expect(toasts.active()?.title).toBe("Couldn’t delete message");
    expect(deleteForMe).not.toHaveBeenCalled();
  });

  test("that was delivered meanwhile is deleted for the user, as the Delete asked, without a warning", async () => {
    const { place, messages, id } = await failed();
    // Delivered since: MDK's row is no failed send any more.
    const row = messages().at(-1);
    if (row) Object.assign(row.timeline, { sourceMessageIdHex: id, invalidationStatus: null, delivery: "sent" });
    const deleteForMe = vi.fn();
    await discardSend(place, id, deleteForMe);
    expect(deleteForMe).toHaveBeenCalledWith(id);
    expect(toasts.active()).toBeNull();
  });
});
