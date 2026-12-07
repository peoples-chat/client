// SPDX-License-Identifier: AGPL-3.0-only
// Whether the system offers a share sheet and a photo picker (on phones, in the app) and an open panel for attachments (on
// computers, in the app). It does not change while the app runs.
import { useEffect, useState } from "react";
import type { Backend, ShareCapability } from "../../backend/backend";
import { useOptionalBackend } from "../../backend/context";

const none: ShareCapability = { share: false, pickMedia: false, chooseFiles: false, pickPhoto: false };
const asked = new WeakMap<Backend, Promise<ShareCapability>>();

export function shareCapability(backend: Backend): Promise<ShareCapability> {
  let answer = asked.get(backend);
  if (!answer) {
    answer = backend.commands.shareCapability().catch(() => none);
    asked.set(backend, answer);
  }
  return answer;
}

/** Neither until the back end said, and neither without one. */
export function useShareCapability(): ShareCapability {
  const backend = useOptionalBackend();
  const [capability, setCapability] = useState<{ backend: Backend; value: ShareCapability } | null>(null);
  useEffect(() => {
    if (!backend) return;
    let current = true;
    void shareCapability(backend).then((value) => {
      if (current) setCapability({ backend, value });
    });
    return () => {
      current = false;
    };
  }, [backend]);
  return backend && capability?.backend === backend ? capability.value : none;
}
