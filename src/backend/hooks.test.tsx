// SPDX-License-Identifier: AGPL-3.0-only
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Backend, Unlisten } from "./backend";
import { BackendProvider } from "./context";
import { useBackendEvent, useLoad } from "./hooks";
import { intercepted } from "./testing/intercept";
import { stubBackend } from "./testing/stub";

afterEach(cleanup);

const around =
  (backend: Backend) =>
  ({ children }: { children: ReactNode }) => <BackendProvider backend={backend}>{children}</BackendProvider>;

describe("useLoad", () => {
  it("loads, fails, and loads again on request", async () => {
    const backend = intercepted(stubBackend({ commands: { appInfo: { version: "0.1.0", mdkVersion: "0.24.0", mdkCommit: "abc" } } }));
    backend.refuse("appInfo");
    const { result } = renderHook(() => useLoad(backend.commands.appInfo));
    expect(result.current.state).toEqual({ status: "loading" });
    await waitFor(() => expect(result.current.state.status).toBe("failed"));
    act(() => result.current.reload());
    expect(result.current.state).toEqual({ status: "loading" });
    await waitFor(() => expect(result.current.state).toMatchObject({ status: "ready", data: { version: "0.1.0" } }));
    expect(backend.calls("appInfo").length).toBe(2);
  });

  it("never shows the answer to an earlier question", async () => {
    const answers: Record<string, (value: string) => void> = {};
    const question = (name: string) => () =>
      new Promise<string>((resolve) => {
        answers[name] = resolve;
      });
    const [first, second] = [question("first"), question("second")];
    const seen: unknown[] = [];
    const { rerender } = renderHook(
      ({ load }) => {
        const { state } = useLoad(load);
        seen.push(state.status === "ready" ? state.data : state.status);
      },
      { initialProps: { load: first } },
    );
    await act(async () => answers.first?.("one"));
    rerender({ load: second });
    expect(seen.at(-1)).toBe("loading");
    const before = seen.length;
    await act(async () => answers.first?.("one, late"));
    await act(async () => answers.second?.("two"));
    expect(seen.slice(before)).toEqual(["two"]);
  });

  it("ignores an answer that comes out of order", async () => {
    const resolvers: ((value: string) => void)[] = [];
    const load = () => new Promise<string>((resolve) => resolvers.push(resolve));
    const { result } = renderHook(() => useLoad(load));
    act(() => result.current.reload());
    await act(async () => resolvers[1]?.("new"));
    await act(async () => resolvers[0]?.("old"));
    expect(result.current.state).toEqual({ status: "ready", data: "new" });
  });
});

describe("useBackendEvent", () => {
  it("runs the latest handler while the component is shown", async () => {
    const backend = stubBackend();
    const seen: string[] = [];
    const { rerender, unmount } = renderHook(
      ({ name }) => useBackendEvent("appFocusChanged", ({ focused }) => seen.push(`${name} ${focused}`)),
      { initialProps: { name: "one" }, wrapper: around(backend) },
    );
    backend.emit("appFocusChanged", { focused: true });
    rerender({ name: "two" });
    backend.emit("appFocusChanged", { focused: false });
    unmount();
    backend.emit("appFocusChanged", { focused: true });
    expect(seen).toEqual(["one true", "two false"]);
  });

  it("stops listening when the component is gone before the listening began", async () => {
    const backend = stubBackend();
    const stop = vi.fn();
    let begin: (stop: Unlisten) => void = () => {};
    backend.listen = () =>
      new Promise((resolve) => {
        begin = resolve;
      });
    const { unmount } = renderHook(() => useBackendEvent("appFocusChanged", () => {}), { wrapper: around(backend) });
    unmount();
    expect(stop).not.toHaveBeenCalled();
    await act(async () => begin(stop));
    expect(stop).toHaveBeenCalledOnce();
  });

  it("says so when it cannot listen, without the reason", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const backend = stubBackend();
    backend.listen = () => Promise.reject(new Error("nsec1secret"));
    renderHook(() => useBackendEvent("appFocusChanged", () => {}), { wrapper: around(backend) });
    await waitFor(() => expect(said.mock.calls).toEqual([["Could not listen to appFocusChanged"]]));
    said.mockRestore();
  });
});
