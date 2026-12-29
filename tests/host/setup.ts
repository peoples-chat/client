// SPDX-License-Identifier: AGPL-3.0-only
// Before the tests against the dev host: builds it and starts one for the run. Each test makes a world of its own in it.
import { buildHost, startHost } from "../../scripts/dev-host.ts";

/** Where the tests find the dev host's port. */
export const PORT_VARIABLE = "PC_DEV_HOST_PORT";

export default async function setup() {
  const host = await startHost(buildHost());
  process.env[PORT_VARIABLE] = String(host.port);
  return () => host.stop();
}
