// SPDX-License-Identifier: AGPL-3.0-only
import { readdirSync, readFileSync } from "node:fs";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../../app/App";
import type { PushErrorCode } from "../../backend/backend";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, fakePeople, fakePhone } from "../../backend/fake";
import { toasts } from "../../ui";
import { backendAccounts } from "../settings/account/rules";
import { pushErrorCode,pushErrorMessage } from "./push";

const account = fakePeople[0]!.accountIdHex;

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
});

describe("push errors", () => {
  it.each<[PushErrorCode, string]>([
    ["permissionDenied", "Notifications are disabled in system settings."],
    ["pushNotConfigured", "Native push server configuration is missing."],
    ["pushUnavailable", "Native push isn’t available on this device."],
    ["missingPushToken", "APNS has not returned a device token yet."],
    [
      "pushTokenTimedOut",
      "APNS did not return a new device token in time. Try again, or check notification permission in Settings.",
    ],
    ["pushTokenFailed", "APNS registration failed."],
  ])("%s has White Noise's words", (code, text) => {
    expect(pushErrorMessage({ code }, "apns")).toBe(text);
    expect(pushErrorCode({ code })).toBe(code);
  });

  it("name the service of the device", () => {
    expect(pushErrorMessage({ code: "missingPushToken" }, "fcm")).toBe("FCM has not returned a device token yet.");
  });

  it("are the general ones for anything else, without details", () => {
    const error = { code: "StorageFull", details: "/Users/secret" };
    expect(pushErrorCode(error)).toBeNull();
    expect(pushErrorMessage(error, "apns")).toBe("This device is out of storage. Free up some space and try again.");
    expect(pushErrorMessage({ code: "runtimeUnavailable" }, "apns")).not.toContain("runtimeUnavailable");
    expect(pushErrorMessage(new Error("secret"), "apns")).toBe("Something went wrong. Please try again.");
    for (const other of [null, "permissionDenied", {}, { code: 1 }, { code: "toString" }]) {
      expect(pushErrorCode(other)).toBeNull();
    }
  });
});

describe("a registration that failed", () => {
  it("is told in a toast", async () => {
    const backend = createFakeBackend();
    render(
      <BackendProvider backend={backend}>
        <App accounts={backendAccounts(backend)} />
      </BackendProvider>,
    );
    await screen.findByTestId("shell");
    act(() => backend.emit("pushRegistrationFailed", {}));
    const toast = screen.getByTestId("toast").textContent;
    expect(toast).toContain("Push registration failed");
    expect(toast).toContain("We'll keep trying in the background.");
  });
});

describe("the fake", () => {
  it("is a build without push, where everything about it answers that there is none", async () => {
    // As core/crates/domain/src/notify/push/off.rs: a computer has no push service, a phone no server.
    const computer = await createFakeBackend().commands.pushStatus();
    expect(computer.status === "ok" && computer.data.unavailable).toBe("unsupported");
    const { commands } = createFakeBackend({}, { phone: fakePhone() });
    const status = await commands.pushStatus();
    expect(status.status === "ok" && status.data.unavailable).toBe("notConfigured");
    const refused = { status: "error", error: { code: "pushUnavailable" } };
    expect(await commands.setNativePushEnabled(account, true)).toEqual(refused);
    expect(await commands.setNativePushEnabled(account, false)).toEqual(refused);
    expect(await commands.syncPushRegistration(account)).toEqual(refused);
    expect(await commands.pushRegistration(account)).toEqual(refused);
    expect(await commands.refreshPushToken()).toEqual(refused);
    expect(await commands.requestPushToken()).toEqual(refused);
    expect(pushErrorMessage(refused.error, "apns")).toBe("Native push isn’t available on this device.");
  });

  it("keeps each account's choices", async () => {
    const { commands } = createFakeBackend();
    const read = async (id: string) => {
      const answer = await commands.notificationSettings(id);
      return answer.status === "ok" && [answer.data.localNotificationsEnabled, answer.data.nativePushEnabled];
    };
    expect(await read(account)).toEqual([true, false]);
    await commands.setLocalNotificationsEnabled(account, false);
    expect(await read(account)).toEqual([false, false]);
    expect(await read(fakePeople[1]!.accountIdHex)).toEqual([true, false]);
    const unknown = { status: "error", error: { code: "UnknownAccount", accountRef: "nobody" } };
    expect(await commands.notificationSettings("nobody")).toEqual(unknown);
  });
});

describe("the screens", () => {
  // Push is offered by src/features/push alone, and only where `buildHasPush` says the build has it (#1089).
  it("reach push only through the push settings", () => {
    const commands = /\b(pushStatus|setNativePushEnabled|pushRegistration|syncPushRegistration|requestPushToken|refreshPushToken)\b/;
    const users = readdirSync("src", { recursive: true, encoding: "utf8" })
      .map((path) => path.replaceAll("\\", "/"))
      .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path) && !path.startsWith("backend/"))
      .filter((path) => commands.test(readFileSync(`src/${path}`, "utf8")));
    expect(users.sort()).toEqual(["features/push/NativePush.tsx", "features/push/delivery.ts"]);
  });
});
