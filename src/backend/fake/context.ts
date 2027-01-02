// SPDX-License-Identifier: AGPL-3.0-only
// What the areas of the fake share.
import type {
  CommandError,
  CommandResult,
  Commands,
  DesktopSystem,
  DeviceSettings,
  EventName,
  EventPayload,
  OriginalPicture,
  SceneChange,
} from "../backend";
import type { FakeAccountState } from "./accounts";
import type { FakeCallState } from "./areas/calls";
import type { FakeInviteState } from "./areas/invites";
import type { FakeLockSettings, FakeOwner } from "./areas/lock";
import type { FakeFileDialog, FakeOutgoingControl } from "./areas/media_write";
import type { FakePhone } from "./areas/phone";
import type { FakeRadioState } from "./areas/radio";
import type { FakeShare } from "./areas/share";
import type { FakeUpdatesState } from "./areas/updates";
import type { FakeAttachmentState } from "./attachments";
import type { FakeBackupFile } from "./backups";
import type { FakeChat } from "./chats";
import type { FakeConversationState } from "./conversations";
import type { FakeDevicesState } from "./devices";
import type { FakeGroupState } from "./groups";
import type { FakeLibraryState } from "./library";
import type { FakeNetworkState } from "./network";
import type { FakeOnboardingState } from "./onboarding";
import type { FakeRemoteSignerState } from "./remoteSigners";
import type { FakeRoot, FakeSetupMachines } from "./root";
import type { FakeRuntime } from "./runtime";
import type { FakeSafetyState } from "./safety";
import type { FakeSignUp } from "./signUp";
import type { FakeStorageState } from "./storage";
import type { FakeSubscriptionState } from "./subscriptions";
import type { HiddenBook } from "./withheld";

export interface FakeContext {
  /** Sends an event to the listeners, as the Rust side would. */
  emit<Name extends EventName>(name: Name, payload: EventPayload<Name>): void;
  runtime: FakeRuntime;
  accounts: FakeAccountState;
  onboarding: FakeOnboardingState;
  subscriptions: FakeSubscriptionState;
  conversations: FakeConversationState;
  groups: FakeGroupState;
  devices: FakeDevicesState;
  remoteSigners: FakeRemoteSignerState;
  attachments: FakeAttachmentState;
  safety: FakeSafetyState;
  network: FakeNetworkState;
  storage: FakeStorageState;
  radio: FakeRadioState;
  /** The account's calls, and the other person of each (areas/calls.ts). */
  calling: FakeCallState;
  /** The accounts' one-time invites on this device (areas/invites.ts). */
  invites: FakeInviteState;
  /** Each account's library of sticker packs and emoji sets, which the page follows (areas/stickers.ts). */
  library: FakeLibraryState;
  /** The sign-up and its journal (signUp.ts). */
  signUp: FakeSignUp;
  /** Where the app is, the accounts that can be opened and the setup shown (root.ts). */
  root: FakeRoot;
  /** The setups the root asks of (accountSetup.ts). */
  setupMachines: FakeSetupMachines;
  /** What else an erase of everything resets (areas/settings.ts). */
  erased: (() => void)[];
  /**
   * What the core keeps for the page: that an erase was begun, the files pictures were cut from, the names the accounts
   * gave to others, by account and then by person (areas/people.ts), and what they deleted for themselves (withheld.ts).
   */
  kept: {
    erasing: boolean;
    originals: Map<string, OriginalPicture>;
    names: Map<string, Map<string, string>>;
    /** Told the account whose names changed: its open windows name people again. */
    namesChanged: ((owner: string) => void)[];
    hidden: HiddenBook;
    /** The device's settings (areas/settings.ts), and what follows them. */
    settings: DeviceSettings;
    settingsChanged: (() => void)[];
    /** What is known of each profile's backup (backups.ts). */
    backups: FakeBackupFile;
  };
  /** The app lock's choices, whoever holds the device, and what the lock hears of: the scene, a change of its choices. */
  lockSettings: FakeLockSettings;
  owner: FakeOwner;
  lockHears: { scene?(change: SceneChange): void; settings?(next: Partial<FakeLockSettings>): void };
  /** What the web view said of the network, which decides what is downloaded by itself (areas/media_read.ts). */
  networkHears: { online?(online: boolean): void };
  /** While a test holds installs of emoji sets, they stay under way. */
  installs: { held: boolean; onRelease(handler: () => void): void };
  /** How the uploads of media messages on their way go (#1080, areas/media_write.ts). */
  outgoing: FakeOutgoingControl;
  /** The phone it runs on; `null` is a computer. */
  phone: FakePhone | null;
  /** Which computer, when it is one: a Mac at first. A Mac pairs radios over USB and Bluetooth, the others over USB (#1045). */
  computer: DesktopSystem;
  /** The app's open panel on a computer; `null` is a plain browser, which has the web view's file field. */
  fileDialog: FakeFileDialog | null;
  /** The system's picker of photos and videos: the phone's, or the Photos picker of the app on a Mac (#1078); else `null`. */
  photosPicker: FakeShare | null;
  /** The updater of the direct downloads (areas/updates.ts): a computer has one, a phone none. */
  updates: FakeUpdatesState;
  /** The chats an account has at first. */
  seedChats(accountIdHex: string): FakeChat[];
  /** The fake's commands as the page calls them, for what the core does through a command of its own. */
  commands(): Commands;
}

/** An area's commands. Its state is in the function, so every fake back end starts afresh. */
export type FakeArea = (context: FakeContext) => Partial<Commands>;

/** A command's success. */
export const ok = <Data>(data: Data): CommandResult<Data> => ({ status: "ok", data });

/** A command's failure: `fail({ code: "RuntimeBusy" })`. */
export const fail = (error: CommandError): { status: "error"; error: CommandError } => ({ status: "error", error });
