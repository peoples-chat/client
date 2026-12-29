// SPDX-License-Identifier: AGPL-3.0-only
// Translated from the cases of whitenoise-android's share/ShareFileImporterTest.kt that bound what another app shares. What the native halves of the share plugin (plugins/share) promise about paths and bounds (#934).
// Checked as text, so it runs without Xcode and Gradle.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const kotlin = read("plugins/share/android/src/main/java/chat/peoples/share/SharePlugin.kt");
const limits = read("core/crates/media/src/limits.rs");
const commands = read("core/crates/domain/src/api/share.rs");
const plugin = read("core/crates/domain/src/media/share.rs");

/** The value of `const val NAME = …` in the Kotlin, evaluated. */
function constant(name: string): number {
  const found = kotlin.match(new RegExp(`const val ${name} = ([^\\n]+)`))?.[1];
  if (!found) throw new Error(`no ${name}`);
  const expression = found
    .replace(/(\d)_(?=\d)/g, "$1")
    .replace(/(\d)L\b/g, "$1")
    .replace(/\b(TAG_BYTES|BATCH_CIPHERTEXT_BYTES)\b/g, (other) => String(constant(other)));
  expect(expression).toMatch(/^[\d\s+\-*/()]+$/);
  return Math.floor(Function(`"use strict"; return (${expression});`)() as number);
}

const MiB = 1024 * 1024;

describe("Android: what another app shares", () => {
  it("is copied within White Noise's bounds, which are the composer's and MDK's", () => {
    const composer = Number(limits.match(/MAX_ATTACHMENT_COUNT: usize = (\d+)/)?.[1]);
    expect(constant("MAX_ITEMS")).toBe(composer);
    expect(constant("MAX_ITEMS")).toBe(10);
    expect(limits).toContain("assert_eq!(MAX_FILE_MEDIA_CIPHERTEXT_BYTES, 900 * 1024 * 1024)");
    expect(constant("BATCH_CIPHERTEXT_BYTES")).toBe(900 * MiB);
    expect(constant("TAG_BYTES")).toBe(16);
    expect(constant("DOCUMENT_BYTES")).toBe(512 * MiB - 16);
    expect(constant("IMAGE_BYTES")).toBe(64 * MiB);
    expect(constant("DISK_RESERVE_BYTES")).toBe(64 * MiB);
    // ShareImportLimits.importTimeoutMs: 60 s for each 256 MiB window of the batch, in whole windows: four minutes.
    expect(kotlin).toContain("const val TIMEOUT_MS = 60_000L * (1 + (BATCH_CIPHERTEXT_BYTES - 1) / (256L * 1024 * 1024))");
    expect(60_000 * (1 + Math.floor((900 * MiB - 1) / (256 * MiB)))).toBe(240_000);
    expect(constant("MAX_NAME_CHARS")).toBe(120);
  });

  it("takes at most the composer's ten, within one budget and one deadline, and counts the rest as not readable", () => {
    const receive = kotlin.slice(kotlin.indexOf("private fun receive("), kotlin.indexOf("private fun streams("));
    expect(receive).toContain("var failed = (streams.size - ShareIntake.MAX_ITEMS).coerceAtLeast(0)");
    expect(receive).toContain("streams.take(ShareIntake.MAX_ITEMS)");
    expect(receive).toContain("ShareIntake.budget(used, activity.cacheDir.usableSpace)");
    expect(receive).toContain("ShareIntake.TIMEOUT_MS");
    expect(receive).toContain("keep(uri, CopyBounds(budget, deadline))");
    expect(receive).toContain("used += file.getLong(\"byteCount\") + ShareIntake.TAG_BYTES");
    // Every copy is cut off at its bound and its deadline, and an empty one is refused.
    const keep = kotlin.slice(kotlin.indexOf("private fun keep("));
    expect(keep).toContain("minOf(it.maxBytes, ShareIntake.fileBytes(mediaType))");
    expect(keep).toContain("System.nanoTime() > bounds.deadlineNanos");
    expect(keep).toContain("copied == 0L");
    expect(keep).toContain("ShareIntake.safeName(name)");
  });

  it("keeps the free space and the batch apart from what is used, as remainingPlaintext and availableBytes", () => {
    const budget = kotlin.slice(kotlin.indexOf("fun budget("), kotlin.indexOf("fun fileBytes("));
    expect(budget).toContain("BATCH_CIPHERTEXT_BYTES - usedCiphertextBytes - TAG_BYTES");
    expect(budget).toContain("usableDiskBytes - DISK_RESERVE_BYTES");
    expect(budget).toContain(".coerceAtLeast(0L)");
  });
});

describe("the share sheet", () => {
  it("is given only what the back end lent: the page names leases, never a path", () => {
    expect(plugin).toMatch(/pub struct ShareRequest \{[^}]*pub leases: Vec<String>/);
    expect(plugin).not.toMatch(/pub struct ShareRequest \{[^}]*path/);
    expect(commands).toContain("let Some(files) = lent(handoffs, &request.leases) else");
    // The picker's copies cross as handles too.
    expect(plugin).toMatch(/pub struct PickedMediaFile \{\s+pub handle: String/);
  });
});
