// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary, renderErrorName, renderErrorReports } from ".";

let broken = true;
function Part({ text = "Whole" }: { text?: string }) {
  if (broken) throw new TypeError("Astrid wrote: a secret");
  return <p data-testid="part">{text}</p>;
}

const fallback = (retry: () => void) => (
  <button type="button" data-testid="again" onClick={retry}>
    Again
  </button>
);

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  broken = true;
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("a part that throws while rendering", () => {
  it("is stood in for, and what is beside it stays", () => {
    render(
      <>
        <p data-testid="beside">Beside</p>
        <ErrorBoundary fallback={fallback}>
          <Part />
        </ErrorBoundary>
      </>,
    );
    expect(screen.getByTestId("again")).toBeTruthy();
    expect(screen.getByTestId("beside").textContent).toBe("Beside");
    expect(screen.queryByTestId("part")).toBeNull();
  });

  it("is rendered once more on a retry, and stood in for again when it still throws", () => {
    render(
      <ErrorBoundary fallback={fallback}>
        <Part />
      </ErrorBoundary>,
    );
    fireEvent.click(screen.getByTestId("again"));
    expect(screen.getByTestId("again")).toBeTruthy();
    broken = false;
    fireEvent.click(screen.getByTestId("again"));
    expect(screen.getByTestId("part").textContent).toBe("Whole");
    expect(screen.queryByTestId("again")).toBeNull();
  });

  it("is rendered once more by itself when it shows something else, and not before", () => {
    const part = (key: string) => (
      <ErrorBoundary resetKey={key} fallback={fallback}>
        <Part text={key} />
      </ErrorBoundary>
    );
    const { rerender } = render(part("one"));
    broken = false;
    rerender(part("one"));
    expect(screen.getByTestId("again")).toBeTruthy();
    rerender(part("two"));
    expect(screen.getByTestId("part").textContent).toBe("two");
  });
});

describe("what is written about it", () => {
  it("is the kind of error, never its message", () => {
    expect(renderErrorName(new TypeError("a secret"))).toBe("TypeError");
    expect(renderErrorName("a secret")).toBe("string");

    const element = document.createElement("div");
    const root = createRoot(element, renderErrorReports);
    act(() =>
      root.render(
        <ErrorBoundary fallback={fallback}>
          <Part />
        </ErrorBoundary>,
      ),
    );
    expect(element.textContent).toBe("Again");
    const lines = logged.mock.calls.map((call: unknown[]) => call.map(String).join(" "));
    expect(lines).toContain("A part of the screen could not be shown: TypeError");
    expect(lines.join("\n")).not.toContain("secret");
    act(() => root.unmount());

    renderErrorReports.onUncaughtError(new RangeError("a secret"));
    expect(logged).toHaveBeenLastCalledWith("The app could not be shown: RangeError");
  });

  it("is so in the app as it starts", () => {
    expect(readFileSync("src/main.tsx", "utf8")).toContain("createRoot(element, renderErrorReports)");
  });
});
