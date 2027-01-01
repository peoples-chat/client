// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/onboarding/remotesigner/
// RemoteSignerPermissionReview.kt
// The exact grants MDK will ask for, by group in plain words, every identifier one press away.
import { useState } from "react";
import type { Nip46Review } from "../../../backend/backend";
import { useT } from "../../../i18n";
import { Button } from "../../../ui";
import { grantWords, groupWords } from "./grants";

export function PermissionReview({ review }: { review: Nip46Review }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="signer-review" data-testid="signer-review">
      <p className="signer-lead">{t("remoteSigner.review-body")}</p>
      {review.groups.map(({ group, grants }) => (
        <div key={group} className="signer-group" data-testid={`signer-group-${group}`}>
          <h3>{t(groupWords[group].title)}</h3>
          {expanded ? (
            <ul>
              {grants.map((grant) => (
                <li key={grant.id} data-testid="signer-grant">
                  <span>{grant.kind ? t(grantWords[grant.kind]) : grant.id}</span>
                  <span className="ui-mono signer-grant-id" dir="ltr">
                    {grant.id}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="signer-hint">
              {groupWords[group].detail ? t(groupWords[group].detail) : grants.map((grant) => grant.id).join(", ")}
            </p>
          )}
        </div>
      ))}
      <Button
        emphasis="text"
        size="compact"
        data-testid="signer-review-details"
        onClick={() => setExpanded(!expanded)}
      >
        {t(expanded ? "remoteSigner.review-hide-all" : "remoteSigner.review-show-all")}
      </Button>
      {expanded && (
        <p className="signer-hint" data-testid="signer-review-version">
          {t("remoteSigner.review-version", { version: String(review.permissions.version) })}
        </p>
      )}
    </section>
  );
}
