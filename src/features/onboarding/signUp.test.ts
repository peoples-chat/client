// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/CreateIdentityOnboardingTests.swift
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackendError } from "../../backend/call";
import {
  createSignUpModel,
  hasValidName,
  isBusy,
  isResetPending,
  offersRetry,
  submissionFailure,
} from "./createIdentity";
import { createFakeIdentityService, fakeAccount, type FakeIdentityService } from "./fakeService";
import type { PhotoTools } from "./photo";
import type { IdentityAccount } from "./service";
import { createSignUp } from "./signUp";
import { createSignUpDraftStore, draftKey, newDraft, type SignUpDraft } from "./signUpDraft";

const photo = { data: "AQID", mediaType: "image/jpeg", dim: "1x1" };
const uploaded = "https://example.com/avatar.jpg";
const photos: PhotoTools = {
  open: () => Promise.reject(new Error("unused")),
  crop: () => Promise.reject(new Error("unused")),
};

let service: FakeIdentityService;
let entered: IdentityAccount[];
const enter = async (account: IdentityAccount) => {
  entered.push(account);
};
const signal = () => new AbortController().signal;
const logged: string[] = [];

/** A model that keeps its draft in the device's storage. */
function newModel(restored: SignUpDraft | null = null, account: IdentityAccount | null = null) {
  const model = createSignUpModel(service, (message) => logged.push(message));
  model.configure(createSignUpDraftStore(), restored, account);
  return model;
}

const saved = () => createSignUpDraftStore().load();
const created = () => service.calls.find(({ name }) => name === "createIdentity")?.args[0];
const published = () => service.calls.filter(({ name }) => name === "publishProfile").at(-1)?.args[1];
const identity = () => {
  const [account] = service.accounts;
  if (!account) throw new Error("no account");
  return account;
};

beforeEach(() => {
  localStorage.clear();
  service = createFakeIdentityService();
  entered = [];
  logged.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the name", () => {
  // The design (m-profile-create) and Brian's choice of the original board: no made-up name, no "Suggest one".
  it("starts empty when the form opens, which asks the back end for nothing", async () => {
    for (let time = 0; time < 2; time += 1) {
      const model = newModel();
      await model.prepare(signal());
      await model.prepare(signal());
      expect(model.state()).toMatchObject({ displayName: "", phase: "editing", failure: null });
    }
    expect(service.calls).toEqual([]);
  });

  it("keeps what is typed when the form is prepared again", async () => {
    const model = newModel();
    await model.prepare(signal());
    model.edit({ displayName: "Alice" });
    await model.prepare(signal());
    expect(model.state().displayName).toBe("Alice");
  });

  it("cannot be submitted while it is empty", async () => {
    const model = newModel();
    await model.prepare(signal());
    expect(hasValidName(model.state())).toBe(false);
    model.edit({ displayName: "   " });
    expect(hasValidName(model.state())).toBe(false);
    model.edit({ displayName: "Ada" });
    expect(hasValidName(model.state())).toBe(true);
  });
});

describe("a submission", () => {
  it("publishes the name with the identity, no About, and nothing again", async () => {
    const model = newModel();
    await model.prepare(signal());
    model.edit({ displayName: "  Ada  " });
    await model.submit(signal(), enter);
    expect(created()).toEqual({
      name: "Ada",
      displayName: "Ada",
      about: null,
      picture: null,
      banner: null,
      nip05: null,
      lud16: null,
    });
    expect(service.count("publishProfile")).toBe(0);
    expect(entered).toHaveLength(1);
    expect(model.state().finished).toBe(true);
    expect(saved()).toBeNull();
  });

  it("publishes again when creation had a profile of its own, and keeps the rest of that", async () => {
    service.keepsInitialProfile = false;
    const model = newModel();
    model.edit({ displayName: "Ada" });
    await model.submit(signal(), enter);
    expect(published()).toEqual({
      name: "Ada",
      displayName: "Ada",
      about: null,
      picture: null,
      banner: "https://example.com/banner.jpg",
      nip05: "engine@example.com",
      lud16: "engine@example.com",
    });
  });

  it("needs a name", async () => {
    const model = newModel();
    model.edit({ displayName: " \n " });
    await model.submit(signal(), enter);
    expect(service.calls).toEqual([]);
    expect(model.state().phase).toBe("editing");
  });

  it("runs once, and what is entered stays meanwhile", async () => {
    const gate = service.hold("createIdentity");
    const model = newModel();
    model.edit({ displayName: "Alice" });
    model.acceptPhoto(photo);
    const submitting = model.submit(signal(), enter);
    await gate.reached;
    expect(model.state().phase).toBe("creating");
    expect(isBusy(model.state())).toBe(true);
    model.acceptPhoto(null);
    model.edit({ displayName: "Bob" });
    expect(model.state()).toMatchObject({ photo, displayName: "Alice" });
    await model.submit(signal(), enter);
    gate.release();
    await submitting;
    expect(service.count("createIdentity")).toBe(1);
    expect(entered).toHaveLength(1);
  });

  it("waits for the network before it uploads and publishes", async () => {
    const gate = service.hold("readiness");
    const model = newModel();
    model.edit({ displayName: "Alice" });
    model.acceptPhoto(photo);
    const submitting = model.submit(signal(), enter);
    await gate.reached;
    expect(model.state().phase).toBe("finishingSetup");
    expect(service.count("uploadPhoto") + service.count("publishProfile") + entered.length).toBe(0);
    gate.release();
    await submitting;
    expect(published()).toMatchObject({ name: "Alice", picture: uploaded });
    expect(entered).toHaveLength(1);
  });

  it("does not use an address it would not show", async () => {
    vi.spyOn(service, "uploadPhoto").mockResolvedValue("https://127.0.0.1/a.jpg");
    const model = newModel();
    model.edit({ displayName: "Alice" });
    model.acceptPhoto(photo);
    await model.submit(signal(), enter);
    expect(model.state().failure).toBe("photoUpload");
    expect(service.count("publishProfile")).toBe(0);
  });

  it("creates nothing when the progress cannot be saved", async () => {
    const model = createSignUpModel(service, () => {});
    const refused = () => {
      throw new Error("quota");
    };
    model.configure(createSignUpDraftStore(() => ({ getItem: () => null, setItem: refused, removeItem: refused })));
    model.edit({ displayName: "Alice" });
    await model.submit(signal(), enter);
    expect(model.state().failure).toBe("draftStorage");
    expect(service.count("createIdentity")).toBe(0);
  });
});

describe("a failure", () => {
  it("is of the step it came in", () => {
    const error = new Error("offline");
    expect(submissionFailure(error, "creating")).toBe("creation");
    expect(submissionFailure(error, "finishingSetup")).toBe("setup");
    expect(submissionFailure(error, "uploadingPhoto")).toBe("photoUpload");
    expect(submissionFailure(error, "savingProfile")).toBe("profile");
    const tooLarge = submissionFailure({ code: "EventTooLarge", artifact: "other", sizeClass: "over4Mib" }, "finishingSetup");
    expect(tooLarge).toBe("tooLarge");
    expect(offersRetry(tooLarge)).toBe(false);
    expect(offersRetry("setup")).toBe(true);
  });

  it("is logged without anything of the user's", async () => {
    service.fail("createIdentity", { error: new Error("nsec1secret") });
    const model = newModel();
    model.edit({ displayName: "Alice" });
    await model.submit(signal(), enter);
    expect(logged).toEqual(["Sign-up failed stage=creating code=other"]);
  });

  it("to create keeps the form, and creates the next time", async () => {
    service.fail("createIdentity");
    const model = newModel();
    model.edit({ displayName: "Alice" });
    model.acceptPhoto(photo);
    await model.submit(signal(), enter);
    expect(model.state()).toMatchObject({ phase: "creationFailed", failure: "creation", displayName: "Alice", photo });
    await model.submit(signal(), enter);
    expect(service.count("createIdentity")).toBe(2);
    expect(entered).toHaveLength(1);
  });

  it("of the setup goes on with the same identity", async () => {
    service.readinessState = "recoveryRequired";
    const wait = vi.spyOn(service, "waitForSetup");
    const model = newModel();
    model.edit({ displayName: "Alice" });
    await model.submit(signal(), enter);
    expect(model.state()).toMatchObject({ phase: "setupFailed", failure: "setup" });
    service.readinessState = "networkReady";
    await model.submit(signal(), enter);
    expect(service.count("createIdentity")).toBe(1);
    expect(wait.mock.calls.map(([, { retry }]) => retry)).toEqual([false, true]);
    expect(entered).toHaveLength(1);
  });

  it("to publish creates no second identity and uploads nothing again", async () => {
    service.fail("publishProfile");
    const model = newModel();
    model.edit({ displayName: "Alice" });
    model.acceptPhoto(photo);
    await model.submit(signal(), enter);
    expect(model.state()).toMatchObject({ phase: "profileSaveFailed", failure: "profile", photo });
    await model.submit(signal(), enter);
    expect(["createIdentity", "uploadPhoto", "publishProfile"].map((name) => service.count(name as "readiness"))).toEqual([1, 1, 2]);
    expect(entered).toHaveLength(1);
  });

  it("to upload can be tried again", async () => {
    service.fail("uploadPhoto", { times: 2 });
    const model = newModel();
    model.edit({ displayName: "Alice" });
    model.acceptPhoto(photo);
    for (let time = 0; time < 2; time += 1) {
      await model.submit(signal(), enter);
      expect(model.state()).toMatchObject({ failure: "photoUpload", photo });
    }
    await model.submit(signal(), enter);
    expect(service.count("createIdentity")).toBe(1);
    expect(published()).toMatchObject({ picture: uploaded });
  });

  it("to upload can be left behind without the photo", async () => {
    service.fail("uploadPhoto");
    const model = newModel();
    model.edit({ displayName: "Alice" });
    model.acceptPhoto(photo);
    await model.submit(signal(), enter);
    model.acceptPhoto(null);
    expect(model.state()).toMatchObject({ failure: null, phase: "editing" });
    await model.submit(signal(), enter);
    expect(service.count("uploadPhoto")).toBe(1);
    expect(entered).toHaveLength(1);
  });

  it("to open the app is tried again without publishing", async () => {
    const model = newModel();
    model.edit({ displayName: "Alice" });
    await model.submit(signal(), () => Promise.reject(new Error("offline")));
    expect(model.state()).toMatchObject({ failure: "setup", finished: false });
    expect(saved()?.stage).toBe("completed");
    await model.submit(signal(), enter);
    expect(service.count("readiness")).toBe(1);
    expect(entered).toHaveLength(1);
  });
});

describe("cancelling", () => {
  it.each(["listAccounts", "readiness"] as const)("during %s fails nothing and can go on", async (name) => {
    const gate = service.hold(name);
    const model = newModel();
    model.edit({ displayName: "Alice" });
    const abort = new AbortController();
    const submitting = model.submit(abort.signal, enter);
    await gate.reached;
    abort.abort();
    gate.release();
    await submitting;
    expect(model.state()).toMatchObject({ phase: "editing", failure: null });
    expect(service.count("createIdentity")).toBe(name === "readiness" ? 1 : 0);
    expect(entered).toEqual([]);
    await model.submit(signal(), enter);
    expect(service.count("createIdentity")).toBe(1);
    expect(entered).toHaveLength(1);
  });
});

describe("the saved draft", () => {
  it("is written a moment after the last edit, once the form was submitted", () => {
    vi.useFakeTimers();
    const model = newModel({ ...newDraft(), stage: "setup", displayName: "Alice", photo });
    for (const displayName of ["B", "Bo", "Bob"]) model.edit({ displayName });
    vi.advanceTimersByTime(349);
    expect(saved()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(saved()).toMatchObject({ displayName: "Bob", photo });
  });

  it("keeps the photo it has when another cannot be saved", () => {
    const draft: SignUpDraft = {
      ...newDraft(), stage: "publishing", accountIdHex: "aa", displayName: "Alice", photo, uploadedPhotoUrl: uploaded,
    };
    for (const replacement of [null, { ...photo, data: "BAUG" }]) {
      const model = createSignUpModel(service);
      const refused = () => {
        throw new Error("quota");
      };
      model.configure(createSignUpDraftStore(() => ({ getItem: () => null, setItem: refused, removeItem: refused })), draft);
      expect(() => model.acceptPhoto(replacement)).toThrow();
      expect(model.state()).toMatchObject({ photo, draft });
    }
  });

  it("forgets an upload when the photo changes", () => {
    const model = newModel({ ...newDraft(), stage: "publishing", accountIdHex: "aa", uploadedPhotoUrl: uploaded });
    model.acceptPhoto(photo);
    expect(saved()).toMatchObject({ photo, uploadedPhotoUrl: null, stage: "editing", accountIdHex: "aa" });
    model.acceptPhoto(null);
    expect(saved()).toMatchObject({ photo: null, accountIdHex: "aa" });
  });

  it("goes on after a restart with the account and the uploaded photo", async () => {
    service.fail("publishProfile");
    const first = newModel();
    first.edit({ displayName: "Alice" });
    first.acceptPhoto(photo);
    await first.submit(signal(), enter);
    const draft = saved();
    expect(draft).toMatchObject({ stage: "publishing", uploadedPhotoUrl: uploaded });

    const second = newModel(draft, identity());
    await second.prepare(signal());
    expect(second.state()).toMatchObject({ displayName: "Alice", photo, phase: "editing", failure: null });
    expect(entered).toEqual([]);
    await second.submit(signal(), enter);
    expect([service.count("createIdentity"), service.count("uploadPhoto")]).toEqual([1, 1]);
    expect(entered).toHaveLength(1);
    expect(saved()).toBeNull();
  });

  it("publishes what was changed after it was complete", async () => {
    const draft: SignUpDraft = {
      ...newDraft(), stage: "completed", displayName: "Alice", uploadedPhotoUrl: uploaded,
      accountRef: "aa", accountIdHex: "aa",
    };
    const model = newModel(draft, fakeAccount("aa"));
    model.edit({ displayName: "New name" });
    model.acceptPhoto(null);
    await model.submit(signal(), enter);
    expect(service.count("createIdentity")).toBe(0);
    expect(published()).toMatchObject({ name: "New name", about: null, picture: null });
    expect(entered).toHaveLength(1);
  });

  it("of a version with an About field is still read, and keeps the About that was published", async () => {
    const old = { ...newDraft(), about: "Old bio", stage: "publishing", displayName: "Alice", accountRef: "aa", accountIdHex: "aa" };
    localStorage.setItem(draftKey, JSON.stringify(old));
    const draft = saved();
    expect(draft).toMatchObject({ displayName: "Alice", stage: "publishing" });
    const profile = { name: "Alice", displayName: "Alice", about: "Old bio", picture: null, banner: null, nip05: null, lud16: null };
    const model = createSignUpModel(service);
    model.configure(createSignUpDraftStore(), draft, fakeAccount("aa"), profile);
    model.edit({ displayName: "Alma" });
    await model.submit(signal(), enter);
    expect(published()).toMatchObject({ name: "Alma", about: "Old bio" });
    expect(entered).toHaveLength(1);
  });

  it("does not take an account whose creation was not answered for its own", async () => {
    service.fail("createIdentity", { late: true });
    const model = newModel();
    model.edit({ displayName: "Alice" });
    await model.submit(signal(), enter);
    expect(model.state().failure).toBe("creation");
    await model.submit(signal(), enter);
    expect(model.state().restorationBlocked).toBe(true);
    expect(await model.startOver(signal())).toBe(false);
    expect([service.count("createIdentity"), service.count("removeAccount"), entered.length]).toEqual([1, 0, 0]);
    expect(model.discardUnrestorableDraft()).toBe(true);
    expect(service.accounts).toHaveLength(1);
    expect(saved()).toBeNull();
  });
});

describe("starting over", () => {
  it("removes only the unfinished account, and a failed one keeps everything", async () => {
    const existing = fakeAccount("existing");
    service.accounts = [existing];
    service.fail("publishProfile");
    const model = newModel();
    model.edit({ displayName: "Alice" });
    model.acceptPhoto(photo);
    await model.submit(signal(), enter);
    service.fail("removeAccount");
    expect(await model.startOver(signal())).toBe(false);
    expect(model.state()).toMatchObject({ failure: "restart", displayName: "Alice", photo });
    expect(saved()?.stage).toBe("resetting");
    await model.submit(signal(), enter);
    expect(entered).toEqual([]);

    expect(await model.startOver(signal())).toBe(true);
    expect(service.accounts).toEqual([existing]);
    expect(model.state()).toMatchObject({ displayName: "", photo: null, failure: null });
    expect(isResetPending(model.state())).toBe(false);
    expect(saved()).toBeNull();
  });

  it("is finished when the form opens again, and touches no other account", async () => {
    service.fail("publishProfile");
    const model = newModel();
    model.edit({ displayName: "Alice" });
    model.acceptPhoto(photo);
    await model.submit(signal(), enter);
    service.fail("removeAccount", { late: true });
    expect(await model.startOver(signal())).toBe(false);
    const unrelated = fakeAccount("unrelated");
    service.accounts = [unrelated];

    const restored = newModel(saved());
    await restored.prepare(signal());
    expect(restored.state()).toMatchObject({ displayName: "", photo: null, failure: null });
    expect(service.count("removeAccount")).toBe(1);
    expect(service.accounts).toEqual([unrelated]);
    expect(saved()).toBeNull();
  });

  it("that failed waits for the user", async () => {
    service.accounts = [fakeAccount("aa")];
    service.fail("removeAccount");
    const model = newModel({ ...newDraft(), stage: "resetting", accountRef: "aa", accountIdHex: "aa" }, fakeAccount("aa"));
    await model.prepare(signal());
    await model.prepare(signal());
    expect(model.state().failure).toBe("restart");
    expect(service.count("removeAccount")).toBe(1);
    expect(await model.startOver(signal())).toBe(true);
    expect(service.accounts).toEqual([]);
  });
});

describe("the sign-up of the app", () => {
  const newSignUp = () => createSignUp({ service, photos });
  const keep = (draft: Partial<SignUpDraft>) => createSignUpDraftStore().save({ ...newDraft(), stage: "setup", ...draft });
  const load = async (signUp: ReturnType<typeof newSignUp>) =>
    (await signUp.accounts(service.source).load()).map(({ accountIdHex }) => accountIdHex);

  it("forgets a form that was not submitted when it is closed", () => {
    const signUp = newSignUp();
    signUp.open();
    const model = signUp.model();
    model.edit({ displayName: "Alice" });
    model.acceptPhoto(photo);
    signUp.close();
    signUp.open();
    expect(signUp.model()).not.toBe(model);
    expect(signUp.model().state()).toMatchObject({ displayName: "", photo: null });
    expect(localStorage.getItem(draftKey)).toBeNull();
  });

  it("keeps one that failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    service.fail("createIdentity");
    const signUp = newSignUp();
    signUp.open();
    const model = signUp.model();
    model.edit({ displayName: "Alice" });
    await model.submit(signal(), enter);
    signUp.close();
    signUp.open();
    expect(signUp.model()).toBe(model);
    expect(saved()).toMatchObject({ displayName: "Alice", stage: "creating" });
  });

  it("holds back an account that is not finished, over a restart", async () => {
    service.accounts = [fakeAccount("other"), fakeAccount("aa")];
    keep({ accountRef: "aa", accountIdHex: "aa", displayName: "Alice" });
    const signUp = newSignUp();
    expect(await load(signUp)).toEqual(["other"]);
    expect(signUp.presents()).toBe(true);
    expect(signUp.model().state().displayName).toBe("Alice");
    signUp.open();
    await signUp.model().submit(signal(), enter);
    expect(await load(signUp)).toEqual(["other", "aa"]);
    expect(signUp.presents()).toBe(false);
    signUp.open();
    expect(signUp.presents()).toBe(false);
    expect(signUp.model().state()).toMatchObject({ finished: false, displayName: "" });
  });

  it("still presents the form when the app could not be opened with the account", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    service.accounts = [fakeAccount("aa")];
    keep({ accountRef: "aa", accountIdHex: "aa", displayName: "Alice" });
    const signUp = newSignUp();
    await load(signUp);
    signUp.open();
    await signUp.model().submit(signal(), () => Promise.reject(new Error("offline")));
    expect(signUp.presents()).toBe(true);
    signUp.open();
    expect(signUp.model().state().displayName).toBe("Alice");
    await signUp.model().submit(signal(), enter);
    expect(signUp.presents()).toBe(false);
  });

  it.each(["completed", "publishing"] as const)("takes a published profile as finished (%s)", async (stage) => {
    service.accounts = [fakeAccount("aa")];
    const profile = { name: "Alice", displayName: "Alice", about: null, picture: null, banner: null, nip05: null, lud16: null };
    service.profiles.set("aa", profile);
    keep({ stage, accountRef: "aa", accountIdHex: "aa", displayName: "Alice" });
    const signUp = newSignUp();
    expect(await load(signUp)).toEqual(["aa"]);
    expect(signUp.presents()).toBe(false);
    expect(saved()).toBeNull();
  });

  it("does not when the network is not ready or the profile is another", async () => {
    service.accounts = [fakeAccount("aa")];
    keep({ stage: "publishing", accountRef: "aa", accountIdHex: "aa", displayName: "Alice" });
    expect(await load(newSignUp())).toEqual([]);
    service.readinessState = "publishing";
    keep({ stage: "completed", accountRef: "aa", accountIdHex: "aa", displayName: "Alice" });
    expect(await load(newSignUp())).toEqual([]);
  });

  it("loads the accounts although the draft cannot be read, which is not written over", async () => {
    service.accounts = [fakeAccount("other")];
    localStorage.setItem(draftKey, "broken");
    const signUp = newSignUp();
    expect(await load(signUp)).toEqual(["other"]);
    expect(signUp.presents()).toBe(true);
    const blocked = signUp.model();
    expect(blocked.state().restorationBlocked).toBe(true);
    blocked.save();
    signUp.close();
    signUp.open();
    expect(signUp.model()).toBe(blocked);
    expect(localStorage.getItem(draftKey)).toBe("broken");
    expect(blocked.discardUnrestorableDraft()).toBe(true);
    expect(localStorage.getItem(draftKey)).toBeNull();
  });

  it.each([null, "missing"])("blocks a draft whose account is unclear (%s)", async (accountIdHex) => {
    service.accounts = [fakeAccount("unrelated")];
    keep({ stage: "creating", baselineAccountIds: [], accountIdHex });
    const signUp = newSignUp();
    expect(await load(signUp)).toEqual(["unrelated"]);
    expect(signUp.model().state().restorationBlocked).toBe(true);
  });

  it("holds back only the recorded account when it could not be read", async () => {
    service.accounts = [fakeAccount("aa"), fakeAccount("unrelated")];
    service.fail("readiness");
    keep({ accountRef: "aa", accountIdHex: "aa" });
    const signUp = newSignUp();
    expect(await load(signUp)).toEqual(["unrelated"]);
    expect(signUp.model().state().restorationBlocked).toBe(true);
  });

  it.each([
    { code: "StorageBusy", details: "" },
    { code: "runtimeBusy" },
    { code: "storageClosed" },
    { code: "keystoreUnavailable" },
  ] as const)(
    "asks again later when the runtime was busy ($code, thrown as Rust's answer)",
    async (error) => {
      service.accounts = [fakeAccount("aa")];
      const busy = new BackendError(error);
      service.fail("loadProfile", { error: busy });
      keep({ accountRef: "aa", accountIdHex: "aa" });
      const signUp = newSignUp();
      await expect(load(signUp)).rejects.toBe(busy);
      expect(signUp.model().state().restorationBlocked).toBe(false);
      expect(await load(signUp)).toEqual([]);
      expect(signUp.presents()).toBe(true);
    },
  );

  it("blocks the draft for an error that is not transient", async () => {
    service.accounts = [fakeAccount("aa")];
    service.fail("loadProfile", { error: new BackendError({ code: "Io", details: "" }) });
    keep({ accountRef: "aa", accountIdHex: "aa" });
    const signUp = newSignUp();
    expect(await load(signUp)).toEqual([]);
    expect(signUp.model().state().restorationBlocked).toBe(true);
  });

  it("reads the draft again when the user asks", async () => {
    localStorage.setItem(draftKey, "broken");
    const signUp = newSignUp();
    await load(signUp);
    const blocked = signUp.model();
    await signUp.retryRestoration(() => Promise.reject(new Error("offline")));
    expect(signUp.model()).toBe(blocked);
    localStorage.removeItem(draftKey);
    await signUp.retryRestoration(async () => {
      await load(signUp);
    });
    expect(signUp.model().state().restorationBlocked).toBe(false);
    expect(signUp.presents()).toBe(false);
  });
});

// #395: a new profile has its note to self from the start. The service keeps the one it made (noteToSelf.test.ts).
describe("the note to self", () => {
  const notes = () => service.calls.filter(({ name }) => name === "makeNoteToSelf").map(({ args }) => args[0]);
  const alice = { name: "Alice", displayName: "Alice", about: null, picture: null, banner: null, nip05: null, lud16: null };
  const keep = (stage: SignUpDraft["stage"]) =>
    createSignUpDraftStore().save({ ...newDraft(), stage, accountRef: "aa", accountIdHex: "aa", displayName: "Alice" });

  it("is made once at sign-up, for the new account, before the app opens", async () => {
    const gate = service.hold("makeNoteToSelf");
    const model = newModel();
    model.edit({ displayName: "Alice" });
    const submitted = model.submit(signal(), enter);
    await gate.reached;
    expect(entered).toEqual([]);
    gate.release();
    await submitted;
    const { accountRef, accountIdHex } = identity();
    expect(notes()).toEqual([{ accountRef, accountIdHex, signedOut: false }]);
    expect(entered).toHaveLength(1);
    expect([...service.notesToSelf]).toEqual([accountIdHex]);
  });

  it("comes after the profile with a photo was published", async () => {
    const model = newModel();
    model.edit({ displayName: "Alice" });
    model.acceptPhoto(photo);
    await model.submit(signal(), enter);
    const steps = service.calls.map(({ name }) => name).filter((name) => name === "publishProfile" || name === "makeNoteToSelf");
    expect(steps).toEqual(["publishProfile", "makeNoteToSelf"]);
  });

  it("that failed is the setup's, and Try again makes it with the same identity", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    service.fail("makeNoteToSelf");
    const model = newModel();
    model.edit({ displayName: "Alice" });
    await model.submit(signal(), enter);
    expect(model.state()).toMatchObject({ phase: "setupFailed", failure: "setup", finished: false });
    expect(entered).toEqual([]);
    await model.submit(signal(), enter);
    expect(service.count("createIdentity")).toBe(1);
    expect(service.notesToSelf.size).toBe(1);
    expect(entered).toHaveLength(1);
  });

  it("is not asked for again when only opening the app failed", async () => {
    const model = newModel();
    model.edit({ displayName: "Alice" });
    await model.submit(signal(), () => Promise.reject(new Error("offline")));
    await model.submit(signal(), enter);
    expect(notes()).toHaveLength(1);
  });

  it("is made when a sign-up is resumed after a restart", async () => {
    service.accounts = [fakeAccount("aa")];
    keep("setup");
    const signUp = createSignUp({ service, photos });
    await signUp.accounts(service.source).load();
    signUp.open();
    await signUp.model().submit(signal(), enter);
    expect([...service.notesToSelf]).toEqual(["aa"]);
    expect(service.count("createIdentity")).toBe(0);
  });

  it("is made for a published sign-up the app found cut short, and not for a finished one", async () => {
    for (const stage of ["publishing", "completed"] as const) {
      service.accounts = [fakeAccount("aa")];
      service.profiles.set("aa", alice);
      keep(stage);
      await createSignUp({ service, photos }).accounts(service.source).load();
    }
    expect(notes()).toHaveLength(1);
    expect([...service.notesToSelf]).toEqual(["aa"]);
  });

  it("that cannot be made then leaves the form, whose Continue makes it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    service.accounts = [fakeAccount("aa")];
    service.profiles.set("aa", alice);
    service.fail("makeNoteToSelf");
    keep("publishing");
    const signUp = createSignUp({ service, photos });
    expect(await signUp.accounts(service.source).load()).toEqual([]);
    expect(signUp.presents()).toBe(true);
    signUp.open();
    await signUp.model().submit(signal(), enter);
    expect([...service.notesToSelf]).toEqual(["aa"]);
    expect(entered).toHaveLength(1);
  });
});

// UI spec P0, card 9: an invite link opened before there is a profile goes into the draft, so that a restart keeps it.
describe("an invite link", () => {
  const invite = { npub: "npub1inviter", token: "Ab-_0123456789abcdefgh" };
  const newSignUp = () => createSignUp({ service, photos });
  const restarted = async () => {
    const signUp = newSignUp();
    await signUp.accounts(service.source).load();
    return signUp;
  };

  it("is kept in the draft before anything is submitted, and over a restart with what was typed", async () => {
    const signUp = await restarted();
    expect(signUp.invite()).toBeNull();
    signUp.holdInvite(invite);
    expect(saved()).toMatchObject({ invite, stage: "editing" });
    signUp.open();
    signUp.model().edit({ displayName: "Nora" });
    signUp.model().save();

    const again = await restarted();
    expect(again.invite()).toEqual(invite);
    // The form is shown without being asked for: it is the inviter's welcome.
    expect(again.presents()).toBe(true);
    expect(again.model().state()).toMatchObject({ displayName: "Nora", draft: { invite } });
  });

  it("stays when the form is closed, and a newer one replaces it", async () => {
    const signUp = await restarted();
    signUp.holdInvite(invite);
    signUp.open();
    signUp.close();
    expect(signUp.invite()).toEqual(invite);
    const newer = { ...invite, token: "Zz-_0123456789abcdefgh" };
    signUp.holdInvite(newer);
    expect(signUp.invite()).toEqual(newer);
    expect(saved()?.invite).toEqual(newer);
  });

  it("goes with a draft that was not submitted once its chat is opened", async () => {
    const signUp = await restarted();
    signUp.holdInvite(invite);
    signUp.dropInvite();
    expect(signUp.invite()).toBeNull();
    expect(localStorage.getItem(draftKey)).toBeNull();
    // What is typed afterwards is an ordinary form again, kept only once submitted.
    signUp.model().edit({ displayName: "Nora" });
    signUp.model().save();
    expect(localStorage.getItem(draftKey)).toBeNull();
    expect((await restarted()).invite()).toBeNull();
  });

  it("goes with the sign-up, which keeps it until the chat is opened", async () => {
    const signUp = await restarted();
    signUp.holdInvite(invite);
    signUp.open();
    signUp.model().edit({ displayName: "Nora" });
    await signUp.model().submit(signal(), enter);
    expect(entered).toHaveLength(1);
    expect(saved()).toBeNull();
    expect(signUp.invite()).toEqual(invite);
    signUp.dropInvite();
    expect(signUp.invite()).toBeNull();
  });

  it("of a sign-up an earlier run finished still leads to the chat", async () => {
    service.accounts = [fakeAccount("aa")];
    const profile = { name: "Nora", displayName: "Nora", about: null, picture: null, banner: null, nip05: null, lud16: null };
    service.profiles.set("aa", profile);
    createSignUpDraftStore().save({ ...newDraft(invite), stage: "completed", accountRef: "aa", accountIdHex: "aa", displayName: "Nora" });
    const signUp = await restarted();
    expect(saved()).toBeNull();
    expect(signUp.presents()).toBe(false);
    expect(signUp.invite()).toEqual(invite);
    signUp.dropInvite();
    expect(signUp.invite()).toBeNull();
  });

  it("stays when the user starts over", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    service.fail("createIdentity");
    const signUp = await restarted();
    signUp.holdInvite(invite);
    signUp.open();
    const model = signUp.model();
    model.edit({ displayName: "Nora" });
    await model.submit(signal(), enter);
    expect(await model.startOver(signal())).toBe(true);
    expect(model.state()).toMatchObject({ displayName: "", draft: { invite, stage: "editing" } });
    expect(saved()?.invite).toEqual(invite);
  });

  it("of an earlier version's draft is none", () => {
    const { invite: _none, ...older } = newDraft();
    localStorage.setItem(draftKey, JSON.stringify({ ...older, stage: "setup" }));
    expect(saved()).toMatchObject({ stage: "setup" });
    expect(saved()?.invite ?? null).toBeNull();
  });

  it("that cannot be read makes the draft unreadable", () => {
    localStorage.setItem(draftKey, JSON.stringify({ ...newDraft(), invite: { npub: 1 } }));
    expect(() => saved()).toThrow();
  });
});
