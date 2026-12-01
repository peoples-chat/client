// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import { BackendError, unwrap } from "../../../backend/call";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../../backend/fake";
import {
  AdvisoryPrompter,
  advisoryDeclinedMessage,
  advisoryMessage,
  advisoryOf,
  advisoryTitle,
  Cancelled,
  GroupChangeAdvisoryDeclined,
  type GroupChangeConsents,
  performGroupChange,
  retryAdvised,
} from "./advisory";

const catchingUp = { code: "GroupCatchingUp", groupIdHex: "ab" } as const;
const undelivered = { code: "GroupCommitUndelivered", groupIdHex: "ab" } as const;
const refusal = (error: typeof catchingUp | typeof undelivered) => new BackendError(error);

describe("an advisory", () => {
  it("is told from other errors", () => {
    expect(advisoryOf(refusal(catchingUp))).toBe("catchingUp");
    expect(advisoryOf(undelivered)).toBe("commitUndelivered");
    expect(advisoryOf(new BackendError({ code: "GroupCommitPending", groupIdHex: "ab" }))).toBeNull();
    expect(advisoryOf(new Error("GroupCatchingUp"))).toBeNull();
  });

  it("warns strongest of an invitation", () => {
    expect(advisoryTitle("catchingUp")).toBe("This chat may be out of date");
    expect(advisoryTitle("commitUndelivered")).toBe("Last group change not delivered");
    expect(advisoryMessage("catchingUp", true)).toContain("an invitation that no longer works");
    expect(advisoryMessage("catchingUp", false)).not.toContain("invit");
    expect(advisoryMessage("commitUndelivered", true)).toBe(advisoryMessage("commitUndelivered", false));
    expect(advisoryDeclinedMessage("catchingUp")).toContain("once this chat has synced");
    expect(advisoryDeclinedMessage("commitUndelivered")).toContain("reached every relay");
  });
});

/** A change that is refused with these, one after the other, and then made. */
function refusedWith(...errors: (typeof catchingUp | typeof undelivered)[]) {
  return vi.fn(async () => {
    const error = errors.shift();
    if (error) throw refusal(error);
    return "done";
  });
}

describe("asking, acknowledging and trying again", () => {
  it("asks for nothing when the change is made", async () => {
    const consent = vi.fn();
    expect(await retryAdvised(refusedWith(), { consent, acknowledge: vi.fn() })).toBe("done");
    expect(consent).not.toHaveBeenCalled();
  });

  it("asks once for each kind", async () => {
    const order: string[] = [];
    const change = refusedWith(catchingUp, undelivered);
    const done = await retryAdvised(change, {
      consent: async (advisory) => order.push(`ask ${advisory}`) > 0,
      acknowledge: async (advisory) => void order.push(`acknowledge ${advisory}`),
    });
    expect(done).toBe("done");
    expect(order).toEqual([
      "ask catchingUp",
      "acknowledge catchingUp",
      "ask commitUndelivered",
      "acknowledge commitUndelivered",
    ]);
    expect(change).toHaveBeenCalledTimes(3);
  });

  it("throws a refusal that comes again", async () => {
    const acknowledge = vi.fn(async () => true);
    const again = retryAdvised(refusedWith(catchingUp, catchingUp), { consent: async () => true, acknowledge });
    await expect(again).rejects.toThrow("GroupCatchingUp");
    expect(acknowledge).toHaveBeenCalledTimes(1);
  });

  it("acknowledges nothing when the user waits", async () => {
    const acknowledge = vi.fn();
    const change = refusedWith(undelivered);
    const waited = retryAdvised(change, { consent: async () => false, acknowledge });
    await expect(waited).rejects.toEqual(new GroupChangeAdvisoryDeclined("commitUndelivered"));
    expect(acknowledge).not.toHaveBeenCalled();
    expect(change).toHaveBeenCalledTimes(1);
  });

  it("throws other errors, and one of the acknowledgement", async () => {
    const consent = vi.fn(async () => true);
    const other = async () => {
      throw new BackendError({ code: "NotGroupAdmin", groupIdHex: "ab" });
    };
    await expect(retryAdvised(other, { consent, acknowledge: vi.fn() })).rejects.toThrow("NotGroupAdmin");
    expect(consent).not.toHaveBeenCalled();
    const change = refusedWith(catchingUp);
    const acknowledge = async () => {
      throw new BackendError({ code: "RuntimeBusy" });
    };
    await expect(retryAdvised(change, { consent, acknowledge })).rejects.toThrow("RuntimeBusy");
    expect(change).toHaveBeenCalledTimes(1);
  });

  it("stops when who asked is gone", async () => {
    const controller = new AbortController();
    const acknowledge = vi.fn();
    const stopped = retryAdvised(refusedWith(catchingUp), {
      consent: async () => {
        controller.abort();
        return true;
      },
      acknowledge,
      signal: controller.signal,
    });
    await expect(stopped).rejects.toBeInstanceOf(Cancelled);
    expect(acknowledge).not.toHaveBeenCalled();
  });
});

describe("a change of a group", () => {
  async function group() {
    const backend = createFakeBackend();
    const { scopeId } = await unwrap(backend.commands.activateAccountScope(fakePeople[0]?.accountIdHex ?? ""));
    const { created } = await unwrap(backend.commands.createGroup(scopeId, "Club", [], {}));
    return { backend, scopeId, id: created?.groupIdHex ?? "" };
  }

  const rename = (backend: FakeBackend, scopeId: string, id: string) => () =>
    unwrap(backend.commands.updateGroupProfile(scopeId, id, "Choir", null));

  it("is made after the user goes on", async () => {
    const { backend, scopeId, id } = await group();
    backend.fail("updateGroupProfile", { ...catchingUp });
    backend.fail("updateGroupProfile", { ...undelivered });
    const prompter = new AdvisoryPrompter();
    const asked: string[] = [];
    prompter.subscribe(() => {
      const prompt = prompter.current();
      if (!prompt) return;
      asked.push(`${prompt.advisory} ${prompt.isInvite}`);
      queueMicrotask(() => prompter.resolve(prompt.id, true));
    });
    const options = { prompter, isInvite: true };
    const made = await performGroupChange(backend, scopeId, id, options, rename(backend, scopeId, id));
    expect(made.acceptDisposition).toBe("published");
    expect(asked).toEqual(["catchingUp true", "commitUndelivered true"]);
    expect(backend.calls("acknowledgeGroupCatchingUp")).toEqual([[scopeId, id]]);
    expect(backend.calls("acknowledgeGroupCommitUndelivered")).toEqual([[scopeId, id]]);
  });

  it("asks once in one action, and acknowledges each change", async () => {
    const { backend, scopeId, id } = await group();
    backend.fail("updateGroupProfile", { ...catchingUp });
    const consents: GroupChangeConsents = new Set(["catchingUp"]);
    const options = { prompter: null, consents };
    await performGroupChange(backend, scopeId, id, options, rename(backend, scopeId, id));
    expect(backend.calls("acknowledgeGroupCatchingUp")).toHaveLength(1);
  });

  it("is never acknowledged for a user nobody can ask", async () => {
    const { backend, scopeId, id } = await group();
    backend.fail("updateGroupProfile", { ...catchingUp });
    const change = performGroupChange(backend, scopeId, id, { prompter: null }, rename(backend, scopeId, id));
    await expect(change).rejects.toBeInstanceOf(GroupChangeAdvisoryDeclined);
    expect(backend.calls("acknowledgeGroupCatchingUp")).toEqual([]);
  });
});

describe("the question", () => {
  it("is declined by a newer one, and a late answer does not answer the next", async () => {
    const prompter = new AdvisoryPrompter();
    const first = prompter.requestConsent("catchingUp", false);
    const firstId = prompter.current()?.id ?? 0;
    const second = prompter.requestConsent("commitUndelivered", false);
    expect(await first).toBe(false);
    prompter.resolve(firstId, true);
    expect(prompter.current()?.advisory).toBe("commitUndelivered");
    prompter.resolve(prompter.current()?.id ?? 0, true);
    expect(await second).toBe(true);
    expect(prompter.current()).toBeNull();
  });

  it("is declined when the scope ends, and when who asked is gone", async () => {
    const prompter = new AdvisoryPrompter();
    const pending = prompter.requestConsent("catchingUp", false);
    prompter.cancelPending();
    expect(await pending).toBe(false);
    const controller = new AbortController();
    const aborted = prompter.requestConsent("catchingUp", false, controller.signal);
    controller.abort();
    expect(await aborted).toBe(false);
    expect(prompter.current()).toBeNull();
    expect(await prompter.requestConsent("catchingUp", false, controller.signal)).toBe(false);
  });

  it("tells its listeners until they stop", async () => {
    const prompter = new AdvisoryPrompter();
    const listener = vi.fn();
    const stop = prompter.subscribe(listener);
    const answer = prompter.requestConsent("catchingUp", false);
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    prompter.cancelPending();
    await answer;
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
