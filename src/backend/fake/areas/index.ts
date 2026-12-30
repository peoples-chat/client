// SPDX-License-Identifier: AGPL-3.0-only
// The fake's commands, by the areas of core/crates/tauri/src/commands/. A command that no area has is a type error here.
import type { Commands } from "../../backend";
import type { FakeContext } from "../context";
import { accounts } from "./accounts";
import { app } from "./app";
import { background } from "./background";
import { calls } from "./calls";
import { chats } from "./chats";
import { conversation } from "./conversation";
import { desktop } from "./desktop";
import { devices } from "./devices";
import { emoji } from "./emoji";
import { forward } from "./forward";
import { group_lifecycle } from "./group_lifecycle";
import { groups } from "./groups";
import { invites } from "./invites";
import { key_export } from "./key_export";
import { lifecycle } from "./lifecycle";
import { link_previews } from "./link_previews";
import { linking } from "./linking";
import { local_notifications } from "./local_notifications";
import { lock } from "./lock";
import { media_read } from "./media_read";
import { media_write } from "./media_write";
import { messages } from "./messages";
import { mutations } from "./mutations";
import { network } from "./network";
import { nip46 } from "./nip46";
import { notifications, withChatMutes } from "./notifications";
import { onboarding } from "./onboarding";
import { people } from "./people";
import { phone } from "./phone";
import { polls } from "./polls";
import { radio } from "./radio";
import { safety } from "./safety";
import { search } from "./search";
import { settings } from "./settings";
import { share } from "./share";
import { stickers } from "./stickers";
import { storage } from "./storage";
import { subscriptions } from "./subscriptions";
import { threads } from "./threads";
import { updates } from "./updates";

const areas = {
  accounts,
  app,
  background,
  calls,
  chats,
  conversation,
  desktop,
  devices,
  emoji,
  forward,
  group_lifecycle,
  groups,
  invites,
  key_export,
  lifecycle,
  link_previews,
  linking,
  local_notifications,
  lock,
  media_read,
  media_write,
  messages,
  mutations,
  network,
  nip46,
  notifications,
  onboarding,
  people,
  phone,
  polls,
  radio,
  safety,
  search,
  settings,
  share,
  stickers,
  storage,
  subscriptions,
  threads,
  updates,
};

/** All the areas' commands together. */
type Merged<Area> = (Area extends unknown ? (area: Area) => void : never) extends (area: infer All) => void ? All : never;
type Built = Merged<ReturnType<(typeof areas)[keyof typeof areas]>>;

export function allCommands(context: FakeContext): Commands {
  const commands: Built = Object.assign(
    {},
    ...Object.values(areas).map((area: (context: FakeContext) => Partial<Commands>) => area(context)),
  );
  return { ...commands, ...withChatMutes(commands) };
}
