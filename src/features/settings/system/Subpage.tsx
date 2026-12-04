// SPDX-License-Identifier: AGPL-3.0-only
// A page inside a settings page, as White Noise's NavigationLinks open (Key Packages, Manage Storage, a chat's storage):
// it takes the page's place with its own Back, and gives the focus to its title. Its title is the page's level, h2, and
// its sections are below it.
import { type ReactNode, useEffect, useRef } from "react";
import { useT } from "../../../i18n";
import { BackButton, HeadingLevel } from "../../../ui";
import "./system.css";

export function Subpage({
  title,
  onBack,
  action,
  children,
  "data-testid": testId,
}: {
  title: string;
  onBack: () => void;
  /** A button at the header's end, as the Done of s-m-relays-edit. */
  action?: ReactNode;
  children: ReactNode;
  "data-testid"?: string;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <section className="subpage" aria-label={title} data-testid={testId}>
      <header className="subpage-header">
        <BackButton data-testid="subpage-back" onClick={onBack} />
        <h2 ref={heading} tabIndex={-1} className="subpage-title">
          {title}
        </h2>
        {action}
      </header>
      <HeadingLevel value={3}>{children}</HeadingLevel>
    </section>
  );
}

/** The text below a section, as a Form's footer. */
export function Footer({ children, tone }: { children: ReactNode; tone?: "warning" | "danger" }) {
  return <p className={tone ? `system-footer system-footer-${tone}` : "system-footer"}>{children}</p>;
}

/** A failure with what to do about it, where it happened. */
export function RetryRow({ message, onRetry, label }: { message: string; onRetry: () => void; label?: string }) {
  const t = useT();
  return (
    <div className="system-retry" role="alert">
      <p>{message}</p>
      <button type="button" className="system-text-button" data-testid="retry" onClick={onRetry}>
        {label ?? t("systemSettings.try-again")}
      </button>
    </div>
  );
}
