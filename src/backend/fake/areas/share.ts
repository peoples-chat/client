// SPDX-License-Identifier: AGPL-3.0-only
// A computer has no share sheet; the fake phone (`phone`) has one and a photo picker, and keeps what it was given. As the
// back end, it shares only copies it lent (by their handoff lease), and knows picked copies by the handles it gave. The app on
// a computer has its open panel (`fileDialog`, in media_write.ts), and on a Mac the Photos picker besides (#1078); a plain
// browser has the web view's file field.
import type {
  IncomingShare,
  PhotoAccess,
  PhotoPick,
  PickedMediaFile,
  PickingKind,
  PickOutcome,
  RecentMediaItem,
  RecentOutcome,
  SaveToPhotosOutcome,
  ShareOutcome,
  ShareRequest,
} from "../../backend";
import { type FakeArea, type FakeContext, ok } from "../context";

/** The back end's `PHOTO_LIBRARY_TYPES` (core/crates/domain/src/api/share.rs). */
const photoLibraryTypes = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/heic",
  "image/heif",
  "image/webp",
  "video/mp4",
  "video/quicktime",
  "video/x-m4v",
]);

/** One photo or video of the fake phone's library. */
export interface FakeLibraryItem {
  id: string;
  video: boolean;
  durationMs: number | null;
  thumbnail: string;
  /** What taking it copies. */
  fileName: string;
  mediaType: string;
  byteCount: number;
  /** Among those the user chose, when access is limited. */
  chosen: boolean;
}

/** The fake phone's photo library (#1062): its access, and what it holds, newest first. */
export interface FakeLibrary {
  access: "notAsked" | PhotoAccess;
  /** What its owner answers when the system asks the first time. */
  answer: PhotoAccess;
  /** How often the system asked. */
  asked: number;
  media: FakeLibraryItem[];
}

// Pictures that look like photos, without being anyone's: sky, sun and hills in the design's greens and the honey.
const scenes: readonly [string, string, string][] = [
  ["#9FC3D6", "#3A6647", "#F2C14E"],
  ["#F4D9B0", "#6E8B5A", "#E07A3F"],
  ["#C9D8E8", "#2F5539", "#FFFFFF"],
  ["#2B3A55", "#1E2A22", "#E9E4C9"],
  ["#E8C7C8", "#7A9A6B", "#F7E3A1"],
];

const scene = (n: number): string => {
  const [sky, hill, sun] = scenes[n % scenes.length] as [string, string, string];
  const shift = (n * 17) % 60;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="${sky}"/>` +
    `<circle cx="${20 + shift}" cy="${24 + (n % 3) * 6}" r="${9 + (n % 4)}" fill="${sun}"/>` +
    `<path d="M0 ${62 + (n % 5) * 3}Q${30 + shift / 2} ${40 + (n % 4) * 4} 96 ${66 - (n % 3) * 4}V96H0z" fill="${hill}"/>` +
    `<path d="M0 84Q48 ${70 + (n % 6)} 96 86V96H0z" fill="${hill}" opacity=".7"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
};

export const fakeLibrary = (changes: Partial<FakeLibrary> = {}): FakeLibrary => ({
  access: "notAsked",
  answer: "full",
  asked: 0,
  media: Array.from({ length: 24 }, (_, n): FakeLibraryItem => {
    const video = n % 5 === 2;
    return {
      id: `asset-${n}`,
      video,
      durationMs: video ? 4_000 + n * 3_100 : null,
      thumbnail: scene(n),
      fileName: video ? `IMG_${2400 - n}.mov` : `IMG_${2400 - n}.jpg`,
      mediaType: video ? "video/quicktime" : "image/jpeg",
      byteCount: video ? 24_000_000 : 2_100_000,
      chosen: n % 4 === 1,
    };
  }),
  ...changes,
});

/** What went to the share sheet: the request, and the copies its leases named, as the back end resolves them. */
export type SharedOut = ShareRequest & { files: { fileName: string; mediaType: string }[] };

export interface FakeShare {
  /** What went to the share sheet, in order. */
  shared: SharedOut[];
  /** What the sheet answers. */
  answer: ShareOutcome;
  /** What went into the photo library, in order. */
  photos: { fileName: string; mediaType: string }[];
  /** What the photo library answers to a picture or film: `denied` is a user who refused it. */
  photosAnswer: SaveToPhotosOutcome;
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
  /** The photo library the attach sheet's strip reads. */
  library: FakeLibrary;
  /**
   * The Mac's picker (#1078): it tells what was chosen (`mediaPickChosen`) as it closes, and answers this many milliseconds
   * later, once its copies are made. Null: a phone's, which only answers.
   */
  copyMs: number | null;
  /**
   * What the Mac's Photos picker answers when it is opened for a profile or group photo (`pickPhoto`, #1095): null is a
   * picture of a scene, drawn when it is picked.
   */
  photo: PhotoPick | null;
  /** How often it was opened for one. */
  photoPicks: number;
}

/** The newest picture of the library, a PNG of 512 × 512 pixels; a 1 × 1 one where nothing can draw (jsdom). */
async function scenePicture(): Promise<string> {
  const tiny = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNo6OgCAAOKAcVa8E1sAAAAAElFTkSuQmCC";
  try {
    // jsdom has no drawing, and never loads an image: it is asked first.
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 512;
    const context = canvas.getContext("2d");
    if (!context) return tiny;
    const image = new Image();
    await new Promise((done, failed) => {
      image.onload = done;
      image.onerror = failed;
      image.src = scene(0);
    });
    context.drawImage(image, 0, 0, 512, 512);
    return canvas.toDataURL("image/png").split(",")[1] ?? tiny;
  } catch {
    return tiny;
  }
}

export const fakeShare = (changes: Partial<FakeShare> = {}): FakeShare => ({
  shared: [],
  answer: { type: "shared", completed: true },
  photos: [],
  photosAnswer: { type: "saved" },
  picks: [
    { handle: "picked-1", fileName: "IMG_0001.jpg", mediaType: "image/jpeg", byteCount: 2_400_000 },
    { handle: "picked-2", fileName: "IMG_0002.mov", mediaType: "video/quicktime", byteCount: 80_000_000 },
  ],
  unreadable: 0,
  limits: [],
  released: [],
  incoming: null,
  library: fakeLibrary(),
  copyMs: null,
  photo: null,
  photoPicks: 0,
  ...changes,
});

/** As the back end, the strip has at most 20. */
const recentLimit = 20;

/** What the composer shows for a pick while it is copied. */
const kindOf = ({ mediaType, fileName }: PickedMediaFile): PickingKind =>
  mediaType.startsWith("video/") || /\.(mov|mp4|m4v)$/i.test(fileName) ? "video" : "image";

export const share = (({ phone, attachments, fileDialog, photosPicker, emit }: FakeContext) => {
  const own = phone?.share ?? null;
  const picker = photosPicker;
  const given = attachments.picked;
  // The library ids behind the tokens of the newest listing, as the back end keeps them.
  let offered = new Map<string, FakeLibraryItem>();
  let issued = 0;
  return {
    recentMedia: async () => {
      if (!own) return ok<RecentOutcome>({ type: "unsupported" });
      const library = own.library;
      if (library.access === "notAsked") {
        library.asked += 1;
        library.access = library.answer;
      }
      const access = library.access;
      const visible = access === "denied" ? [] : library.media.filter((item) => access === "full" || item.chosen);
      offered = new Map();
      const items = visible.slice(0, recentLimit).map((item): RecentMediaItem => {
        issued += 1;
        const token = `recent-${issued}`;
        offered.set(token, item);
        return { token, video: item.video, durationMs: item.durationMs, thumbnail: item.thumbnail };
      });
      return ok<RecentOutcome>({ type: "recent", access, items });
    },
    pickRecentMedia: async (token: string) => {
      if (!own) return ok<PickOutcome>({ type: "unsupported" });
      const item = offered.get(token);
      if (!item) return ok<PickOutcome>({ type: "failed" });
      issued += 1;
      const handle = `picked-recent-${issued}`;
      given.add(handle);
      const file = { handle, fileName: item.fileName, mediaType: item.mediaType, byteCount: item.byteCount };
      return ok<PickOutcome>({ type: "picked", files: [file], failed: 0 });
    },
    shareCapability: async () => ({
      share: own !== null,
      pickMedia: picker !== null,
      chooseFiles: fileDialog !== null,
      // As the back end: only the Mac's Photos picker, not a phone's.
      pickPhoto: own === null && picker !== null,
    }),
    pickPhoto: async (): Promise<PhotoPick> => {
      if (own !== null || !picker) return { type: "unsupported" };
      picker.photoPicks += 1;
      return picker.photo ?? { type: "picked", fileName: "IMG_2400.png", mediaType: "image/png", data: await scenePicture() };
    },
    shareOut: async (request: ShareRequest): Promise<ShareOutcome> => {
      const files = request.leases.map((lease) => attachments.lent.get(lease));
      if (!files.every((file) => file !== undefined)) return { type: "notLent" };
      const visible = (request.text ?? "").trim() !== "" || files.length > 0;
      if (!own || !visible) return { type: "unsupported" };
      own.shared.push({ ...request, files });
      return own.answer;
    },
    // As the back end: only a lent picture or film the libraries show goes there.
    saveToPhotos: async (lease: string): Promise<SaveToPhotosOutcome> => {
      const file = attachments.lent.get(lease);
      if (!file) return { type: "notLent" };
      if (!own || !photoLibraryTypes.has(file.mediaType.trim().toLowerCase())) return { type: "unsupported" };
      if (own.photosAnswer.type === "saved") own.photos.push(file);
      return own.photosAnswer;
    },
    pickMedia: async (limit: number) => {
      if (!picker) return ok<PickOutcome>({ type: "unsupported" });
      const most = Math.max(1, limit);
      picker.limits.push(most);
      const files = picker.picks.slice(0, most);
      if (picker.copyMs !== null && files.length + picker.unreadable > 0) {
        emit("mediaPickChosen", { kinds: files.map(kindOf) });
        await new Promise((done) => setTimeout(done, picker.copyMs ?? 0));
      }
      for (const { handle } of files) given.add(handle);
      return ok<PickOutcome>({ type: "picked", files, failed: picker.unreadable });
    },
    takeIncomingShare: async () => {
      const incoming = own?.incoming ?? null;
      if (own) own.incoming = null;
      for (const { handle } of incoming?.files ?? []) given.add(handle);
      return incoming;
    },
    releasePickedMedia: async (handle: string) => {
      const keeper = own ?? picker;
      if (!keeper || !given.delete(handle)) return false;
      keeper.released.push(handle);
      return true;
    },
  };
}) satisfies FakeArea;
