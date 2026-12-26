// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): the reach of a chat (src/screens/ChatScreen.tsx, ReachLine)
// and the radio mark (src/ui/Icon.tsx). Brian allowed taking the radio code from main (2026-12-03). White Noise has no radio.
// The radio marks of the chat list and a chat (#1032): boards m-chats, m-chats-radio, m-chat-radio and d-chats.
import { useOffline } from "../../app/connectivity";
import type { ChatReachView, PresentedChatRow } from "../../backend/backend";
import { useLanguage, useT } from "../../i18n";
import { Icon, ListRow } from "../../ui";
import { isDirect } from "../chats/preview";
import { relativeText } from "../settings/system/rules";
import { radioConnected, type RadioLive, useChatReach, useRadioLive } from "./live";
import "./radio.css";

/** Whether the app is at night: no internet, and a radio that carries messages instead. */
export function useRadioNight(): boolean {
  const offline = useOffline();
  return radioConnected(useRadioLive()) && offline;
}

export interface ChatRadio {
  /** How the chat can be reached now; null until known, or when nobody asked. */
  reach: ChatReachView | null;
  /** The radio mark: the chat goes by radio now, or the paired radio heard the contact's radio lately. */
  marked: boolean;
  /** No relay can be reached: the chat's messages go by radio or wait. */
  offline: boolean;
}

/** Whether the paired radio, while connected, heard the direct chat's contact in the last day. */
export function heardContact(live: RadioLive, chat: PresentedChatRow): boolean {
  const peer = isDirect(chat) ? chat.presentation.peerId : null;
  return radioConnected(live) && !!peer && live.heard.has(peer.toLowerCase());
}

/**
 * The radio of one chat. Its reach is asked for only where it can say something: while a radio is paired, or the
 * internet is down. A group's says only whether a relay can be reached: it never goes by radio.
 */
export function useChatRadio(chat: PresentedChatRow): ChatRadio {
  const live = useRadioLive();
  const offlineHere = useOffline();
  const wanted = live.state?.radio != null || offlineHere;
  const reach = useChatReach(chat.row.groupIdHex, wanted);
  const offline = offlineHere || (reach !== null && reach.reach !== "internet");
  return { reach, marked: reach?.reach === "radio" || heardContact(live, chat), offline };
}

/**
 * Beside the line under a chat's title: "Reachable by radio" while its messages go by radio (m-chat-radio), "Not
 * reachable" in a chat of two while they wait (the earlier client's ReachLine), else on a desktop the "MeshCore" pill
 * where the radio mark would be (d-chats).
 */
export function ReachLine({ radio, direct, wide }: { radio: ChatRadio; direct: boolean; wide: boolean }) {
  const t = useT();
  const reach = radio.reach?.reach;
  if (reach === "radio") {
    return (
      <span className="chat-pane-secondary radio-reach" data-testid="radio-reach">
        <Icon name="radio" size={14} />
        <span>{t("radio.reachable")}</span>
      </span>
    );
  }
  if (reach === "unreachable" && direct) {
    return (
      <span className="chat-pane-secondary radio-unreachable" data-testid="radio-reach">
        {t("radio.not-reachable")}
      </span>
    );
  }
  if (!wide || !radio.marked) return null;
  return (
    <span className="radio-pill-small" data-testid="radio-mesh-pill">
      <Icon name="radio" size={12} />
      <span>{t("radio.by-radio")}</span>
    </span>
  );
}

/**
 * The Radio row of a contact's details (m-contact draws "MeshCore, heard 5 minutes ago"; outside the Radio page it is "Heard 5 minutes ago", UI spec U9): while the paired radio heard the
 * contact's radio in the last day. Nothing else tells the front end which radio a contact has.
 */
export function ContactRadioRow({ accountIdHex }: { accountIdHex: string }) {
  const t = useT();
  const { locale } = useLanguage();
  const live = useRadioLive();
  const at = live.heard.get(accountIdHex.toLowerCase());
  if (at === undefined || live.state?.radio == null) return null;
  const when = relativeText(new Date(Number(at)), new Date(), locale);
  return (
    <ListRow
      icon="radio"
      iconTone="radio"
      label={t("radio.title")}
      subtitle={t("radio.contact-heard", { when })}
      data-testid="contact-radio"
    />
  );
}

/** The radio mark of a contact row (m-new-chat, m-group-new-name): the paired radio heard their radio lately. */
export function PersonRadioMark({ accountIdHex }: { accountIdHex: string }) {
  const t = useT();
  const live = useRadioLive();
  if (!radioConnected(live) || !live.heard.has(accountIdHex.toLowerCase())) return null;
  return (
    <span className="person-radio" data-testid="person-radio-mark">
      <Icon name="radio" size={16} label={t("radio.reachable")} />
    </span>
  );
}

/** The 16px radio mark at the end of a chat row. */
export function RadioMark() {
  const t = useT();
  return (
    <span className="chat-row-mark chat-row-radio" data-testid="radio-mark">
      <Icon name="radio" size={16} label={t("radio.reachable")} />
    </span>
  );
}
