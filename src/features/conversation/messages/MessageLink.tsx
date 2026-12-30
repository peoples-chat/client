// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MarkdownLinkText.swift, MessageLinkTarget.swift,
// MessageLinkCopyAction.swift, MessageLinkActionSheet.swift and MessageBubble.swift (handleMessageLink)
// A link in a message. It has no address the web view could follow: pressing it asks first.
import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../../../i18n";
import { Button, ListRow, Sheet } from "../../../ui";
import { copyText, type MessageActions } from "./actions";
import type { LinkTarget } from "../../../backend/backend";
import { confirmationText, copyTitles, linkTargets } from "./links";
import type { Block } from "./markdown";

export const MessageActionsContext = createContext<MessageActions | null>(null);

export function useActions(): MessageActions {
  const actions = useContext(MessageActionsContext);
  if (!actions) throw new Error("A message link needs a message around it");
  return actions;
}

/** How long a link is held to copy it. */
const holdMs = 500;
/** How far a finger that holds may move, in pixels. */
const slop = 10;

export function MessageLink({ link, className, children }: { link: LinkTarget; className: string; children: ReactNode }) {
  const actions = useActions();
  const [confirming, setConfirming] = useState(false);
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined);
  const held = useRef(false);
  const from = useRef({ x: 0, y: 0 });
  useEffect(() => () => clearTimeout(hold.current), []);

  const { url, action } = link;
  // A reference that names nobody stays text.
  if (action.type === "blocked") return <span className={className}>{children}</span>;

  const open = () => {
    if (action.type === "openProfile") actions.openProfile(action.npub);
    else if (action.type === "openChat") actions.openChat(action.groupIdHex);
    else setConfirming(true);
  };
  return (
    <>
      <a
        role="link"
        tabIndex={0}
        className={className}
        data-testid="message-link"
        onClick={(event) => {
          event.stopPropagation();
          // The click that ends a hold.
          if (held.current) held.current = false;
          else open();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            open();
          } else if (event.key === "c" && (event.metaKey || event.ctrlKey) && getSelection()?.isCollapsed !== false) {
            event.preventDefault();
            void copyText(url);
          }
        }}
        onContextMenu={(event) => {
          // The link's own, before the message's.
          event.preventDefault();
          event.stopPropagation();
          clearTimeout(hold.current);
          if (held.current) return;
          // Some web views send a mouse event without a pointer.
          held.current = "pointerType" in event.nativeEvent && event.nativeEvent.pointerType === "touch";
          void copyText(url);
        }}
        onPointerDown={(event) => {
          held.current = false;
          clearTimeout(hold.current);
          if (event.pointerType !== "touch") return;
          from.current = { x: event.clientX, y: event.clientY };
          hold.current = setTimeout(() => {
            held.current = true;
            void copyText(url);
          }, holdMs);
        }}
        onPointerMove={(event) => {
          // A finger keeps its pointer on the link, so leaving it is not told.
          const { x, y } = from.current;
          if (Math.hypot(event.clientX - x, event.clientY - y) > slop) clearTimeout(hold.current);
        }}
        onPointerUp={() => clearTimeout(hold.current)}
        onPointerCancel={() => clearTimeout(hold.current)}
        onPointerLeave={() => clearTimeout(hold.current)}
      >
        {children}
      </a>
      {confirming && <LinkSheet link={link} onClose={() => setConfirming(false)} />}
    </>
  );
}

/**
 * Copying the links of a message, for screen readers: they cannot hold one, and one to a person or a chat opens no sheet. The
 * Tab key passes them by, or it would stop twice for each link: there Ctrl or Cmd and C copy the link that has the focus.
 */
export function CopyLinks({ blocks }: { blocks: Block[] }) {
  const t = useT();
  const titles = useMemo(() => {
    const links = linkTargets(blocks);
    return copyTitles(links, t).map((title, index) => ({ title, url: links[index]?.url ?? "" }));
  }, [blocks, t]);
  if (titles.length === 0) return null;
  return (
    <div className="ui-visually-hidden">
      {titles.map(({ title, url }) => (
        <button key={url} type="button" tabIndex={-1} data-testid="copy-message-link" onClick={() => void copyText(url)}>
          {title}
        </button>
      ))}
    </div>
  );
}

function LinkSheet({ link, onClose }: { link: LinkTarget; onClose: () => void }) {
  const t = useT();
  const actions = useActions();
  const { url } = link;
  const said = confirmationText(link, t);
  return (
    <Sheet title={said.title} onClose={onClose} data-testid="link-sheet">
      <p className="message-link-url" data-testid="link-url">
        {said.url}
      </p>
      <ListRow
        icon="arrow-up-right"
        label={t("messages.open-link")}
        data-testid="open-link"
        onClick={() => {
          onClose();
          actions.openExternal(url);
        }}
      />
      <ListRow
        icon="copy"
        label={t("messages.copy-link")}
        data-testid="copy-link"
        onClick={() => {
          onClose();
          void copyText(url);
        }}
      />
      <div className="message-sheet-foot">
        <Button emphasis="secondary" size="standard" data-testid="cancel-link" onClick={onClose}>
          {t("ui.cancel")}
        </Button>
      </div>
    </Sheet>
  );
}
