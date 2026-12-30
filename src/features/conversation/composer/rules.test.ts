// SPDX-License-Identifier: AGPL-3.0-only
// What can be written, what a size error is, and messages that were not sent.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CommandError, ComposerClosed } from "../../../backend/backend";
import { BackendError, unwrap } from "../../../backend/call";
import type { ConversationState } from "../../../backend/conversation";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import type { MessageKey } from "../../../i18n";
import { en } from "../../../i18n/en";
import { toasts } from "../../../ui";
import { createOutgoing } from "../attach/outgoing";
import { createConversationWindow } from "../timeline/conversationWindow";
import { availabilityOf } from "./availability";
import { deliveryAttempts, deliveryDelay, discardSend, retrySend } from "./failedSend";
import { createComposer } from "./model";
import { withDeliveries } from "./optimistic";
import { isSizeRejection, textOverage } from "./sizeLimit";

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
  await pass();
  const messages = () => conversation.state().window?.messages ?? [];
  const outgoing = createOutgoing(backend, scopeId, self);
  const place = { backend, scopeId, groupIdHex, model, outgoing, messages, canSend: () => true };
  return { ...place, place, window: conversation.state().window as ConversationState };
}

describe("what can be written", () => {
  test("in a chat, and not yet in one that is opening", async () => {
    const { window } = await open();
    expect(availabilityOf(window)).toEqual({ canSend: true, inactive: null, blocked: null });
    expect(availabilityOf(null)).toMatchObject({ canSend: false, inactive: null, blocked: "composer.getting-ready" });
    expect(availabilityOf(window, false)).toMatchObject({ canSend: false, inactive: "composer.waiting-for-pending" });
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
    expect(availabilityOf(closed, false)).toEqual({ canSend: false, inactive: text, blocked: null });
  });

  test("getting ready", async () => {
    const { window } = await open();
    const waiting = { ...window, header: { ...window.header, composer: { state: "gettingReady" as const } } };
    expect(availabilityOf(waiting)).toEqual({ canSend: false, inactive: null, blocked: "composer.getting-ready" });
    expect(availabilityOf(waiting, false)).toMatchObject({ inactive: "composer.waiting-for-pending" });
  });
});

test("size errors", () => {
  expect(textOverage("a".repeat(8000))).toBeNull();
  expect(textOverage("a".repeat(8001))).toBe(1);
  expect(isSizeRejection({ code: "EventTooLarge", artifact: "applicationMessage", sizeClass: "over4Mib" })).toBe(true);
  expect(isSizeRejection({ code: "EventTooLarge", artifact: "commit", sizeClass: "over4Mib" })).toBe(false);
  expect(isSizeRejection(new BackendError({ code: "Runtime", details: "Message too long" }))).toBe(true);
  expect(isSizeRejection({ code: "Runtime", details: "no" })).toBe(false);
  expect(isSizeRejection(new Error("too large"))).toBe(false);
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
    /** As the bubble shows it. */
    const status = () => {
      const window = { ...opened.window, messages: [...opened.messages()] };
      const shown = withDeliveries(window, opened.model.state().deliveries).messages;
      const message = shown.find(({ timeline }) => timeline.messageIdHex === id);
      return message?.timeline.delivery;
    };
    return { ...opened, id, status };
  }

  /** Makes MDK answer that relays took as many messages, for each call; the last answer stays. */
  function publishes(backend: FakeBackend, ...counts: number[]) {
    const { retryGroupConvergence } = backend.commands;
    let call = 0;
    backend.commands.retryGroupConvergence = async (...args) => {
      const answer = await retryGroupConvergence(...args);
      const published = counts[Math.min(call, counts.length - 1)] ?? 0;
      call += 1;
      return answer.status === "ok" ? { ...answer, data: { ...answer.data, published } } : answer;
    };
  }

  test("is delivered again without sending its text again, and that relays took it is enough", async () => {
    const { place, backend, model, messages, id, status } = await failed();
    publishes(backend, 0, 1);
    const retried = retrySend(place, id);
    await pass(deliveryDelay);
    await retried;
    expect(backend.calls("retryGroupConvergence")).toHaveLength(2);
    expect(backend.calls("sendTextWithClientToken")).toEqual([]);
    expect(toasts.active()).toBeNull();
    // Its row still says that it failed.
    expect(messages().at(-1)?.timeline.invalidationStatus).toBe("local_publish_failed");
    expect(status()).toBe("sent");
    expect(model.state().deliveries.size).toBe(1);
    // Until MDK's row says it too.
    const row = messages().at(-1);
    if (!row) throw new Error("no row");
    model.observe([{ ...row, timeline: { ...row.timeline, invalidationStatus: null, sourceMessageIdHex: id, delivery: "sent" } }]);
    expect(model.state().deliveries.size).toBe(0);
  });

  test("is tried no more when its row says that it was sent", async () => {
    const { place, backend, messages, id, status } = await failed();
    const retried = retrySend(place, id);
    await pass();
    const row = messages().at(-1);
    if (row) Object.assign(row.timeline, { sourceMessageIdHex: id, invalidationStatus: null, delivery: "sent" });
    await pass(deliveryDelay);
    await retried;
    expect(backend.calls("retryGroupConvergence")).toHaveLength(1);
    expect(toasts.active()).toBeNull();
    expect(status()).toBe("sent");
  });

  test("shows as sending meanwhile, when neither another press nor Delete does anything", async () => {
    const { place, backend, id, status } = await failed();
    const retried = retrySend(place, id);
    await pass();
    expect(status()).toBe("sending");
    await retrySend(place, id);
    expect(backend.calls("retryGroupConvergence")).toHaveLength(1);
    const deleteForMe = vi.fn();
    await discardSend(place, id, deleteForMe);
    expect(backend.calls("discardFailedSend")).toEqual([]);
    expect(deleteForMe).not.toHaveBeenCalled();
    expect(toasts.active()?.title).toBe("This message is still sending. Try again in a moment.");
    await pass(deliveryDelay * deliveryAttempts);
    await retried;
    expect(status()).toBe("failed");
    // Then it can be tried again.
    publishes(backend, 1);
    await retrySend(place, id);
    expect(status()).toBe("sent");
  });

  test("that cannot be delivered says so in the end", async () => {
    const { place, backend, id, status } = await failed();
    const retried = retrySend(place, id);
    await pass(deliveryDelay * deliveryAttempts);
    await retried;
    expect(backend.calls("retryGroupConvergence")).toHaveLength(deliveryAttempts);
    expect(toasts.active()?.title).toBe("Send failed");
    expect(status()).toBe("failed");
  });

  test("is tried again after an error, and the last one is said", async () => {
    const { place, backend, id } = await failed();
    backend.fail("retryGroupConvergence", { code: "AccountWorkerBusy" }, deliveryAttempts);
    const retried = retrySend(place, id);
    await pass(deliveryDelay * deliveryAttempts);
    await retried;
    expect(backend.calls("retryGroupConvergence")).toHaveLength(deliveryAttempts);
    expect(toasts.active()).toMatchObject({ title: "Send failed", message: en.errors["account-busy"] });
  });

  test("is not tried again where another member has to help", async () => {
    const { place, backend, id, status } = await failed();
    backend.fail("retryGroupConvergence", { code: "GroupUnrecoverableRepairRequired", groupIdHex: place.groupIdHex } as CommandError);
    await retrySend(place, id);
    expect(backend.calls("retryGroupConvergence")).toHaveLength(1);
    expect(toasts.active()).toMatchObject({ title: "Send failed", message: en.errors["rejoin-required"] });
    expect(status()).toBe("failed");
  });

  test("is looked up before it is tried again when the answer was lost", async () => {
    const { place, backend, id, status } = await failed();
    const { timelineMessages } = backend.commands;
    backend.fail("retryGroupConvergence", { code: "AccountWorkerResponseTimedOut" } as CommandError, 2);
    const retried = retrySend(place, id);
    await pass();
    // It was not delivered.
    expect(backend.calls("timelineMessages")).toHaveLength(1);
    backend.commands.timelineMessages = async (...args) => {
      const answer = await timelineMessages(...args);
      if (answer.status === "error") return answer;
      const messages = answer.data.messages.map((row) =>
        row.messageIdHex === id ? { ...row, invalidationStatus: null, sourceMessageIdHex: id, delivery: "sent" as const } : row,
      );
      return { ...answer, data: { ...answer.data, messages } };
    };
    await pass(deliveryDelay);
    await retried;
    expect(backend.calls("retryGroupConvergence")).toHaveLength(2);
    expect(toasts.active()).toBeNull();
    expect(status()).toBe("sent");
  });

  test("is left alone when the account is no longer the active one", async () => {
    const { place, backend, id } = await failed();
    await unwrap(backend.commands.deactivateAccountScope());
    await retrySend(place, id);
    expect(backend.calls("retryGroupConvergence")).toHaveLength(1);
    expect(toasts.active()).toBeNull();
  });

  test("waits for the network", async () => {
    const { place, backend, id } = await failed();
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    await retrySend(place, id);
    expect(backend.calls("retryGroupConvergence")).toEqual([]);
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
