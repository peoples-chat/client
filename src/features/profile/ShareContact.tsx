// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ShareAndConnectView.swift (the code and the link of a
// profile; here `https://on.peoples.chat/<npub>`), drawn as the "Share contact" row of 5.3.29 (s-m-contact-block: "Copy Astrid's address or
// show the code") with the sheet of 5.1.u (the code, Share link, Copy link)
// Somebody's contact, to pass on outside the app: their code to scan and their link.
import { useState } from "react";
import { useT } from "../../i18n";
import { ListRow, Sheet } from "../../ui";
import type { Sender } from "./Letter";
import { CodeToShow } from "./ShareProfile";
import "./profile.css";

export function ShareContactRow({ npub, from }: { npub: string; from: Sender }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <ListRow
        icon="link"
        label={t("chatDetails.share-contact")}
        subtitle={t("chatDetails.share-contact-hint", { name: from.name })}
        chevron
        data-testid="share-contact"
        onClick={() => setOpen(true)}
      />
      {open && <ShareContactSheet npub={npub} from={from} onClose={() => setOpen(false)} />}
    </>
  );
}

export function ShareContactSheet({ npub, from, onClose }: { npub: string; from: Sender; onClose: () => void }) {
  const t = useT();
  return (
    <Sheet title={t("chatDetails.share-contact")} subtitle={from.name} onClose={onClose} data-testid="share-contact-sheet">
      <div className="profile">
        <CodeToShow npub={npub} from={from} picture={false} />
      </div>
    </Sheet>
  );
}
