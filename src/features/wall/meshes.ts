// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. The things' shapes and light. The shapes are in the code itself, as the window may not `fetch` the
// app's own files (connect-src in src-tauri/tauri.conf.json). This file is loaded with the first wall that is looked at.
import bookShape from "../../styles/objects/wall/book.bin?url&inline";
import boxShape from "../../styles/objects/wall/box.bin?url&inline";
import cartridgeShape from "../../styles/objects/wall/cartridge.bin?url&inline";
import cassetteShape from "../../styles/objects/wall/cassette.bin?url&inline";
import frameShape from "../../styles/objects/wall/frame.bin?url&inline";
import tapeShape from "../../styles/objects/wall/tape.bin?url&inline";
import bookLight from "../../styles/objects/wall/book-light.webp";
import boxLight from "../../styles/objects/wall/box-light.webp";
import cartridgeLight from "../../styles/objects/wall/cartridge-light.webp";
import cassetteLight from "../../styles/objects/wall/cassette-light.webp";
import frameLight from "../../styles/objects/wall/frame-light.webp";
import tapeLight from "../../styles/objects/wall/tape-light.webp";
import type { ThingName } from "./things";

export const meshes: Readonly<Record<ThingName, { shape: string; light: string }>> = {
  cassette: { shape: cassetteShape, light: cassetteLight },
  cartridge: { shape: cartridgeShape, light: cartridgeLight },
  tape: { shape: tapeShape, light: tapeLight },
  frame: { shape: frameShape, light: frameLight },
  book: { shape: bookShape, light: bookLight },
  box: { shape: boxShape, light: boxLight },
};
