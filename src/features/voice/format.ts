// SPDX-License-Identifier: AGPL-3.0-only
// What a recording really holds, read from its bytes: the container, the codec, its rate and channels (#420). The type
// `MediaRecorder` names says neither for sure: a recording called plain `audio/mp4` may hold Opus.

/** What is recorded, best first: AAC in MP4 is what White Noise sends (`voice-….m4a`) and what every app can play. */
export const preferredTypes = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];

export type AudioContainer = "mp4" | "webm" | "matroska" | "ogg" | "unknown";
export type AudioCodec = "aac-lc" | "he-aac" | "aac" | "opus" | "vorbis" | "flac" | "pcm" | "unknown";

export interface AudioFormat {
  container: AudioContainer;
  codec: AudioCodec;
  /** As the container gives it (for AAC, the sample entry's; for Opus, the input rate in its head). */
  sampleRate?: number;
  channels?: number;
}

/** Whether White Noise's voice message (`voice-….m4a`, AAC in MP4) is what this is. */
export const isAacInMp4 = (format: AudioFormat) =>
  format.container === "mp4" && (format.codec === "aac-lc" || format.codec === "he-aac" || format.codec === "aac");

const text = (bytes: Uint8Array, at: number, length: number) =>
  at + length <= bytes.length ? String.fromCharCode(...bytes.subarray(at, at + length)) : "";
/** A byte, or 0 past the end. */
const byte = (bytes: Uint8Array, at: number) => bytes[at] ?? 0;
const u16 = (bytes: Uint8Array, at: number) => (byte(bytes, at) << 8) | byte(bytes, at + 1);
const u32 = (bytes: Uint8Array, at: number) =>
  ((byte(bytes, at) << 24) >>> 0) + (byte(bytes, at + 1) << 16) + (byte(bytes, at + 2) << 8) + byte(bytes, at + 3);

/** The container's own name for itself, from the first bytes. */
function containerOf(bytes: Uint8Array): AudioContainer {
  if (text(bytes, 4, 4) === "ftyp") return "mp4";
  if (text(bytes, 0, 4) === "OggS") return "ogg";
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    const header = text(bytes, 0, Math.min(bytes.length, 64));
    return header.includes("webm") ? "webm" : "matroska";
  }
  return "unknown";
}

interface Box {
  type: string;
  start: number;
  body: number;
  end: number;
}

/** The boxes from `start` to `end`, one level deep. */
function* boxes(bytes: Uint8Array, start: number, end: number): Generator<Box> {
  let at = start;
  while (at + 8 <= end) {
    let size = u32(bytes, at);
    let body = at + 8;
    if (size === 1 && at + 16 <= end) {
      size = u32(bytes, at + 8) * 2 ** 32 + u32(bytes, at + 12);
      body = at + 16;
    } else if (size === 0) {
      size = end - at;
    }
    if (size < body - at) return;
    yield { type: text(bytes, at + 4, 4), start: at, body, end: Math.min(at + size, end) };
    at += size;
  }
}

const child = (bytes: Uint8Array, parent: Box | undefined, type: string, skip = 0) =>
  parent ? [...boxes(bytes, parent.body + skip, parent.end)].find((box) => box.type === type) : undefined;

/** An MPEG-4 descriptor's length: up to four bytes of seven bits each. */
function descriptor(bytes: Uint8Array, at: number) {
  let length = 0;
  let next = at + 1;
  for (let count = 0; count < 4 && next < bytes.length; count++) {
    const part = byte(bytes, next++);
    length = (length << 7) | (part & 0x7f);
    if ((part & 0x80) === 0) break;
  }
  return { tag: byte(bytes, at), body: next, end: next + length };
}

/** The AAC object type in an `esds`: 2 is AAC-LC, 5 and 29 are HE-AAC. */
function aacObjectType(bytes: Uint8Array, esds: Box): AudioCodec {
  const es = descriptor(bytes, esds.body + 4);
  if (es.tag !== 0x03) return "aac";
  const flags = byte(bytes, es.body + 2);
  let at = es.body + 3;
  if (flags & 0x80) at += 2;
  if (flags & 0x40) at += 1 + byte(bytes, at);
  if (flags & 0x20) at += 2;
  const config = descriptor(bytes, at);
  if (config.tag !== 0x04) return "aac";
  // 0x40 is MPEG-4 audio; 0x66, 0x67 and 0x68 are MPEG-2 AAC Main, LC and SSR.
  const objectType = byte(bytes, config.body);
  if (objectType === 0x67) return "aac-lc";
  if (objectType === 0x66 || objectType === 0x68) return "aac";
  if (objectType !== 0x40) return "unknown";
  const specific = descriptor(bytes, config.body + 13);
  if (specific.tag !== 0x05) return "aac";
  const audioObjectType = byte(bytes, specific.body) >> 3;
  if (audioObjectType === 2) return "aac-lc";
  if (audioObjectType === 5 || audioObjectType === 29) return "he-aac";
  return "aac";
}

const mp4Codecs: Record<string, AudioCodec> = { Opus: "opus", fLaC: "flac", lpcm: "pcm", sowt: "pcm", twos: "pcm", ipcm: "pcm" };

function mp4(bytes: Uint8Array): AudioFormat {
  const top = [...boxes(bytes, 0, bytes.length)];
  const moov = top.find((box) => box.type === "moov");
  for (const trak of moov ? boxes(bytes, moov.body, moov.end) : []) {
    if (trak.type !== "trak") continue;
    const mdia = child(bytes, trak, "mdia");
    const handler = child(bytes, mdia, "hdlr");
    if (handler && text(bytes, handler.body + 8, 4) !== "soun") continue;
    const stsd = child(bytes, child(bytes, child(bytes, mdia, "minf"), "stbl"), "stsd");
    // A full box, then the number of entries; the first entry is the one.
    const entry = stsd && [...boxes(bytes, stsd.body + 8, stsd.end)][0];
    if (!entry) continue;
    // An audio sample entry: six reserved bytes and a reference, then a QuickTime version (0, 1 or 2) and the sound.
    const version = u16(bytes, entry.body + 8);
    const channels = u16(bytes, entry.body + 16);
    const sampleRate = u16(bytes, entry.body + 24);
    const children = entry.body + 28 + (version === 1 ? 16 : version === 2 ? 36 : 0);
    const format = { sampleRate: sampleRate || undefined, channels: channels || undefined };
    if (entry.type === "mp4a") {
      const esds = [...boxes(bytes, children, entry.end)].find((box) => box.type === "esds");
      // A QuickTime `wave` box may hold the `esds` one level down.
      const wave = [...boxes(bytes, children, entry.end)].find((box) => box.type === "wave");
      const found = esds ?? child(bytes, wave, "esds");
      return { container: "mp4", codec: found ? aacObjectType(bytes, found) : "aac", ...format };
    }
    return { container: "mp4", codec: mp4Codecs[entry.type] ?? "unknown", ...format };
  }
  return { container: "mp4", codec: "unknown" };
}

/** Where `needle` first is in `bytes`, from `from`. */
function find(bytes: Uint8Array, needle: string, from = 0) {
  const first = needle.charCodeAt(0);
  for (let at = bytes.indexOf(first, from); at !== -1 && at + needle.length <= bytes.length; at = bytes.indexOf(first, at + 1)) {
    if (text(bytes, at, needle.length) === needle) return at;
  }
  return -1;
}

function matroska(bytes: Uint8Array, container: AudioContainer): AudioFormat {
  const codecs: [string, AudioCodec][] = [["A_OPUS", "opus"], ["A_VORBIS", "vorbis"], ["A_AAC", "aac"], ["A_FLAC", "flac"], ["A_PCM", "pcm"]];
  const found = codecs.map(([id, codec]) => ({ at: find(bytes, id), codec })).filter(({ at }) => at >= 0);
  found.sort((a, b) => a.at - b.at);
  const codec = found[0]?.codec ?? "unknown";
  return { container, codec, ...(codec === "opus" ? opusHead(bytes) : {}) };
}

/** An Opus head: its channels and the rate of what was put in. */
function opusHead(bytes: Uint8Array) {
  const at = find(bytes, "OpusHead");
  if (at < 0 || at + 16 > bytes.length) return {};
  // Little-endian, unlike MP4.
  const rate = byte(bytes, at + 12) + (byte(bytes, at + 13) << 8) + (byte(bytes, at + 14) << 16) + byte(bytes, at + 15) * 2 ** 24;
  return { channels: byte(bytes, at + 9), sampleRate: rate || undefined };
}

function ogg(bytes: Uint8Array): AudioFormat {
  if (find(bytes, "OpusHead") >= 0) return { container: "ogg", codec: "opus", ...opusHead(bytes) };
  if (find(bytes, "vorbis") >= 0) return { container: "ogg", codec: "vorbis" };
  if (find(bytes, "fLaC") >= 0) return { container: "ogg", codec: "flac" };
  return { container: "ogg", codec: "unknown" };
}

/** What `bytes` hold, as far as their first header says. */
export function audioFormatOf(bytes: Uint8Array): AudioFormat {
  const container = containerOf(bytes);
  if (container === "mp4") return mp4(bytes);
  if (container === "ogg") return ogg(bytes);
  if (container === "webm" || container === "matroska") return matroska(bytes, container);
  return { container, codec: "unknown" };
}

/** One line for a log: `mp4 aac-lc 48000 Hz 1 ch`. */
export const describeAudioFormat = (format: AudioFormat) =>
  [format.container, format.codec, format.sampleRate && `${format.sampleRate} Hz`, format.channels && `${format.channels} ch`]
    .filter(Boolean)
    .join(" ");
