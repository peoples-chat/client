// SPDX-License-Identifier: AGPL-3.0-only
// The English text, one file per feature. A key is the file's name, a dot and the key in it: "chats.empty".
import { accountSettings } from "./accountSettings";
import { app } from "./app";
import { attach } from "./attach";
import { background } from "./background";
import { calls } from "./calls";
import { chatDetails } from "./chatDetails";
import { chats } from "./chats";
import { composer } from "./composer";
import { desktop } from "./desktop";
import { devices } from "./devices";
import { emoji } from "./emoji";
import { forward } from "./forward";
import { errors } from "./errors";
import { groupDetails } from "./groupDetails";
import { groupLifecycle } from "./groupLifecycle";
import { help } from "./help";
import { invites } from "./invites";
import { linkPreviews } from "./linkPreviews";
import { wall } from "./wall";
import { location } from "./location";
import { lock } from "./lock";
import { media } from "./media";
import { messageActions } from "./messageActions";
import { messages } from "./messages";
import { nav } from "./nav";
import { newGroup } from "./newGroup";
import { notifications } from "./notifications";
import { notificationText } from "./notificationText";
import { onboarding } from "./onboarding";
import { people } from "./people";
import { polls } from "./polls";
import { profile } from "./profile";
import { radio } from "./radio";
import { relaySetup } from "./relaySetup";
import { remoteSigner } from "./remoteSigner";
import { runtimeError } from "./runtimeError";
import { safety } from "./safety";
import { search } from "./search";
import { settings } from "./settings";
import { share } from "./share";
import { systemSettings } from "./systemSettings";
import { theme } from "./theme";
import { threads } from "./threads";
import { timeline } from "./timeline";
import { ui } from "./ui";
import { updates } from "./updates";
import { voice } from "./voice";

export const en = {
  accountSettings,
  app,
  attach,
  background,
  calls,
  chatDetails,
  chats,
  composer,
  desktop,
  devices,
  emoji,
  forward,
  errors,
  groupDetails,
  groupLifecycle,
  help,
  invites,
  linkPreviews,
  wall,
  location,
  lock,
  media,
  messageActions,
  messages,
  nav,
  newGroup,
  notifications,
  notificationText,
  onboarding,
  people,
  polls,
  profile,
  radio,
  relaySetup,
  remoteSigner,
  runtimeError,
  safety,
  search,
  settings,
  share,
  systemSettings,
  theme,
  threads,
  timeline,
  ui,
  updates,
  voice,
} as const;
