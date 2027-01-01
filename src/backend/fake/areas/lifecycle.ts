// SPDX-License-Identifier: AGPL-3.0-only
import type { FakeArea, FakeContext } from "../context";

export const lifecycle = (({ runtime, root, erased }: FakeContext) => {
  erased.push(() => root.forget());
  return {
  ...root.commands,
  runtimeState: async () => runtime.state(),
  startRuntime: async () => {
    if (runtime.state().phase === "closed") return { status: "error", error: { code: "runtimeUnavailable" } };
    if (runtime.state().phase === "running") return { status: "ok", data: runtime.state() };
    runtime.setPhase("starting");
    const failure = runtime.takeStartFailure();
    if (failure) {
      runtime.setPhase("failed", failure);
      return { status: "error", error: failure };
    }
    runtime.setPhase("running");
    return { status: "ok", data: runtime.state() };
  },
  };
}) satisfies FakeArea;
