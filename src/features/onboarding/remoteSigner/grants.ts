// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/onboarding/remotesigner/
// RemoteSignerPermissionReview.kt (the groups and the grants)
// The groups and the grants in the user's words. The core groups them (`Nip46Review`).
import type { GrantGroup, GrantKind } from "../../../backend/backend";
import type { MessageKey } from "../../../i18n";

export const groupWords: Record<GrantGroup, { title: MessageKey; detail: MessageKey | null }> = {
  messages: { title: "remoteSigner.group-messages", detail: "remoteSigner.group-messages-detail" },
  profile: { title: "remoteSigner.group-profile", detail: "remoteSigner.group-profile-detail" },
  access: { title: "remoteSigner.group-access", detail: "remoteSigner.group-access-detail" },
  backup: { title: "remoteSigner.group-backup", detail: "remoteSigner.group-backup-detail" },
  other: { title: "remoteSigner.group-other", detail: null },
};

export const grantWords: Record<GrantKind, MessageKey> = {
  seal: "remoteSigner.grant-seal",
  groupProof: "remoteSigner.grant-group-proof",
  keyPackage: "remoteSigner.grant-key-package",
  encrypt: "remoteSigner.grant-encrypt",
  decrypt: "remoteSigner.grant-decrypt",
  profile: "remoteSigner.grant-profile",
  follows: "remoteSigner.grant-follows",
  muteList: "remoteSigner.grant-mute-list",
  relayList: "remoteSigner.grant-relay-list",
  inboxRelays: "remoteSigner.grant-inbox-relays",
  relayAuth: "remoteSigner.grant-relay-auth",
  upload: "remoteSigner.grant-upload",
  push: "remoteSigner.grant-push",
  backup: "remoteSigner.grant-backup",
  delete: "remoteSigner.grant-delete",
};
