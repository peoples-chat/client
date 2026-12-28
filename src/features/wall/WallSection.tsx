// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. NOT IN THE APP YET: the wall waits for its back end (docs/wall-plan.md) and is off behind
// "Profile wall (experimental)" in Developer tools. Where it goes in the app is here: each of these is nothing at all while
// the toggle is off or `backend.wall` is missing, and then none of the wall's code is loaded either.
import { lazy, Suspense } from "react";
import { useOptionalBackend } from "../../backend/context";
import type { WallBackend } from "../../backend/wall";
import { useChatScope } from "../chats/useChats";
import { useWallEnabled } from "./enabled";
import { linkIn, siteOf } from "./links";

const SomebodysWall = lazy(() => import("./SomebodysWall"));
const OwnWall = lazy(() => import("./OwnWall"));
const ChatThing = lazy(() => import("./ChatThing"));

/** The back end of the walls, or null: then there is no wall anywhere. */
export function useWallBackend(): WallBackend | null {
  const enabled = useWallEnabled();
  const wall = useOptionalBackend()?.wall ?? null;
  return enabled ? wall : null;
}

/** On somebody's profile, and in the details of the chat with them. */
export function SomebodysWallSection(props: { scopeId: string; accountIdHex: string; name: string }) {
  const wall = useWallBackend();
  if (!wall) return null;
  return (
    <Suspense fallback={null}>
      <SomebodysWall key={props.accountIdHex} wall={wall} {...props} />
    </Suspense>
  );
}

/** On one's own profile. */
export function OwnWallSection({ accountIdHex }: { accountIdHex: string }) {
  const wall = useWallBackend();
  return wall && <OwnWallInScope wall={wall} accountIdHex={accountIdHex} />;
}
function OwnWallInScope({ wall, accountIdHex }: { wall: WallBackend; accountIdHex: string }) {
  const { state } = useChatScope();
  const scopeId = state.status === "ready" ? state.data?.scopeId : undefined;
  if (scopeId === undefined) return null;
  return (
    <Suspense fallback={null}>
      <OwnWall key={scopeId} wall={wall} scopeId={scopeId} accountIdHex={accountIdHex} />
    </Suspense>
  );
}

/** The first of a message's links that goes to something that can hang on a wall. */
export const linkToThing = (links: readonly string[]): string | null => links.find((link) => siteOf(linkIn(link)) !== null) ?? null;

/** On a message, in place of the preview of that link. */
export function ChatThingPart({ scopeId, link, wall }: { scopeId: string; link: string; wall: WallBackend }) {
  return (
    <Suspense fallback={null}>
      <ChatThing key={link} wall={wall} scopeId={scopeId} link={link} />
    </Suspense>
  );
}
