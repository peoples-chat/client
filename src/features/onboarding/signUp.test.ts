// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: the page's side of the sign-up, whose rules are the core's (identity/sign_up/tests.rs). White Noise
// keeps all of it in CreateIdentityViewModel.swift.
import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unwrap } from "../../backend/call";
import { createFakeBackend, type FakeBackend, fakeAccount, fakePeople } from "../../backend/fake";
import { PhotoStorageError } from "./createIdentity";
import { createSignUp, type SignUp } from "./signUp";

const [ava, bo] = fakePeople;
if (!ava || !bo) throw new Error("the fake knows too few people");
const photo = { data: "AQID", mediaType: "image/jpeg", dim: "1024x1024" };

/** What an earlier run left: Bo's profile was made, and its setup was under way. */
const left = (more: object = {}) =>
  JSON.stringify({
    ...{ version: 1, id: "left", revision: 1, displayName: "Bo", photo: null, uploadedPhotoUrl: null },
    ...{ accountRef: bo.accountIdHex, accountIdHex: bo.accountIdHex, baselineAccountIds: [], stage: "setup", ...more },
  });

let backend: FakeBackend;
let signUp: SignUp;
let unsubscribe = () => {};

/** The sign-up is restored before the app starts, and the core reads the accounts without the one it holds back. */
async function load() {
  await signUp.restore();
  await backend.commands.openRoot();
  return (await unwrap(backend.commands.sendRoot({ type: "refresh" }))).view.accounts;
}
const model = () => signUp.model();

beforeEach(() => {
  localStorage.clear();
  backend = createFakeBackend();
  backend.setAccounts([fakeAccount(ava.accountIdHex, ava.npub, "Ava"), fakeAccount(bo.accountIdHex, bo.npub, null)]);
  signUp = createSignUp({ backend, photos: { open: vi.fn(), crop: vi.fn() } });
  unsubscribe = signUp.subscribe(() => {});
});

afterEach(() => unsubscribe());

describe("the accounts", () => {
  it("are read after what the web view kept of a sign-up is the core's, without the account it made", async () => {
    localStorage.setItem("onboarding.signUpDraft", left());
    const accounts = await load();
    expect(accounts.map(({ accountIdHex }) => accountIdHex)).toEqual([ava.accountIdHex]);
    expect(localStorage.getItem("onboarding.signUpDraft")).toBeNull();
    expect(backend.signUpJournal.text).toContain(bo.accountIdHex);
    expect(signUp.presents()).toBe(true);
    await waitFor(() => expect(model().state().displayName).toBe("Bo"));
  });

  it("are all there without a sign-up", async () => {
    expect(await load()).toHaveLength(2);
    expect(signUp.presents()).toBe(false);
  });
});

describe("the name", () => {
  it("shows what is typed while the edits are on their way, and the core's once they arrived", async () => {
    await load();
    const gate = backend.hold("sendSignUp");
    model().edit({ displayName: "Ad" });
    model().edit({ displayName: "Ada" });
    expect(model().state().displayName).toBe("Ada");
    gate.release();
    await waitFor(() => expect(backend.calls("sendSignUp").at(-1)).toEqual([{ type: "edit", displayName: "Ada" }]));
    await waitFor(() => expect(model().state().displayName).toBe("Ada"));
  });
});

describe("the photo", () => {
  it("that was chosen keeps its identity", async () => {
    await load();
    await model().acceptPhoto(photo);
    expect(model().state().photo).toBe(photo);
    expect(backend.calls("signUpPhoto")).toEqual([]);
  });

  it("of an earlier run is read from the core", async () => {
    backend.signUpJournal.text = left({ photo });
    await load();
    await waitFor(() => expect(model().state().photo).toEqual(photo));
    expect(backend.calls("signUpPhoto")).toHaveLength(1);
  });

  it("that cannot be kept throws, and the one before stays", async () => {
    // The journal is written once the profile is made.
    backend.signUpJournal.text = left();
    await load();
    backend.signUpJournal.refuses = true;
    await expect(model().acceptPhoto(photo)).rejects.toBeInstanceOf(PhotoStorageError);
    expect(model().state().photo).toBeNull();
  });
});

describe("a submission", () => {
  it("opens the app with the account it made, and tells the core", async () => {
    backend.setAccounts([]);
    await load();
    model().edit({ displayName: "Ada" });
    const enter = vi.fn(async () => {});
    await model().submit(new AbortController().signal, enter);
    const [account] = (await load()).map(({ accountRef, accountIdHex }) => ({ accountRef, accountIdHex }));
    expect(enter).toHaveBeenCalledWith({ ...account, signedOut: false });
    expect(backend.calls("sendSignUp").at(-1)).toEqual([{ type: "entered", entered: true }]);
    expect(model().state().finished).toBe(true);
  });

  it("that could not open the app is a failed setup, to try again", async () => {
    backend.setAccounts([]);
    await load();
    model().edit({ displayName: "Ada" });
    await model().submit(new AbortController().signal, async () => Promise.reject(new Error("no")));
    expect(backend.calls("sendSignUp").at(-1)).toEqual([{ type: "entered", entered: false }]);
    expect(model().state()).toMatchObject({ phase: "setupFailed", failure: "setup", finished: false });
  });
});
