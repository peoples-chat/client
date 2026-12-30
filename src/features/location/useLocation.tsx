// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (openLocationPicker: not
// while a message is edited, nor where nothing can be sent; sendSharedLocation) and MessageBubble.swift (a message that is a
// location is the card, with no link preview)
// Sharing a location in an open conversation, for the screen: the attach option, the sheet, and the card in a message.
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { TimelineMessageRecord } from "../../backend/backend";
import type { Composing } from "../conversation/composer/useComposer";
import { usePhoneSystem } from "../lock/phoneSystem";
import { LocationCard } from "./LocationCard";
import { locationText, placeOf } from "./location";
import { hasGeolocation, type PositionResult } from "./position";
import { ShareLocationSheet } from "./ShareLocationSheet";

export interface LocationOptions {
  composing: Composing;
  /** A sent message is being edited: nothing else is written then. */
  editing?: boolean;
  /** After it was sent, as for `timeline.showLatest()`. */
  onSent?: () => void;
  /** Where the device is; the web view's by default. For tests. */
  locate?: () => Promise<PositionResult>;
}

export interface Locations {
  /** Whether Location is offered now: on a phone, where something can be sent. */
  canShare: boolean;
  open: () => void;
  /** For the bubbles' `parts.text`: the card in place of a text that is a location; null for any other text. */
  text: (row: TimelineMessageRecord) => ReactNode | null;
  /** Whether a message is a location, which has no link preview. */
  isLocation: (row: TimelineMessageRecord) => boolean;
  layer: ReactNode;
}

const located = ({ content }: TimelineMessageRecord) => (content.type === "location" ? content : null);

export function useLocation({ composing, editing = false, onSent, locate }: LocationOptions): Locations {
  const phone = usePhoneSystem();
  const [open, setOpen] = useState(false);
  const canSend = composing.availability?.canSend === true;
  const latest = useRef({ composing, canSend });
  useLayoutEffect(() => {
    latest.current = { composing, canSend };
  });
  // A phone's position, through its web view. On a computer it is left out, as the macOS app of White Noise has no Location:
  // the web views there have no position without more permissions than the app asks for.
  const canShare = phone !== null && hasGeolocation() && canSend && !editing;

  return {
    canShare,
    open: () => {
      if (canShare) setOpen(true);
    },
    text: (row) => {
      const location = located(row);
      return location && <LocationCard location={location} phone={phone} />;
    },
    isLocation: (row) => located(row) !== null,
    layer: open && (
      <ShareLocationSheet
        locate={locate}
        onClose={() => setOpen(false)}
        onSend={(location) => {
          const { composing: now, canSend: allowed } = latest.current;
          if (!now.model.sendText(locationText(location), allowed, { type: "location", ...placeOf(location) })) return false;
          onSent?.();
          return true;
        }}
      />
    ),
  };
}
