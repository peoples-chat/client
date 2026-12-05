// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/onboarding/remotesigner/
// RemoteSignerPermissionReview.kt (the groups and the grants)
import type { MessageKey } from "../../../i18n";

export type GrantGroup = "messages" | "profile" | "access" | "backup" | "other";

/** In the order they are shown. */
export const grantGroups: { group: GrantGroup; title: MessageKey; detail: MessageKey | null }[] = [
  { group: "messages", title: "remoteSigner.group-messages", detail: "remoteSigner.group-messages-detail" },
  { group: "profile", title: "remoteSigner.group-profile", detail: "remoteSigner.group-profile-detail" },
  { group: "access", title: "remoteSigner.group-access", detail: "remoteSigner.group-access-detail" },
  { group: "backup", title: "remoteSigner.group-backup", detail: "remoteSigner.group-backup-detail" },
  { group: "other", title: "remoteSigner.group-other", detail: null },
];

const known: Record<string, [GrantGroup, MessageKey]> = {
  "sign_event:13": ["messages", "remoteSigner.grant-seal"],
  "sign_event:450": ["messages", "remoteSigner.grant-group-proof"],
  "sign_event:30443": ["messages", "remoteSigner.grant-key-package"],
  nip44_encrypt: ["messages", "remoteSigner.grant-encrypt"],
  nip44_decrypt: ["messages", "remoteSigner.grant-decrypt"],
  "sign_event:0": ["profile", "remoteSigner.grant-profile"],
  "sign_event:3": ["profile", "remoteSigner.grant-follows"],
  "sign_event:10000": ["profile", "remoteSigner.grant-mute-list"],
  "sign_event:10002": ["profile", "remoteSigner.grant-relay-list"],
  "sign_event:10050": ["profile", "remoteSigner.grant-inbox-relays"],
  "sign_event:22242": ["access", "remoteSigner.grant-relay-auth"],
  "sign_event:24242": ["access", "remoteSigner.grant-upload"],
  "sign_event:451": ["access", "remoteSigner.grant-push"],
  "sign_event:30078": ["backup", "remoteSigner.grant-backup"],
  "sign_event:5": ["backup", "remoteSigner.grant-delete"],
};

export interface Grant {
  id: string;
  group: GrantGroup;
  /** `null` for a grant this build does not know: it is shown as it is. */
  label: MessageKey | null;
}

/** Every grant in MDK's order, by group, the groups in their order. A grant not known is kept, never dropped. */
export function grantsByGroup(grants: readonly string[]): { group: (typeof grantGroups)[number]; grants: Grant[] }[] {
  const all = grants.map((id): Grant => {
    const entry = Object.hasOwn(known, id) ? known[id] : undefined;
    return { id, group: entry?.[0] ?? "other", label: entry?.[1] ?? null };
  });
  return grantGroups
    .map((group) => ({ group, grants: all.filter((grant) => grant.group === group.group) }))
    .filter(({ grants: inGroup }) => inGroup.length > 0);
}
