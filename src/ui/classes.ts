// SPDX-License-Identifier: AGPL-3.0-only

/** The class names that apply, joined. */
export function classes(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(" ");
}
