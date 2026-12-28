// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source.

/** What is in a `data:` address. */
export function bytesOf(data: string): Uint8Array<ArrayBuffer> {
  const text = atob(data.slice(data.indexOf(",") + 1));
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}
