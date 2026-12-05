// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no keyless linking. Where a link by code stands on this device, as the back end
// tells it (`codeLinkChanged`), for one screen. Leaving the screen ends a handover that runs.
import { useCallback, useEffect, useRef, useState } from "react";
import type { CodeLinkState } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { useBackendEvent } from "../../backend/hooks";
import { linkRuns } from "./codeLink";

const idle: CodeLinkState = { type: "idle" };
const failed: CodeLinkState = { type: "ended", reason: "failed" };

/** What the commands of a link by code answer: a state, or a state that can fail. */
type Answer = CodeLinkState | { status: "ok"; data: CodeLinkState } | { status: "error"; error: unknown };

const isCancel = (state: CodeLinkState) => state.type === "ended" && state.reason === "cancelled";

export function useCodeLink() {
  const { commands } = useBackend();
  const [state, setState] = useState<CodeLinkState>(idle);
  /** How many states the back end told of: an answer is older than any of them that came while it was asked. */
  const heard = useRef(0);
  /** The screen ended its own link to start another way: that end is no news. */
  const switching = useRef(false);
  const latest = useRef(state);
  useEffect(() => {
    latest.current = state;
  });

  useBackendEvent("codeLinkChanged", ({ state: next }) => {
    if (switching.current) {
      switching.current = false;
      if (isCancel(next)) {
        setState(idle);
        return;
      }
    }
    heard.current += 1;
    setState(next);
  });

  /** Runs a command that answers with a state. A failure of the command itself ends the link: nothing was shared. */
  const run = useCallback(async (command: () => Promise<Answer>) => {
    const before = heard.current;
    switching.current = false;
    let answer: CodeLinkState;
    try {
      const result = await command();
      answer = "status" in result ? (result.status === "ok" ? result.data : failed) : result;
    } catch {
      answer = failed;
    }
    if (heard.current === before) setState(answer);
    return answer;
  }, []);

  /** The user's Cancel: the link ends here and on the other device, and the screen says so. */
  const cancel = useCallback(async () => {
    if (!linkRuns(latest.current)) return;
    await commands.cancelCodeLink().catch(() => false);
  }, [commands]);

  /** Ends what runs, without telling of it, and starts afresh: the other flow, or a new attempt. */
  const restart = useCallback(async () => {
    const before = heard.current;
    if (linkRuns(latest.current)) {
      switching.current = true;
      await commands.cancelCodeLink().catch(() => false);
    }
    // Unless something newer came meanwhile.
    if (heard.current === before) setState(idle);
  }, [commands]);

  useEffect(
    () => () => {
      if (linkRuns(latest.current)) void commands.cancelCodeLink().catch(() => false);
    },
    [commands],
  );

  return { state, run, cancel, restart };
}
