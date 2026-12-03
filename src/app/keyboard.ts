// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/KeyboardBottomInset.swift and
// Core/KeyboardFrameChange.swift (the gap under the input chrome while the keyboard is up)
//
// iOS lays the keyboard over the web view without making the page smaller: only the visual viewport shrinks, and the page
// pans to show the focused field, header and all. This keeps the page above the keyboard instead: `--keyboard-inset` on
// the root is what the keyboard covers, and `.app` and the scrims end above it (App.css, ui.css). Where the system makes
// the page smaller itself, as Android's adjustResize does, the two heights agree and the inset stays 0.

/** Less than this is no keyboard: rounding, or a scroll bar. */
const noise = 1;

interface VisualViewportLike {
  height: number;
  scale: number;
}

/** What the keyboard covers of the page, in CSS pixels; null while the user zooms, when the heights say nothing. */
export function keyboardInset(pageHeight: number, visual: VisualViewportLike): number | null {
  if (Math.abs(visual.scale - 1) > 0.01) return null;
  const inset = Math.round(pageHeight - visual.height);
  return inset >= noise ? inset : 0;
}

/** Follows the keyboard from now on. Returns the way to stop. */
export function watchKeyboard(view: Window = window): () => void {
  const visual = view.visualViewport;
  if (!visual) return () => {};
  const root = view.document.documentElement;
  let current = 0;
  const update = () => {
    const inset = keyboardInset(root.clientHeight, visual);
    if (inset === null) return;
    if (inset !== current) {
      current = inset;
      if (inset) {
        root.style.setProperty("--keyboard-inset", `${inset}px`);
        root.setAttribute("data-keyboard", "");
      } else {
        root.style.removeProperty("--keyboard-inset");
        root.removeAttribute("data-keyboard");
      }
    }
    // WebKit panned the page to show the field before the page ended above the keyboard; now it fits, so it goes back.
    if (inset && (view.scrollY !== 0 || view.scrollX !== 0)) view.scrollTo(0, 0);
  };
  visual.addEventListener("resize", update);
  visual.addEventListener("scroll", update);
  update();
  return () => {
    visual.removeEventListener("resize", update);
    visual.removeEventListener("scroll", update);
    root.style.removeProperty("--keyboard-inset");
    root.removeAttribute("data-keyboard");
  };
}
