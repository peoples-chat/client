// SPDX-License-Identifier: AGPL-3.0-only
// A ref is written after the commit, never while rendering (the Fable review of 2026-12-02, F14).
import { act, cleanup, render } from "@testing-library/react";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type RefObject, startTransition, Suspense, use, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useLatest } from "./useLatest";

afterEach(cleanup);

const never = new Promise<never>(() => {});

function Waits({ waits }: { waits: boolean }) {
  if (waits) use(never);
  return null;
}

describe("useLatest", () => {
  it("holds the committed value, and not one of a render React dropped", async () => {
    let seen: Readonly<RefObject<string>> | null = null;
    let change: (value: string) => void = () => {};
    function Holder() {
      const [value, setValue] = useState("a");
      change = setValue;
      seen = useLatest(value);
      return (
        <Suspense fallback={null}>
          <Waits waits={value === "dropped"} />
        </Suspense>
      );
    }
    render(<Holder />);
    expect(seen!.current).toBe("a");

    act(() => change("b"));
    expect(seen!.current).toBe("b");

    // A transition whose render suspends is not committed: the screen and the ref stay as they were.
    await act(async () => startTransition(() => change("dropped")));
    expect(seen!.current).toBe("b");
  });
});

describe("the sources", () => {
  /** Every file under `folder`, but the tests. */
  function sources(folder: string): string[] {
    return readdirSync(folder).flatMap((name) => {
      const path = join(folder, name);
      if (statSync(path).isDirectory()) return sources(path);
      return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
    });
  }

  it("write no ref in the body of a component or hook", () => {
    // The body of a top-level function is indented by two spaces; effects and callbacks are deeper.
    const written = /^ {2}[\w.]+\.current(\s*[-+*]?=[^=]|\+\+|--)/m;
    const offenders = sources(join(__dirname, "..")).filter((path) => written.test(readFileSync(path, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("find no element by its test id: test ids are for tests (CLAUDE.md)", () => {
    const byTestId = /querySelector(All)?(<[^>]*>)?\([^)]*data-testid/;
    const offenders = sources(join(__dirname, "..")).filter((path) => byTestId.test(readFileSync(path, "utf8")));
    expect(offenders).toEqual([]);
  });
});
