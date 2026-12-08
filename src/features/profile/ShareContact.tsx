// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ShareAndConnectView.swift (the code and the link of a
// profile; here `https://on.peoples.chat/<npub>`), drawn as the "Share contact" row of 5.3.29 (s-m-contact-block: "Copy Astrid's address or
// show the code") with the sheet of 5.1.u (the code, Share link, Copy link)
// Somebody's contact, to pass on outside the app: their code to scan and their link.
import { useState } from "react";
import { useT } from "../../i18n";
import { ListRow, Sheet } from "../../ui";
import { CodeToShow } from "./ShareProfile";
import "./profile.css";

export function ShareContactRow({ npub, name }: { npub: string; name: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <ListRow
        icon="link"
        label={t("chatDetails.share-contact")}
        subtitle={t("chatDetails.share-contact-hint", { name })}
        chevron
        data-testid="share-contact"
        onClick={() => setOpen(true)}
      />
      {open && <ShareContactSheet npub={npub} name={name} onClose={() => setOpen(false)} />}
    </>
  );
}

export function ShareContactSheet({ npub, name, onClose }: { npub: string; name: string; onClose: () => void }) {
  const t = useT();
  return (
    <Sheet title={t("chatDetails.share-contact")} subtitle={name} onClose={onClose} data-testid="share-contact-sheet">
      <div className="profile">
        <CodeToShow npub={npub} name={name} picture={false} />
      </div>
    </Sheet>
  );
}
