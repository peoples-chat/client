// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise (shape): whitenoise-mac/whitenoise-mac/DebugSupport/FakeMarmotRuntime.swift,
// FakeMarmotFixtures.swift, FakeMarmotSubscriptions.swift (FakeEventHub) and FfiGates.swift.
// A back end in memory with the same interface, so every screen runs in a plain browser and in tests. What a command
// answers is in `areas/`; here is what a test can do to any command.
import type {
  Backend,
  CommandError,
  CommandName,
  Commands,
  EventName,
  EventPayload,
  FallibleCommandName,
  RuntimeError,
  RuntimePhase,
  UpdatesOff,
} from "../backend";
import { createFakeAccounts, type FakeAccounts } from "./accounts";
import { allCommands } from "./areas";
import { untouched } from "./areas/settings";
import { createFakeAttachments, type FakeAttachments, fakeAttachmentUrl, fakeGif } from "./attachments";
import { type FakeBackupFile, memoryBackups } from "./backups";
import { seedChats as usualChats } from "./chats";
import { type FakeContext, fail } from "./context";
import { createFakeConversations, type FakeConversations } from "./conversations";
import { createFakeDevices, type FakeDevices } from "./devices";
import { type Gate, openGate } from "../testing/gate";
import { createFakeGroups, type FakeGroups, seedGroups } from "./groups";
import { createFakeLibrary } from "./library";
import { createFakeSignUp, type FakeJournalFile } from "./signUp";
import { createFakeNetwork, type FakeNetwork } from "./network";
import { createFakeOnboarding, type FakeOnboarding } from "./onboarding";
import { fakeAvatarUrl } from "./people";
import { createFakeRemoteSigners, type FakeRemoteSigners } from "./remoteSigners";
import { createFakeCalls, type FakeCallControl } from "./areas/calls";
import { createFakeInvites, type FakeInviteControl } from "./areas/invites";
import { type FakeOwner, fakeLockSettings } from "./areas/lock";
import { createFakeRadio, type FakeRadioControl } from "./areas/radio";
import { type FakeShare, fakeShare } from "./areas/share";
import { createFakeUpdates, type FakeUpdateAnswer, type FakeUpdatesControl } from "./areas/updates";
import { createFakeRoot, type FakeChoiceFile, type FakeSetupMachines } from "./root";
import { createFakeRuntime } from "./runtime";
import { createFakeSafety, type FakeSafety } from "./safety";
import { createFakeStorage, type FakeStorage } from "./storage";
import { createFakeSubscriptions, type FakeSubscriptions } from "./subscriptions";

export { fakeAccount, fakeAttention } from "./accounts";
export {
  FAKE_ANSWER_MS,
  FAKE_CONNECT_MS,
  type FakeCallScenario,
  fakeCallScenarios,
} from "./areas/calls";
export { fakeCostlyKey, fakeKeyPassword, fakeOpenedKey, fakeProtectedKey } from "./areas/key_export";
export { fakeFileDialog } from "./areas/media_write";
export { fakePhone, fakePush } from "./areas/phone";
export { FAKE_CURRENT_VERSION, type FakeUpdateAnswer, type FakeUpdatesControl } from "./areas/updates";
export { FAKE_OTHER_PORT, FAKE_RADIO_PORT, fakeRadio } from "./areas/radio";
export { fail, ok } from "./context";
export { type FakeLinkedDeviceChat, fakeLinkCode, fakeLinkedDevice, fakeSignIn } from "./devices";
export { fakePeople } from "./fixtures";
export type { Gate } from "../testing/gate";
export { fakeOnboarding, fakeOnboardingProposal, fakeOnboardingStep } from "./onboarding";
export type { FakeSetup } from "./plans";
export { fakeNip46Permissions, fakeRemoteSignerStatus } from "./remoteSigners";

export interface FakeBackend
  extends Backend,
    FakeSubscriptions,
    FakeAccounts,
    FakeAttachments,
    FakeConversations,
    FakeGroups,
    FakeDevices,
    FakeOnboarding,
    FakeSafety,
    FakeNetwork,
    FakeRemoteSigners,
    FakeStorage {
  /** The photo picker, a phone's or the Mac's, or null where there is none: what it gives, and how long its copies take. */
  photosPicker: FakeShare | null;
  /** Whoever holds the device, as the app lock asks for them: the reasons asked with, and an answer to give. */
  owner: FakeOwner;
  /** Sends an event to the listeners, as the Rust side would. One sent before anyone listens is lost, as there. */
  emit<Name extends EventName>(name: Name, payload: EventPayload<Name>): void;
  /** The arguments of every call of a command, in order, also of those that wait or fail. */
  calls<Name extends CommandName>(name: Name): Parameters<Commands[Name]>[];
  /** Makes the next calls of a command answer with this error. Several are answered in order. */
  fail(name: FallibleCommandName, error: CommandError, times?: number): void;
  /** Makes the next calls of a command throw, as when Tauri refuses a call. */
  refuse(name: CommandName, times?: number): void;
  /** Makes the calls of a command wait until `release()`. What they answer is decided after that. */
  hold(name: CommandName): Gate;
  /** The gate the calls of a command wait at, as `hold` or the page's address made it: a test can release it. */
  gate(name: CommandName): Gate | undefined;
  /** Moves the runtime to `phase` and tells the listeners. `error` is why it is `failed`. */
  setRuntimePhase(phase: RuntimePhase, error?: RuntimeError): void;
  /** Makes the next `startRuntime` fail with `error`. */
  failNextStart(error: RuntimeError): void;
  /**
   * Messages of the active account's chat disappear by their timer, as the sweep removes them: the open windows are not
   * told, and `messagesExpired` names the chat.
   */
  expireMessages(groupIdHex: string, messageIdHexes: string[]): void;
  /** While they are held, installs of emoji sets stay under way. They finish when they are no longer held. */
  holdInstalls(held: boolean): void;
  /** The next uploads of media messages on their way fail with these errors, one each (#1080). */
  failNextOutgoing(...errors: CommandError[]): void;
  /**
   * While they are held, uploads of media messages on their way stop after their first quarter, and texts wait to be sent. They
   * go on when no longer held.
   */
  holdOutgoing(held: boolean): void;
  /** The next retry of a message relays refused publishes it, as relays that take it again would. */
  deliverNextRetry(): void;
  /** While they are held, the attempts of a retry wait. They go on when no longer held. */
  holdRetries(held: boolean): void;
  /** The sign-up journal's file, as the core keeps it (signUp.ts). */
  signUpJournal: FakeJournalFile;
  /** Which account was open, and whether the user is to choose, as the core keeps it for the next start (root.ts). */
  sessionChoice: FakeChoiceFile;
  /** The computer's USB ports and the radio on one (areas/radio.ts). */
  radio: FakeRadioControl;
  /** The other person of the active account's calls, and the media that is not there yet (areas/calls.ts). */
  calling: FakeCallControl;
  /** Somebody opening one of the active account's invite links (areas/invites.ts). */
  inviting: FakeInviteControl;
  /** The updater of the direct downloads: what its checks find, and its failures (areas/updates.ts). */
  updates: FakeUpdatesControl;
}

type Call = (...args: unknown[]) => Promise<unknown>;

export function createFakeBackend(
  overrides: Partial<Commands> = {},
  {
    seedChats = usualChats,
    phone = null,
    fileDialog = null,
    computer = "macos",
    // Its copies take a moment, as a video's do.
    macPhotos = fakeShare({ copyMs: 800 }),
    updateAnswers = [],
    updatesOff = null,
    signUpJournal,
    sessionChoice,
    backups = memoryBackups(),
  }: Partial<Pick<FakeContext, "seedChats" | "phone" | "fileDialog" | "computer">> & {
    /** The Photos picker of the app on a Mac (`fileDialog` set, `computer` macos): what it gives, and what it was asked. */
    macPhotos?: FakeShare;
    /** What the updater's checks find, in order (areas/updates.ts). */
    updateAnswers?: FakeUpdateAnswer[];
    /** Why a computer has no updater: a store build, no key, a .deb, a proxy. A phone never has one. */
    updatesOff?: UpdatesOff | null;
    /** The sign-up journal's file (signUp.ts); at first one in memory. */
    signUpJournal?: FakeJournalFile;
    /** Where the remembered account is kept (root.ts); at first in memory. */
    sessionChoice?: FakeChoiceFile;
    /** Where what is known of the backups is kept (backups.ts); at first in memory. */
    backups?: FakeBackupFile;
  } = {},
): FakeBackend {
  const listeners = new Map<EventName, Set<(payload: never) => void>>();
  const calls = new Map<CommandName, unknown[][]>();
  const gates = new Map<CommandName, Gate>();
  const failures = new Map<CommandName, { answer: () => unknown; times: number }[]>();

  const lockHears: FakeContext["lockHears"] = {};
  const owner: FakeOwner = { asked: [], confirms: null };
  const emit: FakeContext["emit"] = (name, payload) => {
    // The system tells the core of the scene, and the lock hears it before any page does.
    if (name === "scenePhaseChanged") lockHears.scene?.((payload as EventPayload<"scenePhaseChanged">).change);
    // The root hears of the accounts before any page does, and follows the runtime as the core does.
    if (name === "accountsChanged") root.accountsChanged((payload as EventPayload<"accountsChanged">).list);
    if (name === "runtimeStateChanged") root.runtimeChanged((payload as EventPayload<"runtimeStateChanged">).state);
    for (const handler of [...(listeners.get(name) ?? [])]) (handler as (value: typeof payload) => void)(payload);
  };

  const runtime = createFakeRuntime((name, payload) => {
    emit(name, payload);
    if (runtime.state().phase !== "running") subscriptions.endAll();
  });
  const subscriptions = createFakeSubscriptions(runtime);
  const setupMachines: FakeSetupMachines = {};
  const root = createFakeRoot(emit, () => commands, setupMachines, runtime, sessionChoice);
  const accounts = createFakeAccounts(emit, subscriptions);
  // An account without chats (a new install) has no groups either: a chat started with somebody is a new one.
  const groups = createFakeGroups(
    (updated) => emit("groupStateUpdated", updated),
    (accountIdHex) => (seedChats(accountIdHex).length === 0 ? [] : seedGroups(accountIdHex)),
  );
  const devices = createFakeDevices(emit, accounts, subscriptions);
  const conversations = createFakeConversations(subscriptions, groups, seedChats);
  const attachments = createFakeAttachments(subscriptions, conversations);
  const onboarding = createFakeOnboarding();
  const safety = createFakeSafety(subscriptions);
  const network = createFakeNetwork(subscriptions);
  const storage = createFakeStorage(subscriptions);
  const remoteSigners = createFakeRemoteSigners();
  const kept: FakeContext["kept"] = {
    erasing: false,
    originals: new Map(),
    names: new Map(),
    namesChanged: [],
    hidden: new Map(),
    settings: untouched,
    settingsChanged: [],
    backups,
  };
  const radio = createFakeRadio(subscriptions, phone, conversations, emit, computer, kept.names);
  const calling = createFakeCalls(
    subscriptions,
    conversations,
    seedChats,
    emit,
    phone !== null,
    (accountIdHex, groupIdHex) => groups.of(accountIdHex).find((group) => group.groupIdHex === groupIdHex)?.memberIds ?? [],
  );

  // As the Rust side: a phone's build has no updater; its store updates it.
  const updates = createFakeUpdates(emit, { off: phone === null ? updatesOff : "notInBuild", answers: updateAnswers });
  const invites = createFakeInvites(emit, accounts, groups, () => subscriptions.active()?.accountIdHex);

  function failNext(name: CommandName, times: number, answer: () => unknown) {
    failures.set(name, [...(failures.get(name) ?? []), { answer, times }]);
  }

  function wrapped(name: CommandName, command: Call): Call {
    return async (...args) => {
      calls.set(name, [...(calls.get(name) ?? []), args]);
      await gates.get(name)?.pass();
      const queue = failures.get(name) ?? [];
      const failure = queue[0];
      if (!failure) return command(...args);
      failure.times -= 1;
      if (failure.times <= 0) queue.shift();
      return failure.answer();
    };
  }

  const released: (() => void)[] = [];
  const installs: FakeContext["installs"] = { held: false, onRelease: (handler) => void released.push(handler) };
  const outgoing: FakeContext["outgoing"] = {
    failures: [],
    held: false,
    waiting: [],
    onTheWay: () => [],
    changed: [],
    retried: new Map(),
    retries: { delivers: 0, held: false, waiting: [] },
  };
  const context: FakeContext = {
    emit,
    runtime,
    accounts,
    onboarding,
    subscriptions,
    conversations,
    groups,
    devices,
    remoteSigners,
    attachments,
    safety,
    network,
    storage,
    radio,
    calling,
    invites,
    library: createFakeLibrary(subscriptions),
    signUp: createFakeSignUp(subscriptions, () => commands, signUpJournal),
    root,
    setupMachines,
    erased: [],
    kept,
    lockSettings: fakeLockSettings(),
    owner,
    lockHears,
    networkHears: {},
    installs,
    outgoing,
    phone,
    computer,
    fileDialog: phone === null ? fileDialog : null,
    // A phone's picker; the app on a Mac has the Photos picker besides its open panel; Windows and Linux only the panel.
    photosPicker: phone?.share ?? (fileDialog !== null && computer === "macos" ? macPhotos : null),
    updates,
    seedChats,
    commands: () => commands,
  };
  const commands = Object.fromEntries(
    Object.entries({ ...allCommands(context), ...overrides }).map(([name, command]) => [
      name,
      wrapped(name as CommandName, command as Call),
    ]),
  ) as unknown as Commands;

  return {
    owner,
    commands,
    photosPicker: context.photosPicker,
    updates,
    signUpJournal: context.signUp.file,
    sessionChoice: root.file,
    async listen(name, handler) {
      const handlers = listeners.get(name) ?? new Set();
      listeners.set(name, handlers);
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    emit,
    calls: <Name extends CommandName>(name: Name) => [...(calls.get(name) ?? [])] as Parameters<Commands[Name]>[],
    fail: (name, error, times = 1) =>
      failNext(name, times, () => {
        // As the core, which keeps that an erase was begun before anything of it can fail.
        if (name === "eraseAppData") context.kept.erasing = true;
        return fail(error);
      }),
    refuse: (name, times = 1) =>
      failNext(name, times, () => {
        throw new Error("The back end refused the call.");
      }),
    hold(name) {
      const gate = openGate();
      gates.set(name, gate);
      return gate;
    },
    gate: (name) => gates.get(name),
    setRuntimePhase: runtime.setPhase,
    failNextStart: runtime.failNextStart,
    setAccounts: accounts.setAccounts,
    changeAccount: accounts.changeAccount,
    unlinkAccount: accounts.unlinkAccount,
    setAccountUnread: accounts.setAccountUnread,
    receiveMessage: conversations.receiveMessage,
    receiveEvent: conversations.receiveEvent,
    removeMessage: conversations.removeMessage,
    expireMessages(groupIdHex, messageIdHexes) {
      const accountIdHex = conversations.expire(groupIdHex, messageIdHexes);
      emit("messagesExpired", { accountIdHex, groupIdsHex: [groupIdHex] });
    },
    setUnread: conversations.setUnread,
    failNextSend: conversations.failNextSend,
    holdDiscards: conversations.holdDiscards,
    receivePollVote: conversations.receivePollVote,
    holdInstalls(held) {
      installs.held = held;
      if (!held) for (const release of released) release();
    },
    failNextOutgoing(...errors) {
      outgoing.failures.push(...errors);
    },
    deliverNextRetry() {
      outgoing.retries.delivers += 1;
    },
    holdRetries(held) {
      outgoing.retries.held = held;
      if (!held) for (const release of outgoing.retries.waiting.splice(0)) release();
    },
    holdOutgoing(held) {
      outgoing.held = held;
      if (!held) for (const release of outgoing.waiting.splice(0)) release();
    },
    setMemberStatus: groups.setMemberStatus,
    setGroupAdmins: groups.setGroupAdmins,
    setAttachment: attachments.setAttachment,
    holdDownloads: attachments.holdDownloads,
    lendHandoff: attachments.lendHandoff,
    setGroupLifecycle: groups.setGroupLifecycle,
    setQuarantinedGroups: groups.setQuarantinedGroups,
    commitLeave: groups.commitLeave,
    setInvited: groups.setInvited,
    setDevices: devices.setDevices,
    hearUnlink: devices.hearUnlink,
    setOnboarding: onboarding.setOnboarding,
    clipboard: onboarding.clipboard,
    setBlockedUsers: safety.setBlockedUsers,
    receiveReport: safety.receiveReport,
    setModerationReporting: safety.setModerationReporting,
    setRecoveryStatus: safety.setRecoveryStatus,
    setDiagnosticsConsent: safety.setDiagnosticsConsent,
    radio: radio.control,
    calling: calling.control,
    inviting: invites.control,
    setRelayStatus: network.setRelayStatus,
    unpublishRelayList: network.unpublishRelayList,
    setPushServer: network.setPushServer,
    setRemoteSignerUser: remoteSigners.setRemoteSignerUser,
    askRemoteSignerApproval: remoteSigners.askRemoteSignerApproval,
    setRemoteSignerStatus: remoteSigners.setRemoteSignerStatus,
    setRetainedAttachments: storage.setRetainedAttachments,
    setStorageUsage: storage.setStorageUsage,
    channel: subscriptions.channel,
    avatarUrl: fakeAvatarUrl,
    stickerUrl: (scopeId, pictureId) => fakeAvatarUrl(`${scopeId}/${pictureId}`),
    attachmentUrl: fakeAttachmentUrl,
    async remoteGif() {
      return { bytes: fakeGif(), width: 64, height: 36 };
    },
    openSubscription: subscriptions.openSubscription,
    sendUpdate: subscriptions.sendUpdate,
    failSubscription: subscriptions.failSubscription,
    endSubscription: subscriptions.endSubscription,
    openSubscriptions: subscriptions.openSubscriptions,
  };
}
