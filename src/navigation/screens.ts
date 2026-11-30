import type { Contact } from "../core/types";

/** Every screen of the interface, with what it needs to show. */
export type Screen =
  | { name: "welcome" }
  | { name: "createProfile" }
  | { name: "chats" }
  /** `invited`: opened right after joining from the contact's invite link (#95). */
  | { name: "chat"; chatId: string; invited?: boolean }
  | { name: "newChat" }
  | { name: "scan" }
  /**
   * The person whose link was opened or whose code was scanned (#189). `contact`: who it is, when
   * they have been looked up already.
   */
  | { name: "person"; link: string; contact?: Contact }
  | { name: "request"; invitationId: string }
  | { name: "settings" }
  | { name: "account" }
  | { name: "exportKey" }
  | { name: "radioSettings" }
  /** The USB ports a radio may be on, to pair it (#24). */
  | { name: "pairRadio" }
  | { name: "radioNotice" }
  | { name: "invite" }
  | { name: "inviteOne" }
  /** Someone without an account opened an invite link (#95). */
  | { name: "invitedStart"; link: string }
  | { name: "privacy" }
  | { name: "relays" }
  | { name: "profile" };

/** The screen for a link that opened the app. Without an account, the invited person's start (#95). */
export function screenForLink(link: string, hasAccount: boolean): Screen {
  return hasAccount ? { name: "person", link } : { name: "invitedStart", link };
}

export function screenKey(screen: Screen): string {
  switch (screen.name) {
    case "chat":
      return `chat:${screen.chatId}`;
    case "request":
      return `request:${screen.invitationId}`;
    // Another link is another person: the screen starts over.
    case "person":
      return `person:${screen.link}`;
    default:
      return screen.name;
  }
}
