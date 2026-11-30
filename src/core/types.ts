// The interface's side of the boundary to the Rust core (#16). `docs/core-interface.md`
// describes the contract. The Rust side is `core/src/interface.rs`, and
// `core/tests/fixtures/interface.json` pins the JSON that both sides agree on.
//
// The web view sends commands and receives events. It holds no protocol logic and no key
// material: public keys and invite links are opaque strings here. `tauriCore.ts` reaches the
// real core through the app shell, and `mockCore.ts` implements the same interface with demo
// data.

/** Public key of an account, formatted by the core. Opaque to the interface. */
export type PublicKey = string;

export interface Account {
  name: string;
  /** A few words about the user, from the profile. Empty when there are none (#93). */
  about: string;
  /** The profile photo, small and square, as a `data:image/jpeg` URL (#94). */
  photo?: string;
  publicKey: PublicKey;
  /**
   * The same key as an `npub1…`, for people who add the user from another Marmot app: White
   * Noise takes an npub, and its Android app refuses an nprofile (#129). Opaque to the interface.
   */
  npub: string;
  /**
   * Link that other people open or scan to start a chat. The user's QR code encodes it. From the
   * real core it is a `nostr:nprofile1…` URI; to the interface it is opaque.
   */
  inviteLink: string;
  /**
   * The same key as a web link, `https://on.peoples.chat/npub1…`, for sharing (#174): tapped on a
   * phone, it opens the app (#72). Opaque to the interface.
   */
  shareLink: string;
}

export interface Contact {
  publicKey: PublicKey;
  /** The same key as an `npub1…`, as their own Profile shows it (#195). Opaque to the interface. */
  npub: string;
  name: string;
  /** Their profile photo, small and square, as a `data:image/jpeg` URL (#94). */
  photo?: string;
  /** The meshes their radios run, from their radio address records (#34). */
  meshes?: Mesh[];
  /**
   * When their MeshCore radio was last heard, in milliseconds since the Unix epoch (#44). Absent while it never was.
   * It doesn't decide whether they can be reached.
   */
  lastHeard?: number;
}

/** A mesh network that radios run. */
export type Mesh = "meshCore";

/** How a message travelled. */
export type Transport = "internet" | "radio";

/**
 * The longest text one radio message carries, in UTF-8 bytes: what fits in one packet
 * (`docs/radio-format-v0.md`, #38). Longer text waits for the internet.
 */
export const RADIO_TEXT_LIMIT = 96;

/**
 * Delivery of an outgoing message.
 * - `waiting`: not sent yet, for example because there is no path. A radio message is `waiting`
 *   from when the radio sends it until the other radio confirms it.
 * - `timedOut`: the radio sent it, but the other radio didn't confirm it in time, also after a
 *   retry (#41). It still goes by internet once a relay is back. Radio only.
 * - `sent`: a relay acknowledged it.
 * - `confirmed`: the other radio confirmed it. Radio only.
 */
export type DeliveryState = "waiting" | "timedOut" | "sent" | "confirmed";

export interface Message {
  /** Stable identifier from the core. Duplicates are dropped by it after an outage. */
  id: string;
  direction: "in" | "out";
  text: string;
  /** Milliseconds since the Unix epoch. */
  sentAt: number;
  transport: Transport;
  /** Set on outgoing messages only. */
  delivery?: DeliveryState;
  /**
   * The message waits for a path, and can still be cancelled (#46). Its id is provisional: once
   * it goes, `messageRemoved` takes it away and `messageAdded` brings it with the core's id.
   */
  cancellable?: boolean;
  /** The sender changed the text since sending it; `text` is the latest (#122). */
  edited?: boolean;
  /** The sender deleted it for everyone. `text` is empty (#122). */
  deleted?: boolean;
  /**
   * It never reached the chat: it lost a race between two versions of the chat's state, and the
   * other side doesn't have it (#122).
   */
  withdrawn?: boolean;
  /**
   * When the message disappears, in milliseconds since the Unix epoch, for one sent while the
   * chat's messages disappear (#124). It counts from the sender's clock. The core takes the
   * message away then with `messageRemoved`.
   */
  expiresAt?: number;
  /**
   * Who sent it: on incoming messages in a `group` chat, where it can be someone other than the
   * contact (#125).
   */
  sender?: Sender;
  /**
   * What the message is, when the app can't show it as text yet (#123). `text` is then its caption,
   * a poll's question, or what happened in the chat, and can be empty.
   */
  placeholder?: Placeholder;
  /** The message this one answers: a reply's quote, or a thread message's parent (#123). */
  replyTo?: Quote;
  /** Reactions, one per emoji, most frequent first (#123). */
  reactions?: Reaction[];
}

/**
 * What a message is, when the app can't show it as text yet (#123).
 * - `file`: any other attachment, or attachments of different sorts.
 * - `chatEvent`: a change to the chat itself, such as someone leaving it.
 * - `unsupported`: a kind of message the app doesn't know.
 */
export type Placeholder = "photo" | "video" | "audio" | "file" | "sticker" | "poll" | "chatEvent" | "unsupported";

/** The message a reply answers (#123). */
export interface Quote {
  messageId: string;
  /** Who sent the quoted message. Absent when it isn't available: deleted, or never received. */
  direction?: "in" | "out";
  text: string;
  placeholder?: Placeholder;
}

/** An emoji people reacted to a message with (#123). */
export interface Reaction {
  emoji: string;
  count: number;
  /** The user is among them. */
  mine: boolean;
}

/** Who sent a message (#125). */
export interface Sender {
  publicKey: PublicKey;
  /** Their profile name, or the pseudonym derived from their key. */
  name: string;
}

/**
 * What a chat is now (#125). Only a `direct` chat sends by radio.
 * - `direct`: the user and the contact, and nobody else.
 * - `contactLeft`: the contact left the chat, or deleted their account. Nothing can be sent.
 * - `group`: the chat got a name or another member, in another app. Messages say who sent them.
 * - `removed`: the user is no longer in the chat, after leaving or being removed in another app.
 *   Nothing can be sent.
 */
export type ChatState = "direct" | "contactLeft" | "group" | "removed";

/**
 * How a chat's messages can travel now (#43).
 * - `internet`: at least one of the chat's relays is connected.
 * - `radio`: no relay is reachable, but the user's radio is connected and the contact's radio is on the same mesh and
 *   preset (#44).
 * - `unreachable`: neither. Messages wait.
 */
export type Reach = "internet" | "radio" | "unreachable";

/** A direct chat with one contact, or one that was direct (#125). */
export interface Chat {
  id: string;
  contact: Contact;
  /** What the chat is now. Left out while it is `direct`. */
  state?: ChatState;
  /** Oldest first. */
  messages: Message[];
  reach: Reach;
  /** Why the chat isn't reachable by radio, when it is `unreachable` (#44). */
  radioIssue?: RadioIssue;
  /**
   * The user started the chat, and the invitation hasn't reached the contact yet: they don't
   * have the chat (#126). The core keeps sending it.
   */
  undelivered?: UndeliveredInvitation;
  /**
   * After how many seconds new messages disappear, when someone in the chat turned disappearing
   * messages on (#124). Absent when they are off.
   */
  disappearAfter?: number;
}

/** An invitation to a chat that the core couldn't deliver to the contact yet (#126). */
export interface UndeliveredInvitation {
  /** When delivery first failed, in milliseconds since the Unix epoch. */
  since: number;
  /** Why, when the core knows. `tooLarge`: a relay refused it as too large. */
  reason?: "tooLarge";
}

/**
 * Why a chat can't be reached by radio while no relay can reach it either (#44).
 * - `noRadio`: the user has no radio, or its link is down.
 * - `noContactRadio`: the contact hasn't shared a radio.
 * - `otherMesh`: the contact's radio runs another mesh.
 * - `otherPreset`: the contact's radio uses another region or preset.
 * - `airtimeUsed`: the user's radio has used the airtime the app allows it for this hour (#51).
 */
export type RadioIssue = "noRadio" | "noContactRadio" | "otherMesh" | "otherPreset" | "airtimeUsed";

/**
 * Who runs a relay (#88).
 * - `peoplesChat`: the project.
 * - `independent`: anyone else.
 */
export type RelayOperator = "peoplesChat" | "independent";

/**
 * Whether the account's connection to a relay is open.
 * - `connected`: it is.
 * - `connecting`: not connected, but not for long enough to count as gone: opening, or a short
 *   drop.
 * - `unreachable`: closed for long enough to count as gone (#43).
 */
export type RelayStatus = "connected" | "connecting" | "unreachable";

/** One of the relays the account's messages travel through (#88). */
export interface Relay {
  /** The relay's address, such as `wss://nos.lol`. */
  url: string;
  operator: RelayOperator;
  status: RelayStatus;
  /** Which of the account's relay lists name it (#186): one, both, or neither, for one that was on them before. */
  lists: RelayListKind[];
}

/**
 * One of an account's two relay lists (#186).
 * - `account`: account relays (kind 10002).
 * - `inbox`: inbox relays (kind 10050).
 */
export type RelayListKind = "account" | "inbox";

/** An invitation to a direct chat from someone who is not a contact yet. */
export interface Invitation {
  /** The id of the chat that accepting the invitation opens. */
  id: string;
  from: Contact;
  receivedAt: number;
  /** Messages that came with the invitation. Shown before the user accepts. */
  messages: Message[];
}

/**
 * An invitation the user sent: a personal link that works once and for 7 days (#95). The person
 * who uses it lands in a chat with the user, without a request.
 */
export interface SentInvite {
  id: string;
  /** Whom it is for. Only the user sees it. */
  name: string;
  /** The link to share. Opaque to the interface. */
  link: string;
  createdAt: number;
  expiresAt: number;
  /** The chat that opened when the person joined, once they have. */
  joinedChatId?: string;
}

/** Everything the interface shows, as the core holds it now. */
/** The radio, as the core uses it (#40). */
export interface RadioStatus {
  /** The radio the core uses: the one paired (#24), or one the core's tests gave it. */
  paired?: PairedRadio;
  /**
   * Every message goes by radio: a switch for testing, until the core chooses the transport by
   * itself (#45).
   */
  forced: boolean;
  /** This device can pair a radio: over USB on computers (#24). Phones pair over Bluetooth later (#23). */
  canPair?: boolean;
}

export interface PairedRadio {
  /** The name the radio announces. */
  name: string;
  /** The radio's public key: its address on the mesh. Opaque to the interface. */
  publicKey: string;
  /** Whether the link to the radio is open (#24). */
  connection: RadioConnection;
  /** Where the radio is plugged in, for one paired over USB (#24). */
  port?: string;
  /** The radio's LoRa settings, as it reported them last (#24). */
  preset: RadioPreset;
}

/**
 * Whether the link to the paired radio is open (#24). `connecting`: the core is opening it again,
 * at start or after the radio restarted or was unplugged.
 */
export type RadioConnection = "connected" | "connecting" | "disconnected";

/** A radio's LoRa settings: its region and preset. Radios hear each other only with the same ones. */
export interface RadioPreset {
  frequencyKhz: number;
  bandwidthHz: number;
  spreadingFactor: number;
  /** The coding rate, as the 8 of 4/8. */
  codingRate: number;
  /**
   * MeshCore's EU/UK (Narrow) preset, which the app expects: 869.618 MHz, 62.5 kHz, spreading
   * factor 8, coding rate 4/8. Otherwise the interface warns that the radio reaches only radios
   * with its own settings.
   */
  expected: boolean;
}

/** A port a radio may be plugged into, for pairing (#24). */
export interface RadioPort {
  /** `/dev/cu.usbmodem1101` on a Mac, `/dev/ttyACM0` on Linux, `COM3` on Windows. */
  path: string;
  /** What the device on it says it is, such as its USB product name. */
  description?: string;
}

export interface Snapshot {
  account: Account | null;
  chats: Chat[];
  invitations: Invitation[];
  /** The account's relays: the project's first, then the others, each by address. Empty without an account. */
  relays: Relay[];
  /** The invitations the user sent, oldest first (#95). */
  invites: SentInvite[];
  /**
   * The contacts the user saved, with or without a chat, in the order they were saved (#176). Kept
   * on this device only.
   */
  contacts: Contact[];
  radio: RadioStatus;
}

/**
 * Changes pushed by the core. `messageAdded` covers both received messages and the user's own
 * sent messages, so the interface has one path for adding a message to a chat. Its `chatId` can
 * also be an invitation's id: messages that arrive before the user accepts.
 */
export type CoreEvent =
  | { type: "accountCreated"; account: Account }
  | { type: "accountDeleted" }
  | { type: "chatAdded"; chat: Chat }
  /**
   * A chat stopped being direct, or ended (#125). Carries the whole chat, which replaces the one
   * with its id.
   */
  | { type: "chatChanged"; chat: Chat }
  | { type: "invitationReceived"; invitation: Invitation }
  | { type: "invitationRemoved"; invitationId: string }
  | { type: "messageAdded"; chatId: string; message: Message }
  | { type: "deliveryChanged"; chatId: string; messageId: string; delivery: DeliveryState }
  /** Someone reacted to a message, or the message it quotes arrived (#123). Replaces it by id. */
  | { type: "messageChanged"; chatId: string; message: Message }
  /**
   * A message the state has changed (#122): the sender edited or deleted it, or it was withdrawn.
   * The whole message replaces the one with its id. `chatId` can be an invitation's id.
   */
  | { type: "messageChanged"; chatId: string; message: Message }
  /**
   * A message is gone: cancelled while it waited, or gone out under the core's id (#46), or it
   * disappeared once its time was up (#124), or it is gone from this device otherwise (#122).
   * `chatId` can be an invitation's id.
   */
  | { type: "messageRemoved"; chatId: string; messageId: string }
  | { type: "reachChanged"; chatId: string; reach: Reach; radioIssue?: RadioIssue }
  /**
   * The invitation to a chat the user started couldn't be delivered, or now has been (#126).
   * Without `undelivered`, the contact has it.
   */
  | { type: "invitationDeliveryChanged"; chatId: string; undelivered?: UndeliveredInvitation }
  /** Someone in the chat turned disappearing messages on or off, or changed the timer (#124). */
  | { type: "disappearingChanged"; chatId: string; disappearAfter?: number }
  /** The account's relays changed, or their connections did. Carries all of them. */
  | { type: "relaysChanged"; relays: Relay[] }
  /** The user changed their profile (#93). */
  | { type: "accountChanged"; account: Account }
  /**
   * A contact's profile changed, for example their name. Applies to their chats, invitations and
   * saved contact (#93, #176).
   */
  | { type: "contactChanged"; contact: Contact }
  /** The user saved a contact, or saved them again (#176). Replaces the saved one with their key. */
  | { type: "contactSaved"; contact: Contact }
  /** The user removed a saved contact (#176). Their chats stay. */
  | { type: "contactRemoved"; publicKey: string }
  /** The user sent an invitation, or the person used it (#95). */
  | { type: "inviteChanged"; invite: SentInvite }
  /** The radio was paired, connected or disconnected, or the switch that forces it changed (#40). */
  | { type: "radioChanged"; radio: RadioStatus };

export type CoreListener = (event: CoreEvent) => void;

/**
 * Commands from the interface. A command resolves once the core has taken it, and the
 * resulting state changes arrive as events, also for the command's own changes.
 */
export interface Core {
  /** The current state to start from. Every later change arrives as an event. */
  load(): Promise<Snapshot>;
  subscribe(listener: CoreListener): () => void;

  /** First launch: creates the account key and publishes the profile name. */
  createAccount(name: string): Promise<Account>;
  /**
   * Changes the profile's name and about, and publishes them (#93). The name is required; about
   * can be empty. Needs a relay: offline, it fails and nothing changes.
   */
  updateProfile(name: string, about: string): Promise<Account>;
  /**
   * Sets the profile photo (#94). The core turns it upright, cuts it square, shrinks it and saves
   * it again as JPEG, which drops its metadata, then uploads it and publishes its address.
   */
  setProfilePhoto(photo: Uint8Array): Promise<Account>;
  /** Removes the profile photo (#94). */
  removeProfilePhoto(): Promise<Account>;
  /** Removes the profile, leaves every chat and deletes the account's data from this device. */
  deleteAccount(): Promise<void>;
  /**
   * Starts a direct chat from a scanned QR code or a pasted invite link, and sends the other
   * person an invitation. With an existing contact it returns their chat.
   */
  addContact(inviteLink: string): Promise<Chat>;
  /**
   * Makes a personal invitation for `name`, whom only the user sees (#95). Its link works once and
   * for 7 days, and opens the chat without a request.
   */
  createInvite(name: string): Promise<SentInvite>;
  /** Who an invite link is from, for someone who has no account yet (#95). */
  previewInvite(inviteLink: string): Promise<Contact>;
  /**
   * "Add to contacts" (#176): saves the person whose link, code or key this is, without starting a
   * chat. Kept on this device only; nothing is published. Saving someone again updates them.
   */
  saveContact(inviteLink: string): Promise<Contact>;
  /** Removes a saved contact (#176). Their chats stay. */
  removeContact(publicKey: string): Promise<void>;
  /**
   * "Message" (#176): opens the direct chat with a saved contact, or with anyone the user has a
   * chat or an invitation with, or starts it.
   */
  messageContact(publicKey: string): Promise<Chat>;
  /** Accepts an invitation. The chat it opens has the invitation's id. */
  acceptInvitation(invitationId: string): Promise<Chat>;
  /**
   * Sends text. The message is `waiting` until a relay has acknowledged it, then `sent`. With radio
   * forced, the radio carries it too, and it is `confirmed` once the other radio confirms it (#40).
   */
  sendMessage(chatId: string, text: string): Promise<Message>;
  /** Cancels a message that waits for a path (#46). One on its way can't be cancelled. */
  cancelMessage(chatId: string, messageId: string): Promise<void>;
  /**
   * The user has seen the chat up to its newest message (#124). Called while the chat is shown.
   * Nothing is sent: the read mark stays on this device. Expired messages are deleted from disk
   * only once they are read.
   */
  markRead(chatId: string): Promise<void>;
  /** Sends every message by radio, or stops doing so: a switch for testing (#40). */
  setForceRadio(forced: boolean): Promise<RadioStatus>;
  /** The USB ports a radio may be plugged into, where `canPair` is set (#24). */
  radioPorts(): Promise<RadioPort[]>;
  /**
   * Pairs the radio on the USB port `port` (#24): the core reads its key, name and settings, uses
   * it from then on, and opens it again by itself after a restart. It never changes the radio's
   * settings, but adds the contacts' radios to its contact list (#35).
   */
  pairRadio(port: string): Promise<RadioStatus>;
  /** Stops using the paired radio and forgets it (#24). Nothing on the radio changes. */
  forgetRadio(): Promise<RadioStatus>;
  /**
   * Exports the account key once the device's owner has unlocked it (#86). A protected copy is
   * a NIP-49 `ncryptsec1…` that other Nostr apps open with its password; a plain one is the
   * `nsec1…` itself. Keep the result only while it is shown.
   */
  exportAccountKey(copy: KeyCopy): Promise<string>;
}

/** What kind of copy of the account key to export. */
export type KeyCopy = { kind: "protected"; password: string } | { kind: "plain" };

/** The longest profile name, in characters (`MAX_NAME_CHARS` in the core). */
export const MAX_NAME = 64;

/** The longest about text, in characters (`MAX_ABOUT_CHARS` in the core). */
export const MAX_ABOUT = 280;

/** The shortest password for a protected copy of the account key. */
export const MIN_EXPORT_PASSWORD = 12;

/** The core's message for the user's own link or address (docs/core-interface.md, Contacts and invitations). */
export const OWN_LINK = "That is your own invite link.";

/** A command failed for a reason the user can act on. The message is shown as it is. */
export class CoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CoreError";
  }
}
