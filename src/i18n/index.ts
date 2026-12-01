// SPDX-License-Identifier: AGPL-3.0-only
// The translation layer. Screens show text through `t`, never as literals.
import { en } from "./en";

export type MessageKey = keyof typeof en;

/** The text for `key`, with each `{name}` replaced by that value. */
export function t(key: MessageKey, values: Record<string, string | number> = {}): string {
  return en[key].replace(/\{(\w+)\}/g, (placeholder, name: string) => String(values[name] ?? placeholder));
}
