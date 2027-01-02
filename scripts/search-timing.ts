// SPDX-License-Identifier: AGPL-3.0-only
// Measures what src/features/search/engine.ts did before #957 (after White Noise's whitenoise-mac/whitenoise-mac/Core/
// WorkspaceState+GlobalMessageSearch.swift). Not a translation.
// The web view's part of a search of all messages over 50,000 of them, when the pages crossed IPC: parsing each page as
// its answer arrived, and matching it. A query with fewer than 50 matches read every page. The pages come from
// `core/crates/domain/examples/search_timing.rs`, which writes .factory/search-pages.jsonl. Run with
// `node scripts/search-timing.ts` after it. See docs/search.md.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TimelinePage } from "../src/backend/backend.ts";

// The page's matching as it was then: the query folded and cut into words, each found in order in the folded text.
const fold = (text: string) => text.normalize("NFC").toLowerCase();
const tokens = (query: string) => fold(query).split(/[^\p{L}\p{M}\p{N}]+/u).filter((word) => word !== "");
function matchesSearchable(folded: string, words: readonly string[]): boolean {
  let from = 0;
  for (const word of words) {
    const at = folded.indexOf(word, from);
    if (at < 0) return false;
    from = at + word.length;
  }
  return words.length > 0;
}
const isSearchableRecord = (record: TimelinePage["messages"][number]) =>
  record.kind === 9 && !record.deleted && record.invalidationStatus === null && record.messageIdHex !== "";

const file = join(import.meta.dirname, "..", ".factory", "search-pages.jsonl");
const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
const words = tokens("zebra");
for (let run = 0; run < 3; run += 1) {
  let bytes = 0;
  let rows = 0;
  let found = 0;
  const started = performance.now();
  for (const line of lines) {
    bytes += line.length;
    const page = JSON.parse(line) as TimelinePage;
    for (const record of page.messages) {
      rows += 1;
      if (isSearchableRecord(record) && matchesSearchable(fold(record.plaintext), words)) found += 1;
    }
  }
  const took = performance.now() - started;
  console.log(`run ${run}: ${rows} rows, ${(bytes / 1e6).toFixed(1)} MB parsed, ${found} found, ${took.toFixed(0)} ms`);
}
