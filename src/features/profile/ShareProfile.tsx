// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ShareAndConnectView.swift (the Share side) and
// Components/WNQRCodeCard.swift. Layout: the card of m-profile, and the buttons of m-invite-share
// The own code and link.
import { useState } from "react";
import { useT } from "../../i18n";
import { Button, classes, ConfirmDialog, Icon } from "../../ui";
import { useShareText } from "../share/useShareText";
import "./profile.css";
import { Letter, type Sender } from "./Letter";
import { QrCode } from "./QrImage";
import { profileLink } from "./rules";
import { copyProfileLink, shareProfileLink, shareProfilePicture } from "./share";
import { useQrPath } from "./useQrPath";

export { QrCode };

/** Of m-profile: a small code, which opens the large one, and the link. */
export function CodeAndLink({ npub, onOpen }: { npub: string; onOpen: () => void }) {
  const t = useT();
  const native = useShareText();
  return (
    <section className="code-and-link" aria-label={t("profile.code-and-link")} data-testid="code-and-link">
      <button
        type="button"
        className="code-and-link-code"
        aria-label={t("profile.show-code")}
        aria-haspopup="dialog"
        data-testid="show-code"
        onClick={onOpen}
      >
        <QrCode text={profileLink(npub)} label="" />
      </button>
      <div className="code-and-link-text">
        <h3>{t("profile.code-and-link")}</h3>
        <p>{t("profile.code-and-link-hint")}</p>
        <div className="code-and-link-buttons">
          <Button size="compact" data-testid="share-link" onClick={() => void shareProfileLink(npub, native)}>
            {t("profile.share")}
          </Button>
          <Button size="compact" emphasis="secondary" data-testid="copy-link" onClick={() => void copyProfileLink(npub)}>
            {t("ui.copy")}
          </Button>
        </div>
      </div>
    </section>
  );
}

/**
 * The code of the profile link, which is kept and passed on. `picture`: the picture of one's own code, whose card says
 * who wants to be on your wavelength, and which holds the profile link too; not for somebody else's.
 */
export function CodeToShow({ npub, from, picture = true }: { npub: string; from: Sender; picture?: boolean }) {
  const t = useT();
  const native = useShareText();
  const [preparing, setPreparing] = useState(false);
  const [failed, setFailed] = useState(false);
  const link = profileLink(npub);
  // The code QrCode draws: made once for both.
  const available = useQrPath(link) !== null;
  const sharePicture = async () => {
    setPreparing(true);
    await shareProfilePicture({ name: from.name, npub }).catch(() => setFailed(true));
    setPreparing(false);
  };
  return (
    <div className="own-code">
      <div className={classes("own-code-tile", !available && "own-code-tile-empty")}>
        {available ? (
          <Letter from={from} theirs={!picture}>
            <QrCode text={link} label={t("profile.code")} />
          </Letter>
        ) : (
          <div className="own-code-unavailable">
            <Icon name="qr-code" size={56} />
            <p>
              <b>{t("profile.code-unavailable")}</b>
            </p>
            <p>{t("profile.code-unavailable-hint")}</p>
          </div>
        )}
      </div>
      {available && <p className="profile-line">{t("profile.scan-to-connect")}</p>}
      <div className="own-code-buttons">
        <Button icon="share" data-testid="share-own-link" onClick={() => void shareProfileLink(npub, native)}>
          {t("profile.share")}
        </Button>
        <Button icon="copy" emphasis="secondary" data-testid="copy-own-link" onClick={() => void copyProfileLink(npub)}>
          {t("profile.copy-link")}
        </Button>
        {available && picture && (
          <Button
            icon="picture"
            emphasis="text"
            loading={preparing}
            data-testid="share-picture"
            onClick={() => void sharePicture()}
          >
            {t("profile.share-picture")}
          </Button>
        )}
      </div>
      {failed && (
        <ConfirmDialog
          title={t("profile.picture-failed")}
          message={t("profile.picture-failed-message")}
          cancelLabel={t("ui.close")}
          onClose={() => setFailed(false)}
          data-testid="picture-failed"
        />
      )}
    </div>
  );
}
