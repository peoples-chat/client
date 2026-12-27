// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. Whether things can be drawn: their shapes and the covers on them are loaded.
import { useEffect, useState } from "react";
import type { WallPiece } from "../../backend/wall";
import { useCovers } from "./covers";
import { loadThings } from "./renderer";

export function useThings(pieces: readonly WallPiece[]): boolean {
  const covers = useCovers(pieces);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let current = true;
    void loadThings().then(() => current && setReady(true));
    return () => {
      current = false;
    };
  }, []);
  return ready && covers;
}
