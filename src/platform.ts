import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrent, onOpenUrl } from "@tauri-apps/plugin-deep-link";

/** True in the iOS and Android apps, false on desktop and in the browser preview. */
const inPhoneApp = isTauri() && /android|iphone|ipad|ipod/i.test(navigator.userAgent);

/**
 * Scanning QR codes uses the camera plugin, which the iOS and Android apps have. Desktop e2e
 * builds scan too: their tests hand in the scanned text (`src/screens/Scan.tsx`).
 */
export const canScanQrCodes = inPhoneApp || import.meta.env.VITE_E2E === "1";

/**
 * Whether the system share sheet can open. The phone apps open it through the app's share-sheet
 * plugin (#66): on iOS the web view opens the web share API's sheet as a clipped popover, and
 * Android's web view lacks the API. Elsewhere the web share API opens it, where there is one.
 */
export const canShare = inPhoneApp || typeof navigator.share === "function";

/**
 * Saves `text` as a file named `fileName`. The phone apps go through the share sheet, where
 * Save to Files (iOS) and Drive (Android) make the file. Elsewhere the web share API shares the
 * file where it can, and the browser downloads it otherwise.
 */
export async function saveAsFile(text: string, fileName: string): Promise<void> {
  if (inPhoneApp) {
    await invoke("plugin:share-sheet|share", { text });
    return;
  }
  const file = new File([text], fileName, { type: "text/plain" });
  if (typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
    await navigator.share({ files: [file] });
    return;
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

/** Opens the system share sheet with `text`. Resolves once the sheet is up, or closed. */
export async function share(text: string, title: string): Promise<void> {
  if (inPhoneApp) {
    await invoke("plugin:share-sheet|share", { text });
  } else {
    await navigator.share({ title, text });
  }
}

/** The longest side of a photo the interface hands the core (#94). The core cuts it square and shrinks it further. */
const PHOTO_MAX_SIDE = 1024;

/** A photo the interface can't read. */
export class UnreadablePhoto extends Error {}

/**
 * A chosen photo as JPEG bytes, at most 1024 pixels on its longest side (#94). Drawing it turns
 * it upright, and turns formats the core can't read, such as an iPhone's HEIC, into JPEG. The
 * core saves it again anyway, which is what drops the metadata.
 */
export async function photoBytes(file: Blob): Promise<Uint8Array> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new UnreadablePhoto();
  }
  const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
  if (!jpeg) throw new UnreadablePhoto();
  return new Uint8Array(await jpeg.arrayBuffer());
}

/** JPEG bytes as a `data:` URL, which the web view's policy allows for images. */
export function jpegDataUrl(jpeg: Uint8Array): string {
  let binary = "";
  for (const byte of jpeg) binary += String.fromCharCode(byte);
  return `data:image/jpeg;base64,${btoa(binary)}`;
}

/**
 * A link on the app's own scheme as the web link it stands for (#187): `peopleschat://npub1…` is
 * `https://on.peoples.chat/npub1…`, the form the core reads. Null when nothing follows the
 * scheme: then the link only opens the app. Any other link is itself.
 */
export function openedLink(url: string): string | null {
  const own = /^peopleschat:\/*(.*)$/i.exec(url);
  if (!own) return url;
  return own[1] ? `https://on.peoples.chat/${own[1]}` : null;
}

/**
 * Calls `onLink` with each link that opened the app (#72): the one it started with, and each one
 * tapped while it runs. Phones open our web links, and phones and desktop the scheme
 * `peopleschat` (#187). The browser preview opens none.
 */
export async function followOpenedLinks(onLink: (url: string) => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  let heard = false;
  function open(urls: string[]) {
    for (const url of urls) {
      const link = openedLink(url);
      if (link !== null) onLink(link);
    }
  }
  // Listening comes first, so that a link that arrives while the app starts is not missed. If one
  // did, it is also what getCurrent gives, and it is not opened again.
  const stop = await onOpenUrl((urls) => {
    heard = true;
    open(urls);
  });
  const started = await getCurrent().catch(() => null);
  if (!heard) open(started ?? []);
  return stop;
}
