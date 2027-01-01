// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/ComposerViews.swift (PendingMediaUploadStatusBadge: how an
// upload goes, over the tile of a media message on its way)
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import type { OutgoingRow } from "../../../backend/backend";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend } from "../../../backend/fake";
import { OutgoingAttachments } from "./OutgoingAttachments";

afterEach(cleanup);

const row = (changes: Partial<OutgoingRow> = {}): OutgoingRow => ({
  id: "out-1",
  attachments: [
    {
      id: "p1",
      fileName: "Plan.pdf",
      mediaType: "application/pdf",
      plaintextSize: 1200,
      dim: null,
      thumbhash: null,
      durationSeconds: null,
      kind: "document",
      isGif: false,
    },
  ],
  handingOver: false,
  progress: null,
  ...changes,
});

function show(outgoing: OutgoingRow, failed = false) {
  render(
    <BackendProvider backend={createFakeBackend()}>
      <OutgoingAttachments outgoing={{ row: outgoing, failed }} scopeId="scope" />
    </BackendProvider>,
  );
  return screen.getByTestId("outgoing-media");
}

describe("a media message on its way, as the window's row has it (conversation/outgoing.rs)", () => {
  test("shows how far its upload is, which the core gives in thousandths", () => {
    show(row({ progress: 250 }));
    expect((screen.getByTestId("outgoing-progress") as HTMLProgressElement).getAttribute("value")).toBe("0.25");
  });

  test("has a progress without a value while the core does not say how far", () => {
    show(row());
    expect(screen.getByTestId("outgoing-progress").hasAttribute("value")).toBe(false);
  });

  test("has no progress while its files are handed over, nor once it failed", () => {
    show(row({ handingOver: true, progress: 0 }));
    expect(screen.queryByTestId("outgoing-progress")).toBeNull();
  });

  test("says that it failed, from the delivery of its row", () => {
    const shown = show(row({ progress: 500 }), true);
    expect(shown.dataset.state).toBe("failed");
    expect(screen.queryByTestId("outgoing-progress")).toBeNull();
  });
});
