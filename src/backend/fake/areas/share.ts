// SPDX-License-Identifier: AGPL-3.0-only
// A computer has no share sheet and no photo picker; the fake phone (`phone`) has both, and keeps what it was given. The app on a
// computer has its open panel (`fileDialog`, in media_write.ts); a plain browser has the web view's file field.
import type { IncomingShare, PickedMediaFile, PickOutcome, ShareOutcome, ShareRequest } from "../../backend";
import { type FakeArea, type FakeContext, ok } from "../context";

export interface FakeShare {
  /** What went to the share sheet, in order. */
  shared: ShareRequest[];
  /** What the sheet answers. */
  answer: ShareOutcome;
  /** What the photo picker gives; it is asked for at most `limit`. */
  picks: PickedMediaFile[];
  /** Picked, but not readable. */
  unreadable: number;
  /** The limits the picker was opened with. */
  limits: number[];
  /** The picked copies that were deleted. */
  released: string[];
  /** What another app shared and waits; emit `shareReceived` to tell. */
  incoming: IncomingShare | null;
}

export const fakeShare = (changes: Partial<FakeShare> = {}): FakeShare => ({
  shared: [],
  answer: { type: "shared", completed: true },
  picks: [
    { path: "/picked/1/IMG_0001.jpg", fileName: "IMG_0001.jpg", mediaType: "image/jpeg", byteCount: 2_400_000 },
    { path: "/picked/2/IMG_0002.mov", fileName: "IMG_0002.mov", mediaType: "video/quicktime", byteCount: 180_000_000 },
  ],
  unreadable: 0,
  limits: [],
  released: [],
  incoming: null,
  ...changes,
});

export const share = (({ phone, fileDialog }: FakeContext) => {
  const own = phone?.share ?? null;
  const given = new Set<string>();
  return {
    shareCapability: async () => ({ share: own !== null, pickMedia: own !== null, chooseFiles: fileDialog !== null }),
    shareOut: async (request: ShareRequest): Promise<ShareOutcome> => {
      const visible = (request.text ?? "").trim() !== "" || request.files.length > 0;
      if (!own || !visible) return { type: "unsupported" };
      own.shared.push(request);
      return own.answer;
    },
    pickMedia: async (limit: number) => {
      if (!own) return ok<PickOutcome>({ type: "unsupported" });
      const most = Math.max(1, limit);
      own.limits.push(most);
      const files = own.picks.slice(0, most);
      for (const { path } of files) given.add(path);
      return ok<PickOutcome>({ type: "picked", files, failed: own.unreadable });
    },
    takeIncomingShare: async () => {
      const incoming = own?.incoming ?? null;
      if (own) own.incoming = null;
      for (const { path } of incoming?.files ?? []) given.add(path);
      return incoming;
    },
    releasePickedMedia: async (path: string) => {
      if (!own || !given.delete(path)) return false;
      own.released.push(path);
      return true;
    },
  };
}) satisfies FakeArea;
