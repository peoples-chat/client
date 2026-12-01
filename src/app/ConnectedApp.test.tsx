// SPDX-License-Identifier: AGPL-3.0-only
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { createFakeBackend } from "../backend/fake";
import { ConnectedApp } from "./ConnectedApp";

afterEach(cleanup);

it("tells the back end whether there is a connection, until it is gone", () => {
  const backend = createFakeBackend();
  const { unmount } = render(<ConnectedApp backend={backend} />);
  expect(backend.calls("setMediaConnectivity")).toEqual([[true]]);
  unmount();
  window.dispatchEvent(new Event("online"));
  expect(backend.calls("setMediaConnectivity")).toHaveLength(1);
});
