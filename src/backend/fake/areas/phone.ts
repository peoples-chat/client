// SPDX-License-Identifier: AGPL-3.0-only
// A computer, as the browser it runs in is; with `phone` the phone that a test or the address (fromUrl.ts) asks for.
import type {
  Biometry,
  CameraAccess,
  DesktopSystem,
  LockCapability,
  NotificationFocus,
  NotificationPermission,
  NotificationRoute,
  PhoneSystem,
  ScreenPrivacy,
  SystemAppearance,
} from "../../backend";
import { type FakeArea, type FakeContext, ok } from "../context";
import { type FakeShare, fakeShare } from "./share";

export interface FakePhone {
  system: PhoneSystem;
  /** Whether it has a passcode; `null`: it does not answer. */
  passcode: boolean | null;
  biometry: Biometry;
  /** What its owner does when asked to prove who they are. */
  owner: "confirms" | "cancels";
  camera: CameraAccess;
  /** Whether the system's settings can be opened. */
  settings: boolean;
  /** The link that waits. */
  link: string | null;
  /** What is to be kept from sight, as it was last told. */
  privacy: ScreenPrivacy | null;
  /** The theme its status bar and keyboard take, as it was last told. */
  appearance: SystemAppearance | null;
  /** The notifications the user opened, which wait for the page (see local_notifications.ts). */
  notificationRoutes: NotificationRoute[];
  /** The chat on screen, as the page last told. */
  notificationFocus: NotificationFocus | null;
  /** Whether the app may notify, as the system says (notifications.ts). */
  notificationPermission: NotificationPermission;
  /** What its owner answers when the system asks for the first time. */
  notificationAnswer: "granted" | "denied";
  /** Its share sheet and photo picker. */
  share: FakeShare;
  /** A build with push (notifications.ts); `null`, as every build until there is a server, has none. */
  push: FakePush | null;
}

/** A build with push on this phone (#1089): what the device has, and how the system answers a request for a token. */
export interface FakePush {
  /** An Android phone's Google Play services; an iPhone needs none. */
  playServices: boolean;
  /** Whether Firebase started on an Android phone (its `google-services.json` is in the build). */
  firebase: boolean;
  /** Whether the system gives a token when asked, never answers, or says it failed. */
  token: "gives" | "never" | "fails";
}

export const fakePush = (changes: Partial<FakePush> = {}): FakePush => ({
  playServices: true,
  firebase: true,
  token: "gives",
  ...changes,
});

export const fakePhone = (changes: Partial<FakePhone> = {}): FakePhone => ({
  system: "ios",
  passcode: true,
  biometry: "faceId",
  owner: "confirms",
  camera: "notDetermined",
  settings: true,
  link: null,
  privacy: null,
  appearance: null,
  notificationRoutes: [],
  notificationFocus: null,
  notificationPermission: "notDetermined",
  notificationAnswer: "granted",
  share: fakeShare(),
  push: null,
  ...changes,
});

/** A computer's own prompt (src-tauri/src/desktop/owner.rs): Touch ID or the password on a Mac, Windows Hello, none on Linux. */
const computerCapability: Record<DesktopSystem, LockCapability> = {
  macos: { available: true, biometry: "touchId" },
  windows: { available: true, biometry: "none" },
  linux: { available: false, biometry: "none" },
};

export const phone = (({ accounts, seedChats, phone: own, computer }: FakeContext) => ({
  phoneSystem: async () => own?.system ?? null,
  lockCapability: async () => {
    if (!own) return computerCapability[computer];
    return own.passcode === null ? null : { available: own.passcode, biometry: own.biometry };
  },
  // The owner of a computer confirms; a test that wants otherwise answers for it.
  authenticateOwner: async () => (own ? own.owner === "confirms" : computerCapability[computer].available),
  setScreenPrivacy: async (privacy: ScreenPrivacy) => {
    if (own) own.privacy = privacy;
    return own !== null;
  },
  releaseCover: async () => {},
  // A computer's window takes it too.
  setAppearance: async (appearance: SystemAppearance) => {
    if (own) own.appearance = appearance;
    return true;
  },
  cameraAccess: async () => own?.camera ?? "notDetermined",
  openAppSettings: async () => own?.settings ?? false,
  takeOpenedLink: async () => {
    const link = own?.link ?? null;
    if (own) own.link = null;
    return link;
  },
  accountsHoldingChat: async (groupIdHex: string) => {
    const has = (accountIdHex: string) => seedChats(accountIdHex).some(({ row }) => row.groupIdHex === groupIdHex.toLowerCase());
    const signedIn = accounts.list().accounts.filter((account) => !account.signedOut);
    return ok(signedIn.filter(({ accountIdHex }) => has(accountIdHex)).map(({ label }) => label));
  },
})) satisfies FakeArea;
