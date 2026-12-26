// SPDX-License-Identifier: AGPL-3.0-only
// A code is made once per text (#465): not on every render, and not twice where a screen asks whether there is one.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as encoder from "./qrArt";
import { QrCode } from "./QrImage";
import { profileLink } from "./rules";
import { CodeToShow } from "./ShareProfile";
import { qrPathOf } from "./useQrPath";

vi.mock("./qrArt", { spy: true });

const made = vi.mocked(encoder.qrArt);
/** How many times each text was encoded. */
const counts = () => {
  const out = new Map<string, number>();
  for (const [text] of made.mock.calls) out.set(text, (out.get(text) ?? 0) + 1);
  return out;
};

// Texts no other test asks for, so that the codes kept from one test do not count in another.
let round = 0;
const npubOf = (n: number) => `npub1${String(n).padStart(4, "0")}${"q".repeat(54)}`;

beforeEach(() => {
  round += 1;
  made.mockClear();
});
afterEach(cleanup);

describe("qrArt runs once per text", () => {
  it("across renders of the code", () => {
    const text = `round ${round}: one text`;
    const { rerender } = render(<QrCode text={text} label="" />);
    for (let again = 0; again < 5; again++) rerender(<QrCode text={text} label={`label ${again}`} />);
    expect(counts().get(text)).toBe(1);
    expect(made).toHaveBeenCalledTimes(1);
  });

  it("once for each new text, and not again for one asked before", () => {
    const [first, second] = [`round ${round}: first`, `round ${round}: second`];
    const { rerender } = render(<QrCode text={first} label="" />);
    rerender(<QrCode text={second} label="" />);
    rerender(<QrCode text={first} label="" />);
    rerender(<QrCode text={second} label="" />);
    expect(counts()).toEqual(
      new Map([
        [first, 1],
        [second, 1],
      ]),
    );
  });

  it("once for the own code, which asks whether there is one and then draws it, across renders", () => {
    const npub = npubOf(round);
    const view = (name: string) => <CodeToShow npub={npub} from={{ name, publicKey: "ab".repeat(32), src: null }} />;
    const { rerender } = render(view("Ava"));
    expect(screen.getByTestId("qr-code")).toBeTruthy();
    rerender(view("Ava Lind"));
    rerender(view("Ava"));
    expect(counts().get(profileLink(npub))).toBe(1);
    expect(made).toHaveBeenCalledTimes(1);
  });

  it("once for the picture of the own code after the screen drew it", () => {
    const text = `round ${round}: shared`;
    render(<QrCode text={text} label="" />);
    expect(qrPathOf(text)).toEqual(encoder.qrArt(text));
    // The second call is this test's own, to compare.
    expect(counts().get(text)).toBe(2);
  });
});
