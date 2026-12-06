// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/conversation/media/
// MediaViewerMessageActions.kt (payloadFor: the page's message, looked up by its id)
// The message a picture or film of the viewer belongs to, also when it is not among the loaded messages: the media library's,
// and those paged to in the history.
import { useEffect, useState } from "react";
import type { Backend, TimelineMessageRecord } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import type { MediaItem } from "./rules";

/** The most messages read around the time. More than this many in three seconds of one chat are not looked through. */
const aroundLimit = 200;

/**
 * The chat's message with this id, from the messages of its second (and the ones beside it, whatever the bounds include);
 * null when it is not there any more.
 */
export async function lookUpMessage(
  backend: Backend,
  scopeId: string,
  groupIdHex: string,
  messageIdHex: string,
  timelineAt: number,
): Promise<TimelineMessageRecord | null> {
  const page = await unwrap(
    backend.commands.timelineMessages(scopeId, {
      groupIdHex,
      since: Math.max(0, timelineAt - 1),
      until: timelineAt + 1,
      limit: aroundLimit,
    }),
  );
  return page.messages.find((row) => row.messageIdHex === messageIdHex) ?? null;
}

/**
 * The message of what is shown: the loaded one when it is loaded, else MDK's, read again when `revision` changes, as a
 * message can be deleted meanwhile. Null while it is read, when it could not be, and when it is gone.
 */
export function useMessageOf(
  scopeId: string,
  groupIdHex: string,
  item: MediaItem | undefined,
  loaded: TimelineMessageRecord | undefined,
  revision: unknown,
): TimelineMessageRecord | null {
  const backend = useBackend();
  const [found, setFound] = useState<{ id: string; row: TimelineMessageRecord | null } | null>(null);
  const wanted = loaded || !item ? null : item;
  const id = wanted?.messageIdHex ?? null;
  const timelineAt = wanted?.timelineAt ?? 0;
  useEffect(() => {
    if (id === null) return;
    let current = true;
    lookUpMessage(backend, scopeId, groupIdHex, id, timelineAt).then(
      (row) => current && setFound({ id, row }),
      () => current && setFound({ id, row: null }),
    );
    return () => {
      current = false;
    };
  }, [backend, scopeId, groupIdHex, id, timelineAt, revision]);
  if (loaded) return loaded;
  return found !== null && found.id === id ? found.row : null;
}
