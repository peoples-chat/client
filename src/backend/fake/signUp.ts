// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/CreateIdentityViewModel.swift,
// whitenoise-ios/whitenoise-ios/Onboarding/SignUpDraftStore.swift and
// whitenoise-ios/whitenoise-ios/Onboarding/SignUpRecovery.swift
// The fake's copy of the core's sign-up (core/crates/domain/src/identity/sign_up/): the same journal, steps and view,
// through the fake's own commands, so that a test holds, refuses and counts each.
import type {
  ChannelId,
  CommandError,
  Commands,
  OpenResult,
  ProfilePhoto,
  SignUpAnswer,
  SignUpCommand,
  SignUpFailure,
  SignUpInvite,
  SignUpPhase,
  SignUpView,
  UserProfile,
} from "../backend";
import { commandErrorOf } from "../backend";
import { unwrap } from "../call";
import { displayName, imageUrl } from "../../features/onboarding/sanitize";
import { ok } from "./context";
import { WINDOW_IN_FLIGHT, type FakeSubscriptionState } from "./subscriptions";

type Stage = "editing" | "creating" | "setup" | "uploading" | "publishing" | "completed" | "resetting";

interface Journal {
  version: 1;
  id: string;
  revision: number;
  displayName: string;
  photo: ProfilePhoto | null;
  uploadedPhotoUrl: string | null;
  accountRef: string | null;
  accountIdHex: string | null;
  baselineAccountIds: string[] | null;
  stage: Stage;
  invite?: SignUpInvite | null;
}

interface Account {
  accountRef: string;
  accountIdHex: string;
  signedOut: boolean;
}

export const saveDelay = 350;
/** The note to self's stored name, and how many groups `groupMemberIdsPage` takes. */
const noteName = "Note to self";
const notePage = 100;
const setupTimeout = 60_000;
const setupPoll = 250;

const newJournal = (invite: SignUpInvite | null = null): Journal => ({
  version: 1,
  id: crypto.randomUUID(),
  revision: 0,
  displayName: "",
  photo: null,
  uploadedPhotoUrl: null,
  accountRef: null,
  accountIdHex: null,
  baselineAccountIds: null,
  stage: "editing",
  invite,
});

const requiresRecovery = (journal: Journal) =>
  journal.stage !== "editing" || journal.baselineAccountIds !== null || journal.accountIdHex !== null;
const isKept = (journal: Journal) => requiresRecovery(journal) || (journal.invite ?? null) !== null;

function initialProfile(journal: Journal): UserProfile | null {
  const name = displayName(journal.displayName);
  if (name === null) return null;
  return { name, displayName: name, about: null, picture: null, banner: null, nip05: null, lud16: null };
}

function matchesPublished(journal: Journal, profile: UserProfile) {
  const name = displayName(journal.displayName);
  return profile.name === name && profile.displayName === name && profile.picture === journal.uploadedPhotoUrl;
}

type JournalFailure = "unreadable" | "accountUnavailable" | "ambiguousAccount" | "writeFailed";

class JournalError extends Error {
  constructor(readonly reason: JournalFailure) {
    super(reason);
  }
}

class Cancelled extends Error {}

function recoveredAccount(journal: Journal, accounts: Account[]): Account | null {
  const signedIn = accounts.filter((account) => !account.signedOut);
  if (journal.accountIdHex !== null) {
    const account = signedIn.find(({ accountIdHex }) => accountIdHex === journal.accountIdHex);
    if (account) return account;
    if (journal.stage === "resetting") return null;
    throw new JournalError("accountUnavailable");
  }
  const before = journal.baselineAccountIds;
  if (!before || signedIn.every(({ accountIdHex }) => before.includes(accountIdHex))) return null;
  throw new JournalError("ambiguousAccount");
}

const samePhoto = (a: ProfilePhoto | null, b: ProfilePhoto | null) =>
  a === b || (a !== null && b !== null && a.data === b.data && a.mediaType === b.mediaType && a.dim === b.dim);

/** The journal's file: its text, which a test can make unreadable or refuse to write. */
export interface FakeJournalFile {
  text: string | null;
  refuses: boolean;
}

/** Where the browser build keeps the journal's file: it lasts over a reload, as the core's file does over a restart. */
export const storedJournalKey = "fake.signUpJournal";

/** The journal's file in the web view's storage (fromUrl.ts). */
export function storedJournal(storage: Storage): FakeJournalFile {
  return {
    get text() {
      return storage.getItem(storedJournalKey);
    },
    set text(text: string | null) {
      if (text === null) storage.removeItem(storedJournalKey);
      else storage.setItem(storedJournalKey, text);
    },
    refuses: false,
  };
}

function journalStore(file: FakeJournalFile) {
  let lastRevision = -1;
  let currentId: string | null = null;
  const closed = new Set<string>();
  const clear = (id: string) => {
    if (currentId !== null && currentId !== id) return;
    if (file.refuses) throw new JournalError("writeFailed");
    file.text = null;
    closed.add(id);
    currentId = null;
    lastRevision = -1;
  };
  return {
    load(): Journal | null {
      if (file.text === null) return null;
      let journal: Journal;
      try {
        journal = JSON.parse(file.text) as Journal;
      } catch {
        throw new JournalError("unreadable");
      }
      if (journal?.version !== 1 || typeof journal.id !== "string") throw new JournalError("unreadable");
      currentId = journal.id;
      lastRevision = Math.max(lastRevision, journal.revision);
      if (isKept(journal)) return journal;
      try {
        clear(journal.id);
      } catch {
        // Not read again.
      }
      return null;
    },
    save(journal: Journal) {
      if (!isKept(journal) || closed.has(journal.id)) return;
      if (currentId === journal.id && journal.revision <= lastRevision) return;
      if (file.refuses) throw new JournalError("writeFailed");
      file.text = JSON.stringify(journal);
      currentId = journal.id;
      lastRevision = journal.revision;
    },
    clear,
    discardUnrestorable: () => clear(currentId ?? crypto.randomUUID()),
    discardAll() {
      if (file.refuses) throw new JournalError("writeFailed");
      file.text = null;
      currentId = null;
      lastRevision = -1;
    },
    import(text: string) {
      if (file.text !== null) return true;
      if (file.refuses) return false;
      file.text = text;
      return true;
    },
  };
}

function newForm() {
  return {
    displayName: "",
    photo: null as ProfilePhoto | null,
    phase: "editing" as SignUpPhase,
    failure: null as SignUpFailure | null,
    failures: 0,
    finished: false,
    resetting: false,
    restorationBlocked: false,
    journal: newJournal(),
    configured: false,
    identity: null as Account | null,
    existingProfile: null as UserProfile | null,
    uploadedPhotoUrl: null as string | null,
  };
}

type Form = ReturnType<typeof newForm>;

const submitting = ({ phase }: Form) =>
  phase === "creating" || phase === "finishingSetup" || phase === "uploadingPhoto" || phase === "savingProfile";
const busy = (form: Form) => submitting(form) || form.resetting;
const resetPending = (form: Form) => form.journal.stage === "resetting";

const transient = ["runtimeBusy", "runtimeStopping", "runtimeUnavailable", "RuntimeBusy", "RuntimeStopping"]
  .concat(["StorageBusy", "StorageClosed", "KeystoreUnavailable", "storageBusy", "storageClosed"]);

function errorCode(error: unknown): string | undefined {
  const known = commandErrorOf(error) as { code?: string } | null;
  return known?.code ?? (error as { code?: string } | null)?.code;
}

/** As the core's `make_note_to_self`: the note to self of a new profile, pinned, unless it has one. */
async function makeNoteToSelf(commands: Commands, { accountRef, accountIdHex }: Account) {
  const { scopeId } = await unwrap(commands.activateAccountScope(accountRef));
  const own = accountIdHex.toLowerCase();
  const ids: string[] = [];
  for (const view of ["chats", "archived"] as const) {
    ids.push(...(await unwrap(commands.chatListIds(scopeId, { view, filter: [] }))));
  }
  let found: { groupIdHex: string; pinned: boolean } | null = null;
  for (let at = 0; at < ids.length && !found; at += notePage) {
    const page = await unwrap(commands.groupMemberIdsPage(scopeId, ids.slice(at, at + notePage)));
    for (const { groupIdHex, memberIdsHex } of page) {
      if (found || memberIdsHex.length !== 1 || memberIdsHex[0]?.toLowerCase() !== own) continue;
      const chat = await unwrap(commands.presentedChatListRow(scopeId, groupIdHex));
      if (chat?.row.groupName === noteName) found = { groupIdHex, pinned: chat.row.pinned };
    }
  }
  if (!found) {
    const options = { description: null, initialImage: null, disappearingMessageSecs: 0 };
    try {
      const { created } = await unwrap(commands.createGroup(scopeId, noteName, [], options));
      if (!created) throw new Error("The note to self was not made.");
      found = { groupIdHex: created.groupIdHex, pinned: false };
    } catch (error) {
      // Made, though the answer says otherwise: never made again.
      const known = commandErrorOf(error);
      const made = known?.code === "CreatedGroupProjectionUnavailable" || known?.code === "CreatedGroupMemberReportUnavailable";
      if (!made) throw error;
      found = { groupIdHex: known.groupIdHex, pinned: false };
    }
  }
  if (!found.pinned) await unwrap(commands.setChatPinned(scopeId, found.groupIdHex, true));
}

export function createFakeSignUp(
  subscriptions: FakeSubscriptionState,
  commands: () => Commands,
  file: FakeJournalFile = { text: null, refuses: false },
) {
  const store = journalStore(file);
  let form = newForm();
  let forms = 0;
  let version = 0;
  let photos = 0;
  let restored = false;
  let presents = false;
  let leftInvite: SignUpInvite | null = null;
  let runs = 0;
  let cancelledThrough = 0;
  let edits = 0;
  let running = false;
  const subIds: string[] = [];

  const view = (): SignUpView => ({
    version: String(version),
    form: String(forms),
    displayName: form.displayName,
    hasValidName: displayName(form.displayName) !== null,
    photo: form.photo ? String(photos) : null,
    phase: form.phase,
    failure: form.failure,
    failures: form.failures,
    offersRetry: form.failure !== null && form.failure !== "tooLarge",
    finished: form.finished,
    resetting: form.resetting,
    busy: busy(form),
    submitting: submitting(form),
    submitted: requiresRecovery(form.journal),
    resetPending: resetPending(form),
    restorationBlocked: form.restorationBlocked,
    presents: presents && !form.finished,
    invite: form.journal.invite ?? leftInvite,
    held: form.finished ? null : (form.identity?.accountIdHex ?? form.journal.accountIdHex),
  });

  function changed() {
    version += 1;
    const shown = view();
    for (const subId of subIds) subscriptions.sendUpdate(subId, { latest: () => shown });
  }

  function fail(failure: SignUpFailure) {
    form.failure = failure;
    form.failures += 1;
  }

  function invalidateCompletionAfterEdits() {
    const { journal } = form;
    if (journal.stage !== "completed" && journal.stage !== "publishing") return;
    const same =
      journal.displayName === form.displayName &&
      samePhoto(journal.photo, form.photo) &&
      journal.uploadedPhotoUrl === form.uploadedPhotoUrl;
    if (!same) journal.stage = form.identity ? "setup" : "editing";
  }

  function checkpoint(stage?: Stage) {
    if (form.restorationBlocked) throw new JournalError("unreadable");
    invalidateCompletionAfterEdits();
    if (stage) form.journal.stage = stage;
    if (!isKept(form.journal)) return;
    form.journal = {
      ...form.journal,
      displayName: form.displayName,
      photo: form.photo,
      uploadedPhotoUrl: form.uploadedPhotoUrl,
      ...(form.identity && { accountRef: form.identity.accountRef, accountIdHex: form.identity.accountIdHex }),
      revision: form.journal.revision + 1,
    };
    store.save(form.journal);
  }

  function forgetEntries() {
    form.identity = null;
    form.existingProfile = null;
    form.uploadedPhotoUrl = null;
    form.journal = newJournal(form.journal.invite ?? null);
    form.displayName = "";
    form.photo = null;
    form.phase = "editing";
    try {
      store.save(form.journal);
    } catch {
      // The invite is in memory still; a restart loses it.
    }
  }

  function configure(saved: Journal | null, account: Account | null = null, profile: UserProfile | null = null) {
    if (form.configured) return;
    form.configured = true;
    if (!saved || !isKept(saved)) return;
    form.uploadedPhotoUrl = saved.uploadedPhotoUrl;
    form.identity = account;
    form.existingProfile = profile;
    form.displayName = saved.displayName;
    form.photo = saved.photo;
    form.journal = saved;
  }

  function save() {
    if (form.restorationBlocked || form.finished || busy(form)) return;
    try {
      checkpoint();
    } catch {
      fail("draftStorage");
    }
  }

  function replaceForm() {
    form = newForm();
    forms += 1;
    photos += 1;
  }

  // The steps, as the core takes them with MDK.
  const steps = {
    listAccounts: async (): Promise<Account[]> =>
      (await unwrap(commands().listAccounts())).accounts.map(({ label, accountIdHex, signedOut }) => ({
        accountRef: label,
        accountIdHex,
        signedOut,
      })),
    loadProfile: async (accountIdHex: string) => (await unwrap(commands().personProfile(accountIdHex))).profile,
    async removeAccount({ accountRef }: Account) {
      const { removed } = await unwrap(commands().removeAccountLocally(accountRef));
      if (!removed) throw new Error("The account is still here.");
    },
    async createIdentity(initial: UserProfile | null) {
      const { account, profile } = await unwrap(commands().createIdentity(initial));
      return { account: { accountRef: account.label, accountIdHex: account.accountIdHex, signedOut: false }, profile };
    },
    resumeSetup: async (accountRef: string) => void (await unwrap(commands().resumeAccountSetup(accountRef))),
    readiness: (accountRef: string) => unwrap(commands().accountSetupReadiness(accountRef)),
    uploadPhoto: (accountRef: string, { data, mediaType }: ProfilePhoto) =>
      unwrap(commands().uploadProfileImage(accountRef, data, mediaType)),
    publishProfile: async (accountRef: string, profile: UserProfile) =>
      void (await unwrap(commands().publishUserProfile(accountRef, profile))),
    makeNoteToSelf: (account: Account) => makeNoteToSelf(commands(), account),
  };

  /** One run: a submission or a start-over. */
  function runOf() {
    runs += 1;
    const number = runs;
    return () => {
      if (cancelledThrough >= number) throw new Cancelled();
    };
  }

  function phase(next: SignUpPhase) {
    form.phase = next;
    changed();
  }

  async function waitForSetup(account: Account, retry: boolean, check: () => void) {
    if (retry) {
      check();
      await steps.resumeSetup(account.accountRef);
    }
    const deadline = Date.now() + setupTimeout;
    for (;;) {
      check();
      const readiness = await steps.readiness(account.accountRef);
      check();
      if (readiness === "networkReady") return;
      if (readiness === "recoveryRequired" || Date.now() >= deadline) throw new Error("The setup did not come.");
      await new Promise((resolve) => setTimeout(resolve, Math.min(setupPoll, deadline - Date.now())));
    }
  }

  async function savePendingProfile(account: Account, check: () => void) {
    if (form.photo && form.uploadedPhotoUrl === null) {
      phase("uploadingPhoto");
      checkpoint("uploading");
      check();
      const url = imageUrl(await steps.uploadPhoto(account.accountRef, form.photo));
      if (url === null) throw new Error("The media server answered with an address that cannot be used.");
      form.uploadedPhotoUrl = url;
    }
    check();
    phase("savingProfile");
    checkpoint("publishing");
    check();
    const name = displayName(form.displayName);
    const existing = form.existingProfile;
    await steps.publishProfile(account.accountRef, {
      name,
      displayName: name,
      about: existing?.about ?? null,
      picture: form.uploadedPhotoUrl,
      banner: existing?.banner ?? null,
      nip05: existing?.nip05 ?? null,
      lud16: existing?.lud16 ?? null,
    });
  }

  function finish(account: Account) {
    phase("finishingSetup");
    checkpoint("completed");
    form.finished = true;
    return account;
  }

  async function noteAndFinish(account: Account, check: () => void) {
    phase("finishingSetup");
    check();
    await steps.makeNoteToSelf(account);
    check();
    return finish(account);
  }

  async function createAndFinish(check: () => void): Promise<Account> {
    const retry = form.identity !== null || form.journal.baselineAccountIds !== null;
    const publicationMayHaveCompleted = form.journal.stage === "publishing";
    check();
    if (!requiresRecovery(form.journal)) checkpoint("creating");
    if (!form.identity && form.journal.baselineAccountIds !== null) {
      const recovered = recoveredAccount(form.journal, await steps.listAccounts());
      if (recovered) {
        form.existingProfile = await steps.loadProfile(recovered.accountIdHex);
        form.identity = recovered;
      }
    }
    if (!form.identity) {
      phase("creating");
      if (form.journal.baselineAccountIds === null) {
        const accounts = await steps.listAccounts();
        form.journal.baselineAccountIds = accounts.map(({ accountIdHex }) => accountIdHex);
      }
      checkpoint("creating");
      check();
      const created = await steps.createIdentity(initialProfile(form.journal));
      form.identity = created.account;
      form.existingProfile = created.profile;
    }
    const account = form.identity;
    if (form.journal.stage === "completed") return finish(account);
    phase("finishingSetup");
    checkpoint(publicationMayHaveCompleted ? "publishing" : "setup");
    check();
    await waitForSetup(account, retry, check);
    check();
    if (publicationMayHaveCompleted) {
      const profile = await steps.loadProfile(account.accountIdHex);
      if (profile && matchesPublished(form.journal, profile)) return noteAndFinish(account, check);
    }
    const published = form.existingProfile !== null && matchesPublished(form.journal, form.existingProfile);
    if (!form.photo && form.uploadedPhotoUrl === null && published) return noteAndFinish(account, check);
    phase("savingProfile");
    await savePendingProfile(account, check);
    check();
    return noteAndFinish(account, check);
  }

  async function submit(): Promise<Account | null> {
    if (running || busy(form) || form.finished || form.restorationBlocked || resetPending(form)) return null;
    if (displayName(form.displayName) === null) return null;
    running = true;
    edits += 1;
    invalidateCompletionAfterEdits();
    const resumes = form.identity !== null || form.journal.baselineAccountIds !== null;
    form.phase = resumes ? "finishingSetup" : "creating";
    form.failure = null;
    changed();
    const check = runOf();
    try {
      return await createAndFinish(check);
    } catch (error) {
      const failed = form.phase;
      if (error instanceof Cancelled) {
        form.phase = "editing";
        return null;
      }
      form.phase = !form.identity
        ? "creationFailed"
        : failed === "finishingSetup"
          ? "setupFailed"
          : "profileSaveFailed";
      if (error instanceof JournalError && error.reason === "writeFailed") fail("draftStorage");
      else if (error instanceof JournalError) {
        form.restorationBlocked = true;
        fail("restore");
      } else if (errorCode(error) === "EventTooLarge") fail("tooLarge");
      else {
        const byPhase: Partial<Record<SignUpPhase, SignUpFailure>> = {
          creating: "creation",
          finishingSetup: "setup",
          uploadingPhoto: "photoUpload",
        };
        fail(byPhase[failed] ?? "profile");
      }
      return null;
    } finally {
      running = false;
      changed();
    }
  }

  async function startOver(): Promise<boolean> {
    if (busy(form) || form.finished || form.restorationBlocked) return false;
    edits += 1;
    form.resetting = true;
    form.failure = null;
    changed();
    const check = runOf();
    try {
      checkpoint("resetting");
      const journal = form.journal;
      form.identity = recoveredAccount(journal, await steps.listAccounts());
      checkpoint("resetting");
      if (form.identity) {
        check();
        await steps.removeAccount(form.identity);
      }
      store.clear(journal.id);
      forgetEntries();
      return true;
    } catch (error) {
      if (error instanceof JournalError && error.reason !== "writeFailed") {
        form.restorationBlocked = true;
        fail("restore");
      } else if (!(error instanceof Cancelled)) {
        fail("restart");
      }
      return false;
    } finally {
      form.resetting = false;
      changed();
    }
  }

  async function madeNote(account: Account) {
    try {
      await steps.makeNoteToSelf(account);
      return true;
    } catch {
      return false;
    }
  }

  function block(saved: Journal | null) {
    configure(saved);
    form.restorationBlocked = true;
    fail("restore");
    presents = true;
    photos += 1;
  }

  async function restoreJournal() {
    let saved: Journal | null;
    try {
      saved = store.load();
    } catch {
      block(null);
      return;
    }
    if (!saved) {
      configure(null);
      return;
    }
    try {
      let journal = saved;
      const account = recoveredAccount(journal, await steps.listAccounts());
      let profile = null;
      if (account && journal.stage !== "resetting") {
        journal = { ...journal, accountIdHex: account.accountIdHex, accountRef: account.accountRef };
        profile = await steps.loadProfile(account.accountIdHex);
        const readiness = await steps.readiness(account.accountRef);
        const published = profile !== null && matchesPublished(journal, profile);
        const done =
          journal.stage === "completed" ||
          (journal.stage === "publishing" && published && (await madeNote(account)));
        if (readiness === "networkReady" && done) {
          store.clear(journal.id);
          leftInvite = journal.invite ?? null;
          configure(null);
          return;
        }
      }
      journal = { ...journal, revision: journal.revision + 1 };
      store.save(journal);
      configure(journal, account, profile);
      presents = true;
      photos += 1;
    } catch (error) {
      const code = errorCode(error);
      if (code !== undefined && transient.includes(code)) throw error;
      block(saved);
    }
  }

  function setInvite(invite: SignUpInvite | null) {
    const before = form.journal.invite ?? null;
    if (before?.npub === invite?.npub && before?.token === invite?.token) return;
    if (invite === null && !requiresRecovery(form.journal)) {
      try {
        store.clear(form.journal.id);
      } catch {
        // An invite the next start leads to again.
      }
      form.journal = { ...newJournal(), displayName: form.displayName, photo: form.photo };
      return;
    }
    form.journal = { ...form.journal, invite, revision: form.journal.revision + 1 };
    if (form.restorationBlocked || busy(form)) return;
    try {
      checkpoint();
    } catch {
      // It is in memory: the sign-up still leads to the chat.
    }
  }

  async function prepare() {
    if (form.finished) {
      presents = false;
      replaceForm();
    }
    form.configured = true;
    // The user agreed to it; it is finished before anything else. A failed one waits for the user.
    const pending = !form.restorationBlocked && resetPending(form) && form.failure !== "restart";
    if (pending && !(await startOver())) return false;
    save();
    return true;
  }

  function close() {
    const open = form.phase === "editing" || form.phase.endsWith("Failed");
    if (!open || form.resetting) return false;
    presents = false;
    if (form.finished || (!isKept(form.journal) && !form.restorationBlocked)) replaceForm();
    return true;
  }

  function edit(name: string) {
    if (busy(form)) return false;
    form.displayName = name;
    edits += 1;
    const edit = edits;
    setTimeout(() => {
      if (edits !== edit || !isKept(form.journal) || form.restorationBlocked) return;
      save();
      changed();
    }, saveDelay);
    return true;
  }

  function setPhoto(photo: ProfilePhoto | null) {
    if (busy(form) || resetPending(form) || form.restorationBlocked || form.finished) return true;
    edits += 1;
    const before = { photo: form.photo, journal: form.journal, url: form.uploadedPhotoUrl };
    form.uploadedPhotoUrl = null;
    form.photo = photo;
    try {
      checkpoint();
    } catch {
      form.photo = before.photo;
      form.journal = before.journal;
      form.uploadedPhotoUrl = before.url;
      return false;
    }
    photos += 1;
    if (form.failure === "draftStorage") form.failure = null;
    if (photo === null && form.failure === "photoUpload") {
      form.failure = null;
      form.phase = "editing";
    }
    return true;
  }

  function entered(yes: boolean) {
    if (!form.finished || form.phase !== "finishingSetup") return false;
    if (yes) {
      try {
        store.clear(form.journal.id);
      } catch {
        // It says "completed", and the next start clears it.
      }
      return true;
    }
    form.finished = false;
    form.phase = "setupFailed";
    fail("setup");
    return true;
  }

  function discard() {
    if (!form.restorationBlocked || busy(form)) return false;
    try {
      store.discardUnrestorable();
    } catch {
      fail("restore");
      return false;
    }
    forgetEntries();
    form.restorationBlocked = false;
    form.failure = null;
    return true;
  }

  async function retryRestoration() {
    if (!form.restorationBlocked || running) return false;
    replaceForm();
    restored = false;
    presents = false;
    try {
      await restoreJournal();
      restored = true;
      return true;
    } catch {
      restored = true;
      presents = true;
      form.restorationBlocked = true;
      fail("restore");
      return false;
    }
  }

  async function answer(command: SignUpCommand): Promise<{ done: boolean; enter: Account | null }> {
    switch (command.type) {
      case "prepare":
        return { done: await prepare(), enter: null };
      case "close":
        return { done: close(), enter: null };
      case "edit":
        return { done: edit(command.displayName), enter: null };
      case "setPhoto":
        return { done: setPhoto(command.photo ?? null), enter: null };
      case "submit": {
        const enter = await submit();
        return { done: enter !== null, enter };
      }
      case "cancel":
        cancelledThrough = runs;
        return { done: true, enter: null };
      case "entered":
        return { done: entered(command.entered), enter: null };
      case "startOver":
        return { done: await startOver(), enter: null };
      case "discard":
        return { done: discard(), enter: null };
      case "retryRestoration":
        return { done: await retryRestoration(), enter: null };
      case "save":
        save();
        return { done: true, enter: null };
      case "holdInvite":
        setInvite(command.invite);
        return { done: true, enter: null };
      case "dropInvite":
        leftInvite = null;
        setInvite(null);
        return { done: true, enter: null };
    }
  }

  return {
    /** The journal's file, for a test. */
    file,
    import: (text: string) => store.import(text),
    /** Everything was erased. */
    forget() {
      try {
        store.discardAll();
      } catch {
        // The next erase's.
      }
      replaceForm();
      form.configured = true;
      restored = true;
      presents = false;
      leftInvite = null;
      cancelledThrough = runs;
      changed();
    },
    commands: {
      async openSignUp(channel: ChannelId): Promise<OpenResult<SignUpView>> {
        const opened = subscriptions.openSubscription(null, channel, view(), WINDOW_IN_FLIGHT);
        if (opened.status === "ok") subIds.push(opened.data.subId);
        return opened;
      },
      async restoreSignUp() {
        if (!restored) {
          try {
            await restoreJournal();
          } catch (error) {
            // Transient: the next read asks again.
            const known = commandErrorOf(error) ?? { code: "runtimeUnavailable" as const };
            return { status: "error" as const, error: known as CommandError };
          }
          restored = true;
          changed();
        }
        return ok(view());
      },
      async sendSignUp(command: SignUpCommand): Promise<SignUpAnswer> {
        const { done, enter } = await answer(command);
        changed();
        return {
          done,
          enter: enter && { accountRef: enter.accountRef, accountIdHex: enter.accountIdHex },
          view: view(),
        };
      },
      signUpPhoto: async () => form.photo,
    } satisfies Partial<Commands>,
  };
}

export type FakeSignUp = ReturnType<typeof createFakeSignUp>;
