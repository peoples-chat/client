// SPDX-License-Identifier: AGPL-3.0-only
// A text to the system's share sheet, where the app has one; none elsewhere.
import { useOptionalBackend } from "../../backend/context";
import { type ShareResult, shareText } from "./shareOut";
import { useShareCapability } from "./useShareCapability";

export function useShareText(): ((text: string) => Promise<ShareResult>) | undefined {
  const backend = useOptionalBackend();
  const { share } = useShareCapability();
  return share && backend ? (text: string) => shareText(backend, text) : undefined;
}
