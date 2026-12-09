// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { createFakeBackend, fakeAccount, fakePeople, ok } from "../../backend/fake";
import { createIdentityService } from "./backendService";
import type { ProfileMetadata } from "./service";

const [person] = fakePeople;
if (!person) throw new Error("The fake has no people");
const id = person.accountIdHex;
const account = { accountRef: "ava", accountIdHex: id, signedOut: false };
const profile: ProfileMetadata = {
  name: "Ava",
  displayName: "Ava",
  about: "Gardener",
  picture: null,
  banner: "https://example.com/b.jpg",
  nip05: "ava@example.com",
  lud16: null,
};
const signal = () => new AbortController().signal;

/** The account's label is not its id. */
function open(overrides: Parameters<typeof createFakeBackend>[0] = {}) {
  const backend = createFakeBackend(overrides);
  backend.setAccounts([{ ...fakeAccount(id, person?.npub ?? "", "Ava"), label: "ava" }]);
  return { backend, service: createIdentityService(backend) };
}

describe("the sign-up's service", () => {
  it("lists the accounts by what commands name them by", async () => {
    expect(await open().service.listAccounts()).toEqual([account]);
  });

  it("creates an identity with the profile of the form", async () => {
    const { backend, service } = open();
    const created = await service.createIdentity(profile);
    expect(backend.calls("createIdentity")).toEqual([[profile]]);
    expect(created.profile).toEqual(profile);
    expect(created.account).toMatchObject({ signedOut: false });
    expect(await service.listAccounts()).toContainEqual(created.account);
  });

  it("makes the note to self in the new account's scope, once (#395)", async () => {
    const { backend, service } = open();
    await service.makeNoteToSelf(account);
    await service.makeNoteToSelf(account);
    expect(backend.calls("activateAccountScope")).toEqual([["ava"], ["ava"]]);
    expect(backend.calls("createGroup").map(([, name, members]) => [name, members])).toEqual([["Note to self", []]]);
    const [[scopeId, groupIdHex, pinned] = []] = backend.calls("setChatPinned");
    expect(pinned).toBe(true);
    const chat = await backend.commands.presentedChatListRow(scopeId as string, groupIdHex as string);
    expect(chat).toMatchObject({ status: "ok", data: { row: { groupName: "Note to self", pinned: true } } });
  });

  it("waits until the account can be invited", async () => {
    const answers = ["localReady", "publishing", "networkReady"] as const;
    let asked = 0;
    const { backend, service } = open({ accountSetupReadiness: async () => ok(answers[asked++] ?? "networkReady") });
    await service.waitForSetup("ava", { retry: false, signal: signal() });
    expect(backend.calls("accountSetupReadiness")).toEqual([["ava"], ["ava"], ["ava"]]);
  });

  it("resumes MDK's setup first on a retry, and only then", async () => {
    const answers = ["publishing", "networkReady"] as const;
    let asked = 0;
    const { backend, service } = open({
      accountSetupReadiness: async () => ok(answers[asked++] ?? "networkReady"),
      resumeAccountSetup: async () => ok(true),
    });
    await service.waitForSetup("ava", { retry: false, signal: signal() });
    expect(backend.calls("resumeAccountSetup")).toEqual([]);
    asked = 0;
    await service.waitForSetup("ava", { retry: true, signal: signal() });
    expect(backend.calls("resumeAccountSetup")).toEqual([["ava"]]);

    backend.fail("resumeAccountSetup", { code: "StorageBusy", details: "" });
    await expect(service.waitForSetup("ava", { retry: true, signal: signal() })).rejects.toMatchObject({
      answered: { code: "StorageBusy" },
    });
    const gone = AbortSignal.abort(new Error("gone"));
    await expect(service.waitForSetup("ava", { retry: true, signal: gone })).rejects.toThrow("gone");
    expect(backend.calls("resumeAccountSetup")).toHaveLength(2);
  });

  it("gives up waiting when the setup needs a recovery, or the form is gone", async () => {
    const { service } = open({ accountSetupReadiness: async () => ok("recoveryRequired" as const) });
    await expect(service.waitForSetup("ava", { retry: true, signal: signal() })).rejects.toThrow("recoveryRequired");
    const gone = AbortSignal.abort(new Error("gone"));
    await expect(service.waitForSetup("ava", { retry: false, signal: gone })).rejects.toThrow("gone");
  });

  it("uploads the photo, and publishes and reads the profile", async () => {
    const { backend, service } = open();
    const photo = { data: "AQID", mediaType: "image/jpeg", dim: "1024x1024" };
    const picture = await service.uploadPhoto("ava", photo);
    expect(backend.calls("uploadProfileImage")).toEqual([["ava", "AQID", "image/jpeg"]]);
    await service.publishProfile("ava", { ...profile, picture });
    expect(backend.calls("publishUserProfile")).toEqual([["ava", { ...profile, picture }]]);
    expect(await service.loadProfile(id)).toEqual({ ...profile, picture });
  });

  it("removes an unfinished sign-up here only, offline too, and says so when it is still here", async () => {
    const { backend, service } = open();
    await service.removeAccount(account);
    // Not the wipe, which would ask relays to take its key packages and leave its groups.
    expect(backend.calls("removeAccountLocally")).toEqual([["ava"]]);
    expect(backend.calls("removeAccount")).toEqual([]);
    expect(await service.listAccounts()).toEqual([]);

    const stays = open({
      removeAccountLocally: async () => ok({ removed: false, outcome: null, next: { type: "stay" as const } }),
    });
    await expect(stays.service.removeAccount(account)).rejects.toThrow("still here");
  });

  it("throws a command's error with its code", async () => {
    const { backend, service } = open();
    backend.fail("createIdentity", { code: "StorageFull", details: "" });
    await expect(service.createIdentity(null)).rejects.toMatchObject({ answered: { code: "StorageFull" } });
    backend.fail("personProfile", { code: "StorageBusy", details: "" });
    await expect(service.loadProfile(id)).rejects.toMatchObject({ answered: { code: "StorageBusy" } });
  });
});
