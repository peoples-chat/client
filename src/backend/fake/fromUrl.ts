// SPDX-License-Identifier: AGPL-3.0-only
// The browser build's fake, as its address asks, so a person or a browser test can look at any state of a screen:
//   /?hold=appInfo                         the command never answers: the screen loads
//   /?refuse=appInfo                       the call throws
//   /?fail=normalizeMemberRef:RuntimeBusy  the command answers with that error
// Each can be repeated, and lasts until the page is opened without it. And:
//   /?new                                  a new install: no accounts, and no chats in those that are made
//   /?phone                                an iPhone; /?phone=android an Android phone
//   /?phone&notifications=denied           one that refused notifications (or `granted`; at first nobody was asked)
//   /?phone&photos=limited                 its owner allows only some photos when asked for the library (or `denied`;
//                                          at first `full`; #1062)
//   /?phone&save=denied                    one that refused adding to the photo library: Save to phone opens the share
//                                          sheet (or `failed`: the library does not take it; at first it saves, #1063)
//   /?dialog                               the app on a computer: + opens its open panel, not the web view's file field;
//                                          on a Mac (the default computer) Photos and videos opens the Photos picker (#1078)
//   /?dialog=long-video                    and Photos and videos (the Photos picker on a Mac, the open panel elsewhere)
//                                          gives a 120 MB video, too large to send (#1083)
//   /?computer=linux                       a Linux computer, or `windows`: radios pair over USB alone (at first a Mac, #1045)
//   /?wall                                 the wall on profiles, which the app does not have yet (docs/wall-plan.md)
//   /?previews                             link previews are on (they are off at first, as in White Noise)
//   /?link=<link>                          the app was opened with that link, on a phone or a computer (#398:
//                                          `/?new&link=…` is an invite link opened before there is a profile)
//   /?diagnostics=ask                      the device never answered the diagnostics question (the app does not ask it: #1021)
//   /?call=incoming                        Ana calls once the account follows its calls (or `answered`, `failed`:
//                                          a call to Ana that is answered, or whose connection fails; areas/calls.ts)
//   /?calls=none                           a build without a call engine (or not started): no call buttons (#997)
//   /?phone&pushBuild                      a build with push (#1089): the system gives a token when asked. `pushBuild=no-token`:
//                                          it never answers; `pushBuild=token-fails`: it says it failed; `pushBuild=no-play`:
//                                          an Android phone without Google Play services; `pushBuild=no-firebase`: without
//                                          Firebase. (`?push=<relay>` is tests/browser/settings' push server.)
//   /?update=0.2.0                         the updater's first check finds that version (or `fail`: it fails; at first nothing newer)
//   /?updater=noKey                        a computer without the updater, and why: `notInBuild`, `noKey`, `packageManaged`,
//                                          `proxy` (a phone never has one; areas/updates.ts)
// The sign-up's journal and the account the app opens, files of the core's, are in the web view's storage here, so a
// reload keeps them (signUp.ts, root.ts).
import {
  type CommandError,
  type CommandName,
  type DesktopSystem,
  errorCodes,
  type FallibleCommandName,
  type NotificationPermission,
  type PhotoAccess,
  type UpdatesOff,
} from "../backend";
import { createFakeBackend, type FakeBackend, fakeCallScenarios, fakeFileDialog, fakePhone, fakePush } from ".";
import type { FakePush } from "./areas/phone";
import { fakeLibrary, fakeShare } from "./areas/share";
import { setWallEnabled } from "../../features/wall/enabled";
import { storedBackups } from "./backups";
import { storedChoice } from "./root";
import { storedJournal } from "./signUp";
import { createFakeWall } from "./wall";

const permissions: readonly string[] = ["notDetermined", "denied", "granted"] satisfies NotificationPermission[];
const photoAnswers: readonly string[] = ["full", "limited", "denied"] satisfies PhotoAccess[];
const computers: readonly string[] = ["macos", "windows", "linux"] satisfies DesktopSystem[];
const updatersOff: readonly string[] = ["notInBuild", "noKey", "packageManaged", "proxy"] satisfies UpdatesOff[];
const pushBuilds: Record<string, Partial<FakePush>> = {
  "": {},
  "no-token": { token: "never" },
  "token-fails": { token: "fails" },
  "no-play": { playServices: false },
  "no-firebase": { firebase: false },
};

export function fakeBackendFromUrl(search: string, given?: FakeBackend): FakeBackend {
  const params = new URLSearchParams(search);
  const isNew = params.has("new");
  const android = { system: "android", biometry: "none" } as const;
  const asked = params.get("notifications") ?? "notDetermined";
  if (!permissions.includes(asked)) throw new Error(`There is no permission ${asked}`);
  const notificationPermission = asked as NotificationPermission;
  const photos = params.get("photos") ?? "full";
  if (!photoAnswers.includes(photos)) throw new Error(`There is no photos=${photos}`);
  const save = params.get("save");
  if (save !== null && save !== "denied" && save !== "failed") throw new Error(`There is no save=${save}`);
  const push = params.get("pushBuild");
  if (push !== null && !Object.hasOwn(pushBuilds, push)) throw new Error(`There is no pushBuild=${push}`);
  const link = params.get("link");
  const phone = params.has("phone")
    ? fakePhone({
        ...(params.get("phone") === "android" && android),
        link,
        ...(push !== null && { push: fakePush(pushBuilds[push]) }),
        notificationPermission,
        share: fakeShare({
          library: fakeLibrary({ answer: photos as PhotoAccess }),
          ...(save !== null && { photosAnswer: { type: save } }),
        }),
      })
    : null;
  const dialog = params.get("dialog");
  if (dialog !== null && dialog !== "" && dialog !== "long-video") throw new Error(`There is no dialog=${dialog}`);
  const longVideo = { fileName: "Long video.mov", mediaType: "video/quicktime", byteCount: 120_000_000 };
  const fileDialog =
    dialog === null ? null : dialog === "long-video" ? fakeFileDialog({ gives: { photosAndVideos: [longVideo], files: [] } }) : fakeFileDialog();
  const macPhotos =
    dialog === "long-video" ? fakeShare({ copyMs: 800, picks: [{ handle: "picked-long", ...longVideo }] }) : undefined;
  // A bare `?computer` (the browser tests' "a computer, not a phone") is the default Mac.
  const computer = params.get("computer") || "macos";
  if (!computers.includes(computer)) throw new Error(`There is no computer ${computer}`);
  const update = params.get("update");
  if (update === "") throw new Error("There is no update=");
  const updater = params.get("updater");
  if (updater !== null && !updatersOff.includes(updater)) throw new Error(`There is no updater=${updater}`);
  // A computer's link comes as a phone's does: once.
  let waiting = phone ? null : link;
  const opened = waiting === null ? {} : {
    takeOpenedLink: async () => {
      const taken = waiting;
      waiting = null;
      return taken;
    },
  };
  const backend =
    given ??
    createFakeBackend(opened, { phone, fileDialog, ...(macPhotos && { macPhotos }), computer: computer as DesktopSystem,
      ...(isNew && { seedChats: () => [] }),
      ...(update !== null && { updateAnswers: [update] }),
      ...(updater !== null && { updatesOff: updater as UpdatesOff }),
      // The node tests have no web storage.
      ...(typeof localStorage !== "undefined" && {
        signUpJournal: storedJournal(localStorage),
        sessionChoice: storedChoice(localStorage),
        backups: storedBackups(localStorage),
      }),
    });
  if (isNew) backend.setAccounts([]);
  backend.wall = createFakeWall();
  if (params.has("wall")) setWallEnabled(true);
  if (params.has("previews")) void backend.commands.setLinkPreviewsEnabled(true);
  const diagnostics = params.get("diagnostics");
  if (diagnostics !== null && diagnostics !== "ask") throw new Error(`There is no diagnostics=${diagnostics}`);
  if (diagnostics === "ask") backend.setDiagnosticsConsent("acceptanceRequired");
  const calls = params.get("calls");
  if (calls !== null && calls !== "none") throw new Error(`There is no calls=${calls}`);
  if (calls === "none") backend.calling.setAvailable(false);
  const call = params.get("call");
  if (call !== null) {
    const scenario = fakeCallScenarios.find((known) => known === call);
    if (!scenario) throw new Error(`There is no call=${call}`);
    backend.calling.play(scenario);
  }
  const command = (name: string): CommandName => {
    if (!Object.hasOwn(backend.commands, name)) throw new Error(`There is no command ${name}`);
    return name as CommandName;
  };
  for (const name of params.getAll("hold")) backend.hold(command(name));
  for (const name of params.getAll("refuse")) backend.refuse(command(name), Number.POSITIVE_INFINITY);
  for (const item of params.getAll("fail")) {
    const [name = "", code = ""] = item.split(":");
    if (!(errorCodes as readonly string[]).includes(code)) throw new Error(`There is no error ${code}`);
    // The code alone: what else an error carries is not shown.
    const error = { code } as CommandError;
    backend.fail(command(name) as FallibleCommandName, error, Number.POSITIVE_INFINITY);
  }
  return backend;
}
