// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageActionsMenu.swift (MessageActionsPresentation,
// MessageActionsOverlayLayout), with the sizes of m-message-actions
// Where the reactions, the message and its menu are. Pixels.

export const reactionHeight = 52;
export const reactionWidth = 44;
const reactionPadding = 6;
export const menuWidth = 240;
export const gap = 10;
export const margin = 12;
const actionHeight = 48;
const maxExcerpt = 220;
const minPreview = 100;

export interface MenuLayoutInput {
  width: number;
  height: number;
  /** The bubble on the screen, and how high its text is. */
  bubble: { left: number; top: number; width: number; height: number };
  bodyHeight: number | null;
  /** How high the whole menu is. */
  menuHeight: number;
  /** How many there are in the row of reactions; 0 without one. */
  reactions: number;
  alignsRight: boolean;
}

export interface MenuLayout {
  top: number;
  left: number;
  width: number;
  previewHeight: number;
  /** The text of a long message is cut to this. */
  excerptHeight: number | null;
  menuHeight: number;
}

export function menuLayout({ width, height, bubble, bodyHeight, menuHeight, reactions, alignsRight }: MenuLayoutInput): MenuLayout {
  const above = reactions > 0 ? reactionHeight + gap : 0;
  const mostMenu = Math.max(actionHeight, height - margin * 2 - minPreview - gap - above);
  const shownMenu = Math.min(menuHeight, mostMenu);
  const mostPreview = Math.max(minPreview, height - margin * 2 - above - gap - shownMenu);
  const source = Math.max(bubble.height, 1);
  const crops = source - mostPreview > 0.5;
  let previewHeight = crops ? mostPreview : source;
  let excerptHeight: number | null = null;
  if (bodyHeight !== null && (bodyHeight > maxExcerpt || crops)) {
    // What is around the text stays when there is room for some of the text.
    const around = Math.max(0, source - bodyHeight);
    const budget = Math.min(maxExcerpt, mostPreview - around);
    if (budget >= Math.min(44, bodyHeight) && budget < bodyHeight - 0.5) {
      excerptHeight = budget;
      previewHeight = around + budget;
    }
  }
  const groupHeight = above + previewHeight + gap + shownMenu;
  const lowest = Math.max(margin, height - margin - groupHeight);
  const top = Math.min(Math.max(bubble.top - above, margin), lowest);

  const groupWidth = Math.min(Math.max(menuWidth, reactions * reactionWidth + reactionPadding * 2), width - margin * 2);
  const preferred = alignsRight ? bubble.left + bubble.width - groupWidth : bubble.left;
  const left = Math.min(Math.max(preferred, margin), width - margin - groupWidth);
  return { top, left, width: groupWidth, previewHeight, excerptHeight, menuHeight: shownMenu };
}
