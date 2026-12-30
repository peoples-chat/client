// SPDX-License-Identifier: AGPL-3.0-only
// Before each front-end test file.

// Tests of scripts and project files run without a page.
if (typeof document !== "undefined") {
  const { configure } = await import("@testing-library/react");
  // `findBy` and `waitFor` give up after a second by the clock, without looking once more. On a busy machine the process
  // can stand still for longer than that, and then they fail although what they wait for is there. They still end as soon
  // as it is, so this only makes a real failure slower. It is shorter than `testTimeout`, so that the failure says what
  // was missing.
  configure({ asyncUtilTimeout: 10_000 });

  // The page's copy of the device's settings is one for the whole page, and a test's back end is its own: each test
  // starts as a page that was just loaded.
  const { afterEach } = await import("vitest");
  const { forgetDeviceSettings } = await import("../src/backend/deviceSettings");
  afterEach(() => forgetDeviceSettings());
}

export {};
