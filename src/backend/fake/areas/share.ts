// SPDX-License-Identifier: AGPL-3.0-only
// A computer has no share sheet and no photo picker; the fake phone (`phone`) has both, and keeps what it was given. As the
// back end, it shares only copies it lent (by their handoff lease), and knows picked copies by the handles it gave. The app on
// a computer has its open panel (`fileDialog`, in media_write.ts); a plain browser has the web view's file field.
import type { IncomingShare, PickedMediaFile, PickOutcome, ShareOutcome, ShareRequest } from "../../backend";
import { type FakeArea, type FakeContext, ok } from "../context";

/** What went to the share sheet: the request, and the copies its leases named, as the back end resolves them. */
export type SharedOut = ShareRequest & { files: { fileName: string; mediaType: string }[] };

export interface FakeShare {
  /** What went to the share sheet, in order. */
  shared: SharedOut[];
  /** What the sheet answers. */
  answer: ShareOutcome;
  /** What the photo picker gives; it is asked for at most `limit`. */
  picks: PickedMediaFile[];
  /** Picked, but not readable. */
  unreadable: number;
  /** The limits the picker was opened with. */
  limits: number[];
  /** The handles of the picked copies that were deleted. */
  released: string[];
  /** What another app shared and waits; emit `shareReceived` to tell. */
  incoming: IncomingShare | null;
}

export const fakeShare = (changes: Partial<FakeShare> = {}): FakeShare => ({
  shared: [],
  answer: { type: "shared", completed: true },
  picks: [
    { handle: "picked-1", fileName: "IMG_0001.jpg", mediaType: "image/jpeg", byteCount: 2_400_000 },
    { handle: "picked-2", fileName: "IMG_0002.mov", mediaType: "video/quicktime", byteCount: 180_000_000 },
  ],
  unreadable: 0,
  limits: [],
  released: [],
  incoming: null,
  ...changes,
});

export const share = (({ phone, attachments, fileDialog }: FakeContext) => {
  const own = phone?.share ?? null;
  const given = attachments.picked;
  return {
    shareCapability: async () => ({ share: own !== null, pickMedia: own !== null, chooseFiles: fileDialog !== null }),
    shareOut: async (request: ShareRequest): Promise<ShareOutcome> => {
      const files = request.leases.map((lease) => attachments.lent.get(lease));
      if (!files.every((file) => file !== undefined)) return { type: "notLent" };
      const visible = (request.text ?? "").trim() !== "" || files.length > 0;
      if (!own || !visible) return { type: "unsupported" };
      own.shared.push({ ...request, files });
      return own.answer;
    },
    pickMedia: async (limit: number) => {
      if (!own) return ok<PickOutcome>({ type: "unsupported" });
      const most = Math.max(1, limit);
      own.limits.push(most);
      const files = own.picks.slice(0, most);
      for (const { handle } of files) given.add(handle);
      return ok<PickOutcome>({ type: "picked", files, failed: own.unreadable });
    },
    takeIncomingShare: async () => {
      const incoming = own?.incoming ?? null;
      if (own) own.incoming = null;
      for (const { handle } of incoming?.files ?? []) given.add(handle);
      return incoming;
    },
    releasePickedMedia: async (handle: string) => {
      if (!own || !given.delete(handle)) return false;
      own.released.push(handle);
      return true;
    },
  };
}) satisfies FakeArea;
