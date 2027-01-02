// SPDX-License-Identifier: AGPL-3.0-only
// The updater of the direct downloads, as core/crates/domain/src/updates/ answers (docs/updates.md): a computer has one, which finds
// what a test or the address says; a phone has none and says so. Checks are on until turned off.
import type { UpdateError, UpdatePhase, UpdateStatus, UpdatesOff } from "../../backend";
import type { FakeArea, FakeContext } from "../context";

/** What a check finds: a newer version, nothing newer (`null`), or a failure. */
export type FakeUpdateAnswer = string | null | "fail";

export interface FakeUpdatesControl {
  /** What the next checks find, in order; when none is left, nothing newer. */
  answers: FakeUpdateAnswer[];
  /** Makes a download fail, once. */
  failNextDownload(): void;
  /** Makes "Restart now" fail to install, once. */
  failNextInstall(): void;
  /** How long each quarter of a download takes. */
  downloadStepMs: number;
  /** Puts the updater in a phase at once, as if it had got there, and tells the page. */
  setPhase(phase: UpdatePhase): void;
}

export interface FakeUpdatesState extends FakeUpdatesControl {
  status: UpdateStatus;
  downloadFails: boolean;
  installFails: boolean;
}

export const FAKE_CURRENT_VERSION = "0.1.11";
const FAKE_SIZE = 48_000_000;

/** As `UpdateStatus::new` in core/crates/domain/src/updates/mod.rs: what About and the band offer in a phase. */
function offered(phase: UpdatePhase): Pick<UpdateStatus, "shown" | "rowAction" | "band"> {
  const shown = !(phase.type === "off" && phase.reason === "notInBuild");
  switch (phase.type) {
    case "off":
      return { shown, rowAction: null, band: null };
    case "idle":
    case "checking":
      return { shown, rowAction: "check", band: null };
    case "failed":
      // A failed check, or one that knows no update, has nothing to download again.
      return phase.stage === "check" || phase.version === null
        ? { shown, rowAction: "check", band: null }
        : { shown, rowAction: "download", band: "failed" };
    case "available":
      return { shown, rowAction: "download", band: "available" };
    case "downloading":
      return { shown, rowAction: "show", band: "downloading" };
    case "ready":
      return { shown, rowAction: "restart", band: "ready" };
  }
}

export function createFakeUpdates(
  emit: FakeContext["emit"],
  { off = null, answers = [] }: { off?: UpdatesOff | null; answers?: FakeUpdateAnswer[] } = {},
): FakeUpdatesState {
  const state: FakeUpdatesState = {
    status: {
      phase: off === null ? { type: "idle" } : { type: "off", reason: off },
      currentVersion: FAKE_CURRENT_VERSION,
      automaticChecks: true,
      lastCheckedAt: null,
      ...offered(off === null ? { type: "idle" } : { type: "off", reason: off }),
    },
    answers: [...answers],
    downloadFails: false,
    installFails: false,
    downloadStepMs: 250,
    failNextDownload: () => void (state.downloadFails = true),
    failNextInstall: () => void (state.installFails = true),
    setPhase(phase) {
      state.status = { ...state.status, phase, ...offered(phase) };
      emit("updateStatusChanged", { status: state.status });
    },
  };
  return state;
}

const unavailable = (code: UpdateError["code"]) => ({ status: "error" as const, error: { code } as UpdateError });
const ok = <Data>(data: Data) => ({ status: "ok" as const, data });

export const updates = (({ updates: state }: FakeContext) => {
  const enter = (phase: UpdatePhase) => state.setPhase(phase);
  const off = () => state.status.phase.type === "off";
  /** The version the last check found, which a download is for. */
  let found: string | null = null;
  let checking: Promise<UpdateStatus> | null = null;

  const check = async () => {
    enter({ type: "checking" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const answer = state.answers.shift() ?? null;
    if (answer === "fail") {
      found = null;
      enter({ type: "failed", stage: "check", version: null });
    } else {
      found = answer;
      state.status = { ...state.status, lastCheckedAt: Math.floor(Date.now() / 1000) };
      enter(answer === null ? { type: "idle" } : { type: "available", version: answer, notes: "Faster start, and fixes." });
    }
    return state.status;
  };

  return {
    updateStatus: async () => state.status,
    checkForUpdate: async () => {
      const { phase } = state.status;
      if (phase.type === "off" || phase.type === "downloading" || phase.type === "ready") return state.status;
      checking ??= check().finally(() => {
        checking = null;
      });
      return checking;
    },
    downloadUpdate: async () => {
      if (off()) return unavailable("off");
      const { phase } = state.status;
      if (phase.type === "downloading") return unavailable("busy");
      if (found === null || (phase.type !== "available" && phase.type !== "failed")) return unavailable("nothingToDownload");
      const version = found;
      enter({ type: "downloading", version, downloaded: 0, total: null });
      const started = state.status;
      void (async () => {
        for (let quarter = 1; quarter <= 4; quarter += 1) {
          await new Promise((resolve) => setTimeout(resolve, state.downloadStepMs));
          if (quarter === 2 && state.downloadFails) {
            state.downloadFails = false;
            enter({ type: "failed", stage: "download", version });
            return;
          }
          enter({ type: "downloading", version, downloaded: (FAKE_SIZE / 4) * quarter, total: FAKE_SIZE });
        }
        enter({ type: "ready", version });
      })();
      return ok(started);
    },
    restartToUpdate: async () => {
      if (off()) return unavailable("off");
      const { phase } = state.status;
      if (phase.type !== "ready") return unavailable("notReady");
      if (state.installFails) {
        state.installFails = false;
        enter({ type: "failed", stage: "install", version: phase.version });
        return ok(state.status);
      }
      // The app starts again in the new version.
      found = null;
      state.status = { ...state.status, currentVersion: phase.version };
      enter({ type: "idle" });
      return ok(state.status);
    },
    setAutomaticUpdateChecks: async (enabled: boolean) => {
      state.status = { ...state.status, automaticChecks: enabled };
      enter(state.status.phase);
      return ok(state.status);
    },
  };
}) satisfies FakeArea;
