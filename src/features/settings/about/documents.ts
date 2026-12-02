// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/settings/OpenSourceNotice.kt
// (the notices, read when the page opens) and core/WhiteNoiseUrls.kt (where Help sends the user).
// The app's licence, its notice and the third-party notices are read from the files the build ships. They are loaded when
// a page asks for them, not with the app.
import type { Licenses } from "../../../../scripts/licenses";

/** Where the source of this app is. AGPL-3.0 section 13 asks that users of a network service are offered it. */
export const sourceUrl = "https://github.com/peoples-chat/client";
/** The public issue form, as White Noise's BUG_REPORT. */
export const bugReportUrl = `${sourceUrl}/issues/new`;

export type { Licenses, ThirdParty } from "../../../../scripts/licenses";

function once<T>(load: () => Promise<T>): () => Promise<T> {
  let loading: Promise<T> | null = null;
  return () => {
    loading ??= load().catch((error: unknown) => {
      // A failure is tried again by the next page that asks.
      loading = null;
      throw error;
    });
    return loading;
  };
}

/** A line that starts something of its own: a list item, a numbered clause or a heading. */
const startsItem = /^([-*•#>]|\(?[0-9a-z]{1,3}[.)]\s|[0-9]+\.\s)/i;

const indentOf = (line: string) => /^\s*/.exec(line)?.[0].length ?? 0;

/**
 * Licence files are wrapped at 70 to 80 columns for a terminal. On a phone those breaks cut every line in two, so the
 * lines of a paragraph are joined: a line goes on the one before unless it starts a list item, or is indented further
 * or less than that one (a title, a quoted block). Blank lines stay; indentation goes, as the text is not monospaced.
 */
export function reflow(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n[ \t]*\n/)
    .map((paragraph) => {
      const lines: string[] = [];
      let previousIndent = 0;
      for (const raw of paragraph.split("\n")) {
        const line = raw.trim();
        const indent = indentOf(raw);
        const joins = lines.length > 0 && line !== "" && !startsItem.test(line) && (indent === 0 || indent === previousIndent);
        if (joins) lines[lines.length - 1] = `${lines[lines.length - 1]} ${line}`;
        else lines.push(line);
        previousIndent = indent;
      }
      return lines.join("\n");
    })
    .join("\n\n")
    .trim();
}

/** LICENSE: the GNU Affero General Public License, version 3. */
export const loadLicense = once(() => import("../../../../LICENSE?raw").then(({ default: text }) => text));

/** NOTICE.md: where the app comes from and what it bundles. */
export const loadNotice = once(() => import("../../../../NOTICE.md?raw").then(({ default: text }) => text));

/** licenses.json, which `npm run licenses` writes. */
export const loadLicenses = once(() =>
  import("./licenses.json?raw").then(({ default: raw }) => JSON.parse(raw) as Licenses),
);
