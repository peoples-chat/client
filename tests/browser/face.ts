// SPDX-License-Identifier: AGPL-3.0-only
import type { Locator } from "@playwright/test";

/** The colour of a paper or ink surface, which lies in a ::before under the text (src/styles/print.css). */
export const face = (locator: Locator) => locator.evaluate((element) => getComputedStyle(element, "::before").backgroundColor);
