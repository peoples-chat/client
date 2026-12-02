// SPDX-License-Identifier: AGPL-3.0-only
// The browser build's fake, as its address asks, so a person or a browser test can look at any state of a screen:
//   /?hold=appInfo                         the command never answers: the screen loads
//   /?refuse=appInfo                       the call throws
//   /?fail=normalizeMemberRef:RuntimeBusy  the command answers with that error
// Each can be repeated, and lasts until the page is opened without it. And:
//   /?new                                  a new install: no accounts, and no chats in those that are made
import { type CommandError, type CommandName, errorCodes, type FallibleCommandName } from "../backend";
//   /?phone                                an iPhone; /?phone=android an Android phone
import { createFakeBackend, type FakeBackend, fakePhone } from ".";

export function fakeBackendFromUrl(search: string, given?: FakeBackend): FakeBackend {
  const params = new URLSearchParams(search);
  const isNew = params.has("new");
  const android = { system: "android", biometry: "none" } as const;
  const phone = params.has("phone") ? fakePhone(params.get("phone") === "android" ? android : {}) : null;
  const backend = given ?? createFakeBackend({}, { phone, ...(isNew && { seedChats: () => [] }) });
  if (isNew) backend.setAccounts([]);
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
