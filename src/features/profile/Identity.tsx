// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Profile/ProfileIdentityHeader.swift and
// whitenoise-ios/whitenoise-ios/Components/WNAvatarViewer.swift, drawn as the top of m-contact.
// Shows the avatar maximized as a circle fitting the screen, deliberately without zooming.
import { type ReactNode, useState } from "react";
import { useT } from "../../i18n";
import { Avatar, CopyChip, Dialog } from "../../ui";
import { short } from "../settings/account/rules";
import { shortAddress } from "./rules";

/** Who it is: picture, name, address, key, and below them what `children` add. */
export function Identity({
  name,
  publicKey,
  npub,
  src,
  publishedName,
  address,
  avatarSize = 92,
  children,
}: {
  /** m-contact's 92, or d-details' 76 in its column. */
  avatarSize?: number;
  name: string;
  publicKey: string;
  npub: string | null;
  src?: string | null;
  /** What somebody with a nickname calls themselves. */
  publishedName?: string | null;
  /** Only one that was checked, or the own: there is no Verified mark (5.1.v). */
  address?: string | null;
  children?: ReactNode;
}) {
  const t = useT();
  const [viewing, setViewing] = useState(false);
  const avatar = <Avatar name={name} publicKey={publicKey} src={src} size={avatarSize} />;
  return (
    <div className="profile-identity">
      {src ? (
        <button
          type="button"
          className="profile-picture"
          aria-label={t("profile.view-photo")}
          aria-haspopup="dialog"
          data-testid="view-photo"
          onClick={() => setViewing(true)}
        >
          {avatar}
        </button>
      ) : (
        avatar
      )}
      <h3 className="profile-name title-cut" data-testid="profile-name">
        {name}
      </h3>
      {publishedName && <p className="profile-line">{t("profile.published-name", { name: publishedName })}</p>}
      {address && (
        <p className="profile-line" data-testid="profile-address">
          {shortAddress(address)}
        </p>
      )}
      {npub && <CopyChip value={npub} display={short(npub, 14, 4)} name={t("profile.npub")} />}
      {children}
      {viewing && src && <PhotoViewer name={name} src={src} onClose={() => setViewing(false)} />}
    </div>
  );
}

/** Another person's avatar maximized as a circle fitting the screen, without zooming. */
export function PhotoViewer({ name, src, onClose }: { name: string; src: string; onClose: () => void }) {
  const t = useT();
  return (
    <Dialog title={t("profile.photo")} onClose={onClose} data-testid="photo-viewer">
      <div className="photo-viewer" onClick={(event) => event.target === event.currentTarget && onClose()}>
        <div className="photo-viewer-picture" data-testid="photo-viewer-picture">
          <img src={src} alt={name} draggable={false} />
        </div>
      </div>
    </Dialog>
  );
}
