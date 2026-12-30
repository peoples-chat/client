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
  ResolvedLink,
  SystemAppearance,
} from "../../backend";
import { profileNpub } from "../../../features/conversation/messages/bech32";
import { type FakeArea, type FakeContext, ok } from "../context";
import { type FakeShare, fakeShare } from "./share";

/** What the app lock told the system to keep from sight (core/crates/domain/src/ports/platform.rs, `ScreenPrivacy`). */
export interface ScreenPrivacy {
  hideContent: boolean;
  lock: boolean;
  locked: boolean;
}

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
export const computerCapability: Record<DesktopSystem, LockCapability> = {
  macos: { available: true, biometry: "touchId" },
  windows: { available: true, biometry: "none" },
  linux: { available: false, biometry: "none" },
};

/** The signed-in accounts that have a chat. */
function holders({ accounts, seedChats }: Pick<FakeContext, "accounts" | "seedChats">, groupIdHex: string): string[] {
  const has = (accountIdHex: string) => seedChats(accountIdHex).some(({ row }) => row.groupIdHex === groupIdHex.toLowerCase());
  const signedIn = accounts.list().accounts.filter((account) => !account.signedOut);
  return signedIn.filter(({ accountIdHex }) => has(accountIdHex)).map(({ label }) => label);
}

/**
 * The links the fake knows, by their shape: to a chat, and to somebody by our web link (with an invite's token after
 * the `#`), one of the app's schemes, `nostr:` or the bare reference. The core's reader is core/crates/rules/src/links.rs.
 */
function resolvedLink(text: string): ResolvedLink {
  const link = text.trim();
  const chat = /^(?:marmot|peopleschat):(?:\/\/)?chat(?:\/(.*))?$/i.exec(link);
  if (chat) {
    const groupIdHex = (chat[1] ?? "").toLowerCase();
    return /^(?:[0-9a-f]{2}){1,255}$/.test(groupIdHex) ? { type: "chat", groupIdHex } : { type: "malformedChat" };
  }
  const person = /^(?:(https:\/\/on\.peoples\.chat\/)|(?:marmot|peopleschat):\/\/(?:profile\/)?|nostr:)?([0-9a-z]+)\/?(?:\?[^#]*)?(?:#(.*))?$/i;
  const [, web, reference = "", token = ""] = person.exec(link) ?? [];
  const npub = profileNpub(reference);
  if (npub === null) return { type: "unsupported" };
  return web && /^[A-Za-z0-9_-]{22}$/.test(token) ? { type: "invite", npub, token } : { type: "profile", npub };
}

export const phone = (({ accounts, seedChats, phone: own, computer }: FakeContext) => ({
  phoneSystem: async () => own?.system ?? null,
  lockCapability: async () => {
    if (!own) return computerCapability[computer];
    return own.passcode === null ? null : { available: own.passcode, biometry: own.biometry };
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
  resolveLink: async (text: string) => resolvedLink(text),
  chatLinkDestination: async (groupIdHex: string, activeAccountRef: string | null) => {
    const [first, ...more] = holders({ accounts, seedChats }, groupIdHex);
    if (first === undefined) return ok({ type: "notFound" as const });
    const active = [first, ...more].find((holder) => holder === activeAccountRef);
    if (active !== undefined || more.length === 0) return ok({ type: "open" as const, accountRef: active ?? first });
    return ok({ type: "choose" as const, accountRefs: [first, ...more] });
  },
})) satisfies FakeArea;
