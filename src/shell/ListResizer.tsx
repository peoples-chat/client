// SPDX-License-Identifier: AGPL-3.0-only
// The handle between the list and the pane; its rules are in chatListWidth.ts.
import { type KeyboardEvent, type PointerEvent, useRef } from "react";
import { useT } from "../i18n";
import { collapsedWidth, maximumWidth, minimumExpandedWidth, resolveWidth, steppedWidth } from "./chatListWidth";

export function ListResizer({
  width,
  allowsCollapse,
  onResize,
}: {
  width: number;
  allowsCollapse: boolean;
  onResize: (width: number) => void;
}) {
  const t = useT();
  const drag = useRef<{ x: number; width: number } | null>(null);

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    drag.current = { x: event.clientX, width };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent) => {
    const from = drag.current;
    if (from) onResize(resolveWidth(from.width + event.clientX - from.x, allowsCollapse));
  };
  const end = () => {
    drag.current = null;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    onResize(steppedWidth(width, event.key === "ArrowLeft" ? "narrower" : "wider", allowsCollapse));
  };

  return (
    <div
      className="list-resizer"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={t("nav.resize-list")}
      aria-valuenow={Math.round(width)}
      aria-valuemin={allowsCollapse ? collapsedWidth : minimumExpandedWidth}
      aria-valuemax={maximumWidth}
      data-testid="list-resizer"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={onKeyDown}
    />
  );
}
