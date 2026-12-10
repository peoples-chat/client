// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Devices/DeviceLinkStore.swift, and
// whitenoise-mac/whitenoise-mac/Features/Devices/DeviceUnlinkMonitor.swift (the notice's queue) and
// ProfileLinkRequestsMonitor.swift (the other profiles' requests)
// The active account's linked devices, link requests, sign-ins and compromise warning, as MDK says them. MDK owns every
// decision: this reads again when MDK says something changed, and takes the user's choices back to it. One for the app.
import type {
  Backend,
  ChatHistoryImportState,
  CompromiseWarningItem,
  DeviceLinkPrompt,
  DeviceLinkSnapshot,
  DevicesPart,
  LinkedDevice,
  LinkedDeviceChats,
  SignInResponse,
  UnrecognizedSignIn,
} from "../../backend/backend";
import { commandErrorOf } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { deviceGroupRefusal } from "../../i18n/userFacingError";
import {
  type AttentionBanner,
  attentionBanner,
  newDeviceStep,
  type OtherProfileRequest,
  pendingPrompts,
  promptToPresent,
  shouldOfferNewDeviceLink,
  unlinkedAccounts,
  warnsAboutPendingLink,
} from "./presentation";

export interface DeviceScope {
  scopeId: string;
  accountIdHex: string;
}

export type DeviceSheet =
  /** On a device that is signed in: approve a new device's request. */
  | { type: "approve"; promptId: string }
  /** Ask a device that is signed in to link this one. */
  | { type: "linkThisDevice" }
  /** On a device that is signed in: how to add a new one that signed in with the key, waiting for its request. */
  | { type: "addDevice" }
  /**
   * On a device that is signed in: Link a new device, by code (docs/device-linking-protocol.md, flows A and B). A request
   * of a new device that signed in with its key takes its place, unless a link by code runs.
   */
  | { type: "codeLink" }
  /**
   * On a new device that a link by code signed in: how far its chats came over, then what came over (#424, UI spec U35).
   * A link from Link to another device ends in the same summary inside its own sheet.
   */
  | { type: "linkSummary" };

export interface DeviceLinksState {
  scope: DeviceScope | null;
  /** False before the first read, and when this build cannot link devices. */
  available: boolean;
  snapshot: DeviceLinkSnapshot | null;
  /** Null until read. Empty: this device is not linked. */
  devices: LinkedDevice[] | null;
  /** The first read of the devices failed; nothing was shown. */
  devicesError: unknown;
  chatsClosedToLinkedDevices: number;
  /** Chat by chat, whether all the account's devices are in it, and why none can be added where none can. Null until read. */
  linkedDeviceChats: LinkedDeviceChats | null;
  leftoverChats: number;
  startedFresh: boolean;
  signIns: UnrecognizedSignIn[] | null;
  signInsError: unknown;
  compromiseWarning: CompromiseWarningItem[];
  keyPackageRefreshOverdue: boolean;
  /** The chats whose history another device brings or brought, by group id. */
  historyImports: Readonly<Record<string, ChatHistoryImportState>>;
  sheet: DeviceSheet | null;
  /** Requests waiting for the other signed-in profiles, in the order of the accounts. */
  otherRequests: OtherProfileRequest[];
  /** The profile whose "unlinked" notice is on screen. */
  unlinked: string | null;
  /**
   * The active account, once something needs its devices: a screen that shows them, a request that waits, or an event of
   * MDK about them. Only then is its scope opened for this store.
   */
  wanted: string | null;
  /** The account whose setup finished on this device in this launch: this is its new device. */
  setupFinished: string | null;
  /** "Signed in on another device?" was answered. */
  newDeviceOfferDismissed: boolean;
}

type Kept = "sheet" | "otherRequests" | "unlinked" | "wanted" | "setupFinished" | "newDeviceOfferDismissed";

const empty: Omit<DeviceLinksState, Kept> = {
  scope: null,
  available: false,
  snapshot: null,
  devices: null,
  devicesError: null,
  chatsClosedToLinkedDevices: 0,
  linkedDeviceChats: null,
  leftoverChats: 0,
  startedFresh: false,
  signIns: null,
  signInsError: null,
  compromiseWarning: [],
  keyPackageRefreshOverdue: false,
  historyImports: {},
};

const parts: DevicesPart[] = ["link", "devices", "signIns", "compromise", "keyPackage", "historyImports", "chats"];

/** MDK's refusal of a build without device groups. */
const isUnsupported = (error: unknown) => {
  const known = commandErrorOf(error);
  const reason = known && deviceGroupRefusal(known);
  return reason === "pairing_unsupported" || reason === "roster_unsupported";
};

const isBusy = (error: unknown) => {
  const known = commandErrorOf(error);
  return known !== undefined && deviceGroupRefusal(known) === "device_group_busy";
};

export function createDeviceLinks(backend: Backend) {
  const { commands } = backend;
  let state: DeviceLinksState = {
    ...empty,
    sheet: null,
    otherRequests: [],
    unlinked: null,
    wanted: null,
    setupFinished: null,
    newDeviceOfferDismissed: false,
  };
  /** The flow opened from the offer starts the link itself, once. */
  let startsLinkOnPresent = false;
  /** A link by code runs on Link a new device: its own pairing request is compared by the devices (6.7), not shown. */
  let holdsRequests = false;
  /** The account whose link by code handed over to the user's comparison of MDK's emoji: its flow opens once it is bound. */
  let compareAfterBind: string | null = null;
  /** The account a link by code just signed in: the summary of its chats opens once it is bound. */
  let summaryAfterBind: string | null = null;
  /** The active account, and the signed-in accounts in their order. */
  let active: string | null = null;
  let order: string[] = [];
  const listeners = new Set<() => void>();
  /** The latest read of each part; an older one that answers later is dropped. */
  const tickets = new Map<DevicesPart | "requests", number>();
  let ticket = 0;
  let dismissedPromptIds = new Set<string>();
  const dismissedOtherPromptIds = new Set<string>();
  /** A request of another profile to present once that profile is the active one. */
  let promptAfterSwitch: OtherProfileRequest | null = null;
  /** The name the user gave this device while approving its first link, given once its device group lists it. */
  let pendingOwnLabel: string | null = null;
  let applyingOwnLabel = false;
  /** The "unlinked" notices waiting after the one on screen, and the profiles raised in this launch. */
  let unlinkedQueue: string[] = [];
  const raisedUnlinked = new Set<string>();

  function set(change: Partial<DeviceLinksState>) {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  }

  const presentedPromptId = () => (state.sheet?.type === "approve" ? state.sheet.promptId : null);

  /** Whether a read or an action begun in `scope` still speaks for the screen. */
  const current = (scope: DeviceScope) => state.scope?.scopeId === scope.scopeId;

  function updatePromptPresentation() {
    // A request never replaces the new device's flow; Add a New Device waits for one, and Link a new device makes way
    // for one unless its link by code runs.
    const { sheet } = state;
    const givesWay = sheet?.type === "addDevice" || sheet?.type === "codeLink";
    if (sheet !== null && !givesWay && presentedPromptId() === null) return;
    if (sheet?.type === "codeLink" && holdsRequests) return;
    const next = promptToPresent(state.snapshot?.prompts ?? [], presentedPromptId(), dismissedPromptIds);
    if (next !== presentedPromptId() && (next !== null || !givesWay)) {
      set({ sheet: next === null ? null : { type: "approve", promptId: next } });
    }
  }

  function apply(snapshot: DeviceLinkSnapshot) {
    set({ snapshot });
    const request = promptAfterSwitch;
    if (request && request.accountIdHex === state.scope?.accountIdHex) {
      promptAfterSwitch = null;
      if (snapshot.prompts.some(({ promptId }) => promptId === request.promptId)) {
        present({ type: "approve", promptId: request.promptId });
      }
    }
    updatePromptPresentation();
  }

  function present(sheet: DeviceSheet) {
    if (sheet.type === "approve") dismissedPromptIds.delete(sheet.promptId);
    set({ sheet });
  }

  /**
   * `chats` comes often (docs/devices.md): one read at a time, and one more after it when it came again meanwhile, as
   * ClosedChatsViewModel.requestReload does.
   */
  let chatsReading: Promise<void> | null = null;
  let chatsAgain = false;
  function read(part: DevicesPart): Promise<void> {
    if (part !== "chats") return readPart(part);
    if (chatsReading) {
      chatsAgain = true;
      return chatsReading;
    }
    chatsReading = (async () => {
      try {
        do {
          chatsAgain = false;
          await readPart("chats");
        } while (chatsAgain);
      } finally {
        chatsReading = null;
      }
    })();
    return chatsReading;
  }

  async function readPart(part: DevicesPart) {
    const scope = state.scope;
    if (!scope) return;
    const mine = ++ticket;
    tickets.set(part, mine);
    const still = () => tickets.get(part) === mine && current(scope);
    const { scopeId } = scope;
    try {
      switch (part) {
        case "link": {
          const snapshot = await unwrap(commands.deviceLinkSnapshot(scopeId));
          if (still()) {
            set({ available: true });
            apply(snapshot);
          }
          break;
        }
        case "devices": {
          const devices = await unwrap(commands.linkedDevices(scopeId));
          // These have no event of their own; a failure of one says nothing.
          const [leftover, fresh] = await Promise.all([
            unwrap(commands.removedDeviceLeftoverChats(scopeId)).catch(() => 0),
            unwrap(commands.startedFresh(scopeId)).catch(() => false),
          ]);
          if (!still()) return;
          set({
            available: true,
            devices,
            devicesError: null,
            leftoverChats: leftover,
            startedFresh: fresh,
          });
          await applyPendingOwnLabel(scope);
          break;
        }
        case "signIns": {
          const signIns = await unwrap(commands.unrecognizedSignIns(scopeId));
          if (still()) set({ signIns, signInsError: null });
          break;
        }
        case "compromise": {
          const compromiseWarning = await unwrap(commands.compromiseWarning(scopeId));
          if (still()) set({ compromiseWarning });
          break;
        }
        case "keyPackage": {
          const keyPackageRefreshOverdue = await unwrap(commands.keyPackageRefreshOverdue(scopeId));
          if (still()) set({ keyPackageRefreshOverdue });
          break;
        }
        case "chats": {
          // docs/devices.md: both are read again on `chats`. A read that fails keeps what was shown.
          const [linkedDeviceChats, closed] = await Promise.all([
            unwrap(commands.linkedDeviceChats(scopeId)).catch(() => state.linkedDeviceChats),
            unwrap(commands.chatsClosedToLinkedDevices(scopeId)).catch(() => state.chatsClosedToLinkedDevices),
          ]);
          if (still()) set({ linkedDeviceChats, chatsClosedToLinkedDevices: closed });
          break;
        }
        case "historyImports": {
          const imports = await unwrap(commands.chatHistoryImports(scopeId));
          if (still()) set({ historyImports: Object.fromEntries(imports.map(({ groupIdHex, state }) => [groupIdHex, state])) });
          break;
        }
      }
    } catch (error) {
      if (!still()) return;
      if (isUnsupported(error)) set({ available: false });
      // What was shown stays: a failed read is no sign that it went.
      else if (part === "devices" && state.devices === null) set({ devicesError: error });
      else if (part === "signIns" && state.signIns === null) set({ signInsError: error });
    }
  }

  /** Names this device once the list has it and it has no name yet. A busy device group keeps it for the next change. */
  async function applyPendingOwnLabel(scope: DeviceScope) {
    const label = pendingOwnLabel;
    const me = state.devices?.find(({ isThisDevice }) => isThisDevice);
    if (label === null || applyingOwnLabel || !me) return;
    if (me.label.trim() !== "") {
      pendingOwnLabel = null;
      return;
    }
    applyingOwnLabel = true;
    const finish = () => {
      if (current(scope) && pendingOwnLabel === label) pendingOwnLabel = null;
    };
    try {
      await unwrap(commands.renameLinkedDevice(scope.scopeId, me.slotIdHex, label));
      finish();
    } catch (error) {
      if (!isBusy(error)) finish();
    } finally {
      applyingOwnLabel = false;
    }
  }

  async function readRequests() {
    const mine = ++ticket;
    tickets.set("requests", mine);
    try {
      const requests = await unwrap(commands.deviceLinkRequests());
      if (tickets.get("requests") !== mine) return;
      // A request of the active account is compared in its scope.
      if (active !== null && requests.some(({ accountIdHex }) => accountIdHex === active)) links.want(active);
      const otherRequests = requests
        .filter(({ accountIdHex }) => accountIdHex !== active && order.includes(accountIdHex))
        .sort((a, b) => order.indexOf(a.accountIdHex) - order.indexOf(b.accountIdHex))
        .flatMap(({ accountIdHex, promptIds }) => promptIds.map((promptId) => ({ accountIdHex, promptId })));
      set({ otherRequests });
    } catch {
      // An account that cannot be read keeps the requests it had.
    }
  }

  /** The scope the action acts in, captured when it starts. */
  function actionScope(): DeviceScope {
    const scope = state.scope;
    if (!scope) throw new Error("No account is open");
    return scope;
  }

  /** Runs a command of the account, then reads again what it changed: an event may have brought something newer. */
  async function act(run: (scopeId: string) => Promise<unknown>, ...after: DevicesPart[]) {
    const scope = actionScope();
    await run(scope.scopeId);
    if (current(scope)) await Promise.all(after.map(read));
  }

  function raiseUnlinked(accountIdHex: string) {
    raisedUnlinked.add(accountIdHex);
    if (state.unlinked === accountIdHex || unlinkedQueue.includes(accountIdHex)) return;
    if (state.unlinked === null) set({ unlinked: accountIdHex });
    else unlinkedQueue = [...unlinkedQueue, accountIdHex];
  }

  const links = {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /**
     * Follows the active account. A new scope of the same account keeps the open sheet: the user may have left the app
     * while linking, and the sheet then shows how MDK went on.
     */
    async bind(scope: DeviceScope | null) {
      if (scope?.scopeId === state.scope?.scopeId) return;
      const sameAccount = scope !== null && scope.accountIdHex === state.scope?.accountIdHex;
      if (!sameAccount) {
        dismissedPromptIds = new Set();
        pendingOwnLabel = null;
        startsLinkOnPresent = false;
      }
      tickets.clear();
      set({
        ...empty,
        ...(sameAccount && { devices: state.devices }),
        scope,
        sheet: sameAccount ? state.sheet : null,
      });
      if (scope !== null && scope.accountIdHex === compareAfterBind) {
        compareAfterBind = null;
        present({ type: "linkThisDevice" });
      } else if (scope !== null && scope.accountIdHex === summaryAfterBind) {
        summaryAfterBind = null;
        if (state.sheet === null) present({ type: "linkSummary" });
      }
      if (scope) await links.refresh();
    },

    /** Reads everything again. */
    async refresh() {
      await Promise.all([...parts.map(read), readRequests()]);
    },

    /** The active account and the signed-in ones, in their order, as the session has them. */
    async follow(activeAccountIdHex: string | null, accountIds: readonly string[]) {
      const switched = activeAccountIdHex !== active;
      active = activeAccountIdHex;
      order = [...accountIds];
      if (switched && state.wanted !== active) set({ wanted: null });
      await readRequests();
    },

    /** Something needs the active account's devices: its scope is opened for them. */
    want(accountIdHex: string) {
      if (state.wanted !== accountIdHex) set({ wanted: accountIdHex });
    },

    /** What `devicesChanged` says changed. Another account's link requests are read with the others'. */
    async changed(accountIdHex: string, part: DevicesPart) {
      if (accountIdHex === active) links.want(accountIdHex);
      if (accountIdHex === state.scope?.accountIdHex) await read(part);
      if (part === "link") await readRequests();
    },

    /** The accounts changed: requests come and go with them, and a profile may have been unlinked meanwhile. */
    async accountsChanged() {
      await Promise.all([readRequests(), links.remindUnlinked()]);
    },

    // The new device, after its setup

    /** The setup of that account finished on this device: it is the new one, and is offered linking. */
    noteSetupFinished(accountIdHex: string) {
      set({ setupFinished: accountIdHex, newDeviceOfferDismissed: false });
      links.want(accountIdHex);
    },
    dismissNewDeviceOffer() {
      if (!state.newDeviceOfferDismissed) set({ newDeviceOfferDismissed: true });
    },
    /** "Link This Device" on the offer: opens the flow, which starts the link. */
    linkFromNewDeviceOffer() {
      startsLinkOnPresent = true;
      set({ newDeviceOfferDismissed: true });
      present({ type: "linkThisDevice" });
    },
    /**
     * A link by code signed this device in, and the devices could not compare MDK's emoji themselves (6.7 step 5): Link
     * This Device opens on that account, with the pairing that runs, once its scope is open.
     */
    compareAfterCodeLink(accountIdHex: string) {
      links.want(accountIdHex);
      if (state.scope?.accountIdHex === accountIdHex) present({ type: "linkThisDevice" });
      else compareAfterBind = accountIdHex;
    },
    /** A link by code signed this device in to that account and opened its chats: the summary of its chats follows. */
    linkedByCode(accountIdHex: string) {
      links.want(accountIdHex);
      if (state.scope?.accountIdHex !== accountIdHex) summaryAfterBind = accountIdHex;
      else if (state.sheet === null) present({ type: "linkSummary" });
    },
    /** Whether the flow just opened should start the link itself, once. */
    consumeStartsLinkOnPresent() {
      const starts = startsLinkOnPresent;
      startsLinkOnPresent = false;
      return starts;
    },

    // The sheets

    present,
    /**
     * While a link by code runs on Link a new device, requests wait behind it. When it ends, or hands over to the user's
     * comparison of MDK's emoji (6.7 step 5), a request is presented as any other.
     */
    holdRequests(holds: boolean) {
      if (holds === holdsRequests) return;
      holdsRequests = holds;
      if (!holds) updatePromptPresentation();
    },
    /**
     * The user closed the sheet. A request put away so stays listed, but no longer presents itself. `promptId` names the
     * request whose sheet closes, when answering it may already have presented the next one, which then stays.
     */
    sheetDismissed(promptId?: string) {
      const closing = promptId ?? presentedPromptId();
      if (closing !== null) dismissedPromptIds.add(closing);
      if (promptId === undefined || presentedPromptId() === promptId) set({ sheet: null });
    },
    prompt: (promptId: string): DeviceLinkPrompt | undefined =>
      state.snapshot?.prompts.find((prompt) => prompt.promptId === promptId),

    // The new device

    startLink: () => act((scopeId) => unwrap(commands.startDeviceLink(scopeId)), "link"),
    confirmMatch: () => act((scopeId) => unwrap(commands.confirmDeviceLinkMatch(scopeId)), "link"),
    cancelLink: () => act((scopeId) => unwrap(commands.cancelDeviceLink(scopeId)), "link"),

    // The device that is signed in

    /** Links the device that asked. `thisDeviceLabel` names this device too, while it has no name. */
    async link(
      promptId: string,
      choices: { label: string; addToAllChats: boolean; bringHistory: boolean },
      thisDeviceLabel: string | null,
    ) {
      const before = pendingOwnLabel;
      if (thisDeviceLabel !== null) pendingOwnLabel = thisDeviceLabel;
      try {
        await act((scopeId) => unwrap(commands.linkDevice(scopeId, promptId, choices)), "link");
      } catch (error) {
        if (pendingOwnLabel === thisDeviceLabel) pendingOwnLabel = before;
        throw error;
      }
    },
    decline: (promptId: string) => act((scopeId) => unwrap(commands.declineDeviceLink(scopeId, promptId)), "link"),

    // The devices

    rename: (slotIdHex: string, label: string) =>
      act((scopeId) => unwrap(commands.renameLinkedDevice(scopeId, slotIdHex, label)), "devices"),
    /** What is absent stays as the list has it, so one switch never restores another from an old screen. */
    updateSettings: (
      slotIdHex: string,
      settings: { addToAllChats?: boolean; bringHistory?: boolean; keepWhileInactive?: boolean },
    ) => act((scopeId) => unwrap(commands.updateLinkedDeviceSettings(scopeId, slotIdHex, settings)), "devices"),
    remove: (slotIdHex: string) =>
      act((scopeId) => unwrap(commands.removeLinkedDevice(scopeId, slotIdHex)), "devices"),

    // Sign-ins

    answerSignIn: (slotIdHex: string, response: SignInResponse) =>
      act((scopeId) => unwrap(commands.answerSignIn(scopeId, slotIdHex, response)), "signIns", "compromise"),
    async checkSignIns() {
      const scope = actionScope();
      const signIns = await unwrap(commands.checkSignIns(scope.scopeId));
      if (current(scope)) set({ signIns, signInsError: null });
    },
    startFresh: () => act((scopeId) => unwrap(commands.startFresh(scopeId)), "devices", "signIns"),

    // Sync status

    /** Asks the relays now for what the account's devices missed. A device that is offline is not reached by it. */
    async checkChats() {
      const scope = actionScope();
      const linkedDeviceChats = await unwrap(commands.checkLinkedDeviceChats(scope.scopeId));
      if (current(scope)) set({ linkedDeviceChats });
    },
    dismissCompromiseWarning: () =>
      act((scopeId) => unwrap(commands.dismissCompromiseWarning(scopeId)), "compromise"),

    // Moves and repair

    /** Ends one "still in your old device list" hint. It neither links nor removes that device. */
    dismissMoveSibling: (moveId: string, slotIdHex: string) =>
      act((scopeId) => unwrap(commands.dismissDeviceGroupMoveSibling(scopeId, moveId, slotIdHex)), "link"),
    /** Forgets this device's device group, which MDK follows with a new key package, and opens Link to Another Device. */
    async resetForRepair() {
      const scope = actionScope();
      await act((scopeId) => unwrap(commands.resetDeviceGroupForRepair(scopeId)), "link", "devices");
      if (current(scope)) present({ type: "linkThisDevice" });
    },

    // Other profiles

    /** Every request waiting for another profile, put away or not, for the Devices screen. */
    otherRequests: () => state.otherRequests,
    /** The first request for another profile that was not put away, for the chat list. */
    otherRequest: () => state.otherRequests.find(({ promptId }) => !dismissedOtherPromptIds.has(promptId)) ?? null,
    dismissOtherRequest(request: OtherProfileRequest) {
      dismissedOtherPromptIds.add(request.promptId);
      set({ otherRequests: [...state.otherRequests] });
    },
    /** Switches to that profile, where its request is compared, and presents it there. */
    async reviewOtherRequest(request: OtherProfileRequest, activate: (accountIdHex: string) => Promise<boolean>) {
      dismissedOtherPromptIds.add(request.promptId);
      promptAfterSwitch = request;
      if (await activate(request.accountIdHex)) return;
      // The switch did not happen: the request is still offered.
      if (promptAfterSwitch === request) promptAfterSwitch = null;
      dismissedOtherPromptIds.delete(request.promptId);
      set({ otherRequests: [...state.otherRequests] });
    },

    // Unlinked

    /** Another device unlinked this one from that account; MDK left it. */
    heardUnlink(accountIdHex: string) {
      const id = accountIdHex.toLowerCase();
      raiseUnlinked(id);
      if (id === state.scope?.accountIdHex) void links.bind(null);
    },
    /** Raises the notice for each unlinked profile still here that did not have it in this launch. */
    async remindUnlinked() {
      try {
        const { accounts } = await unwrap(commands.listAccounts());
        for (const id of unlinkedAccounts(accounts)) if (!raisedUnlinked.has(id)) raiseUnlinked(id);
      } catch {
        // Reminded of at the next change of the accounts.
      }
    },
    /** Raises the notice again, even if it was put off in this launch: deleting the profile did not go through. */
    presentUnlinked(accountIdHex: string) {
      raiseUnlinked(accountIdHex.toLowerCase());
    },
    /** The notice was answered: the next one, if any. */
    unlinkedAnswered() {
      const [next = null, ...rest] = unlinkedQueue;
      unlinkedQueue = rest;
      set({ unlinked: next });
    },
    /** The profile was removed: a notice about it, on screen or waiting, is moot. */
    retireUnlinked(accountIdHex: string) {
      unlinkedQueue = unlinkedQueue.filter((id) => id !== accountIdHex);
      if (state.unlinked === accountIdHex) links.unlinkedAnswered();
    },
  };
  return links;
}

export type DeviceLinks = ReturnType<typeof createDeviceLinks>;

// What follows from the state, for the screens.

export const hasDeviceGroup = (state: DeviceLinksState) => (state.devices?.length ?? 0) > 0;
export const thisDevice = (state: DeviceLinksState) => state.devices?.find(({ isThisDevice }) => isThisDevice) ?? null;
export const otherDevices = (state: DeviceLinksState) => state.devices?.filter(({ isThisDevice }) => !isThisDevice) ?? [];
export const stepOf = (state: DeviceLinksState) => newDeviceStep(state.snapshot?.newDevice ?? null);
export const pendingOf = (state: DeviceLinksState) => pendingPrompts(state.snapshot?.prompts ?? []);
export const stalledOf = (state: DeviceLinksState) => state.snapshot?.deviceGroupStalled ?? false;
export const warnsBeforeMove = (state: DeviceLinksState) =>
  warnsAboutPendingLink(hasDeviceGroup(state), state.snapshot?.prompts ?? []);

/** "Signed in on another device?": only on the device whose setup just finished, while nothing else is open. */
export const offersNewDeviceLink = (state: DeviceLinksState) =>
  state.available &&
  state.sheet === null &&
  shouldOfferNewDeviceLink({
    finishedSetupThisLaunch: state.setupFinished !== null && state.setupFinished === state.scope?.accountIdHex,
    dismissed: state.newDeviceOfferDismissed,
    signIns: state.signIns ?? [],
    hasDeviceGroup: hasDeviceGroup(state),
    startedFresh: state.startedFresh,
    newDeviceState: state.snapshot?.newDevice ?? null,
  });

/** The one device item above the chats. */
export function bannerOf(links: DeviceLinks): AttentionBanner | null {
  const state = links.state();
  if (!state.available) {
    // Another profile's request needs no scope of the active one.
    const other = links.otherRequest();
    return other && { type: "otherProfileLinkRequest", request: other };
  }
  return attentionBanner({
    compromiseWarningCount: state.compromiseWarning.length,
    pendingPromptIds: pendingOf(state).map(({ promptId }) => promptId),
    presentedPromptId: state.sheet?.type === "approve" ? state.sheet.promptId : null,
    step: stepOf(state),
    newDeviceFlowVisible: state.sheet?.type === "linkThisDevice",
    otherProfileRequest: links.otherRequest(),
  });
}
