// SPDX-License-Identifier: AGPL-3.0-only
// Found by the end-to-end scenarios (#923): a timer another member set reached the timeline, and the header kept the old
// one, since such a commit brings no `groupStateUpdated`.
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, type FakeBackend } from "../../../backend/fake";
import { useGroupRecovery } from "./useGroupRecovery";

const group = "ab".repeat(32);
const account = "cd".repeat(32);

function Reader({ epoch }: { epoch: string | null }): ReactNode {
  useGroupRecovery("scope", account, group, true, epoch);
  return null;
}

function reads(backend: FakeBackend) {
  return backend.calls("groupConversationSnapshot").length;
}

afterEach(cleanup);

describe("an open group's state", () => {
  it("is read again when the conversation's epoch moves, and not while it stays", async () => {
    const backend = createFakeBackend();
    const view = (epoch: string | null) => (
      <BackendProvider backend={backend}>
        <Reader epoch={epoch} />
      </BackendProvider>
    );
    const { rerender } = render(view(null));
    await waitFor(() => expect(reads(backend)).toBe(1));

    // The conversation opened: its first epoch is the group just read.
    rerender(view("1"));
    await new Promise((settled) => setTimeout(settled, 20));
    rerender(view("1"));
    await new Promise((settled) => setTimeout(settled, 20));
    expect(reads(backend)).toBe(1);

    // Another member's commit: a new epoch, and no event.
    rerender(view("2"));
    await waitFor(() => expect(reads(backend)).toBe(2));
  });
});
