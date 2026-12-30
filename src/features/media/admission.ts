// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/GiphyRemoteMedia.swift (GiphyPlaybackBudget)
// How many GIFs play at once. Which GIFs may play at all is the core's to say (core/crates/media/src/gif.rs).

/** Only so many GIFs play at once; the others wait their turn. */
export function createPlaybackBudget(most: number) {
  let playing = 0;
  const waiting: (() => void)[] = [];
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else playing -= 1;
  };
  return {
    /** Calls `play` when there is room, at once or later. What it answers gives the room back. */
    acquire(play: () => void): () => void {
      let state: "waiting" | "playing" | "over" = "waiting";
      const start = () => {
        state = "playing";
        play();
      };
      if (playing < most) {
        playing += 1;
        start();
      } else {
        waiting.push(start);
      }
      return () => {
        if (state === "waiting") waiting.splice(waiting.indexOf(start), 1);
        else if (state === "playing") release();
        state = "over";
      };
    },
  };
}

export const playbackBudget = createPlaybackBudget(6);
