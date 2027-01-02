// SPDX-License-Identifier: AGPL-3.0-only
// The updater of the direct downloads over the fake, and what the real commands send. The rules are those of
// core/crates/domain/src/updates/ (docs/updates.md, #379).
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { UpdatePhase, UpdateStatus } from "./backend";
import { createFakeBackend, FAKE_CURRENT_VERSION, fakePhone } from "./fake";
import { fakeBackendFromUrl } from "./fake/fromUrl";
import { createTauriBackend } from "./tauri";

afterEach(() => clearMocks());

async function told(backend: ReturnType<typeof createFakeBackend>) {
  const phases: UpdatePhase[] = [];
  await backend.listen("updateStatusChanged", ({ status }) => phases.push(status.phase));
  return phases;
}

const until = async (check: () => boolean) => {
  for (let tries = 0; tries < 200 && !check(); tries += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(check()).toBe(true);
};

describe("the updater over the fake", () => {
  it("is there on a computer, idle and with automatic checks on; a phone has none", async () => {
    const computer = createFakeBackend();
    expect(await computer.commands.updateStatus()).toEqual({
      phase: { type: "idle" },
      currentVersion: FAKE_CURRENT_VERSION,
      automaticChecks: true,
      lastCheckedAt: null,
      shown: true,
      rowAction: "check",
      band: null,
    } satisfies UpdateStatus);
    const phone = createFakeBackend({}, { phone: fakePhone() });
    expect((await phone.commands.updateStatus()).phase).toEqual({ type: "off", reason: "notInBuild" });
    expect(await phone.commands.downloadUpdate()).toEqual({ status: "error", error: { code: "off" } });
    expect(await phone.commands.restartToUpdate()).toEqual({ status: "error", error: { code: "off" } });
    expect((await phone.commands.checkForUpdate()).phase.type).toBe("off");
  });

  it("finds a version, downloads it only when asked with its progress, and restarts into it", async () => {
    const backend = createFakeBackend({}, { updateAnswers: ["0.2.0"] });
    backend.updates.downloadStepMs = 1;
    const phases = await told(backend);
    expect(await backend.commands.downloadUpdate()).toEqual({ status: "error", error: { code: "nothingToDownload" } });
    const found = await backend.commands.checkForUpdate();
    expect(found.phase).toEqual({ type: "available", version: "0.2.0", notes: "Faster start, and fixes." });
    expect(found.lastCheckedAt).toBeTypeOf("number");
    expect(await backend.commands.restartToUpdate()).toEqual({ status: "error", error: { code: "notReady" } });
    const started = await backend.commands.downloadUpdate();
    expect(started.status === "ok" && started.data.phase).toEqual({ type: "downloading", version: "0.2.0", downloaded: 0, total: null });
    expect(await backend.commands.downloadUpdate()).toEqual({ status: "error", error: { code: "busy" } });
    await until(() => phases.at(-1)?.type === "ready");
    expect(phases.map(({ type }) => type)).toEqual(["checking", "available", "downloading", "downloading", "downloading", "downloading", "downloading", "ready"]);
    expect(phases[6]).toMatchObject({ downloaded: 48_000_000, total: 48_000_000 });
    const restarted = await backend.commands.restartToUpdate();
    expect(restarted.status === "ok" && restarted.data).toMatchObject({ currentVersion: "0.2.0", phase: { type: "idle" } });
  });

  it("says which step failed, and a found update can be downloaded again", async () => {
    const backend = createFakeBackend({}, { updateAnswers: ["fail", "0.2.0"] });
    backend.updates.downloadStepMs = 1;
    expect((await backend.commands.checkForUpdate()).phase).toEqual({ type: "failed", stage: "check", version: null });
    await backend.commands.checkForUpdate();
    backend.updates.failNextDownload();
    const phases = await told(backend);
    await backend.commands.downloadUpdate();
    await until(() => phases.at(-1)?.type === "failed");
    expect(phases.at(-1)).toEqual({ type: "failed", stage: "download", version: "0.2.0" });
    await backend.commands.downloadUpdate();
    await until(() => phases.at(-1)?.type === "ready");
    backend.updates.failNextInstall();
    const failed = await backend.commands.restartToUpdate();
    expect(failed.status === "ok" && failed.data.phase).toEqual({ type: "failed", stage: "install", version: "0.2.0" });
  });

  it("joins a check under way instead of asking twice", async () => {
    const backend = createFakeBackend({}, { updateAnswers: ["0.2.0", "0.3.0"] });
    const [first, second] = await Promise.all([backend.commands.checkForUpdate(), backend.commands.checkForUpdate()]);
    expect(first).toEqual(second);
    expect(backend.updates.answers).toEqual(["0.3.0"]);
  });

  it("keeps the choice of automatic checks and tells it", async () => {
    const backend = createFakeBackend();
    const statuses: UpdateStatus[] = [];
    await backend.listen("updateStatusChanged", ({ status }) => statuses.push(status));
    const off = await backend.commands.setAutomaticUpdateChecks(false);
    expect(off.status === "ok" && off.data.automaticChecks).toBe(false);
    expect((await backend.commands.updateStatus()).automaticChecks).toBe(false);
    expect(statuses.map(({ automaticChecks }) => automaticChecks)).toEqual([false]);
  });

  it("is steered by the address of the browser build", async () => {
    const found = fakeBackendFromUrl("?update=0.2.0");
    expect((await found.commands.checkForUpdate()).phase).toMatchObject({ type: "available", version: "0.2.0" });
    expect((await fakeBackendFromUrl("?update=fail").commands.checkForUpdate()).phase).toMatchObject({ stage: "check" });
    for (const reason of ["notInBuild", "noKey", "packageManaged", "proxy"] as const) {
      expect((await fakeBackendFromUrl(`?updater=${reason}`).commands.updateStatus()).phase).toEqual({ type: "off", reason });
    }
    expect(() => fakeBackendFromUrl("?updater=later")).toThrow("There is no updater=later");
  });
});

describe("the real updater commands", () => {
  it("send what the Rust side takes", async () => {
    const calls: [string, unknown][] = [];
    const status = { phase: { type: "idle" }, currentVersion: "0.1.11", automaticChecks: true, lastCheckedAt: null };
    mockIPC((command, args) => {
      calls.push([command, args]);
      return status;
    });
    const { commands } = createTauriBackend();
    expect(await commands.updateStatus()).toEqual(status);
    await commands.checkForUpdate();
    await commands.downloadUpdate();
    await commands.restartToUpdate();
    await commands.setAutomaticUpdateChecks(false);
    expect(calls).toEqual([
      ["update_status", {}],
      ["check_for_update", {}],
      ["download_update", {}],
      ["restart_to_update", {}],
      ["set_automatic_update_checks", { enabled: false }],
    ]);
  });
});
