// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/settings/HelpAboutScreens.kt
// (HelpScreen, BugReportContent, AboutContent, HelpOpenFailureDialog) and OpenSourceLicensesScreen.kt. Layout: the "Help"
// row of m-settings and d-settings; the pages inside it are not drawn, so they use the component set's rows.
// Help holds Report a bug and About & licenses. About adds to White Noise's the app's own licence, its notice and a link to
// its source, which AGPL-3.0 asks for; it has no privacy policy, as this app has none.
import { useCallback, useState } from "react";
import { useBackend } from "../../../backend/context";
import { openExternal } from "../../../backend/external";
import { useLoad } from "../../../backend/hooks";
import { useT } from "../../../i18n";
import { Button, ConfirmDialog, InfoCard, ListRow, LoadingState, SectionHeading } from "../../../ui";
import { AboutUpdates } from "../../updates/AboutUpdates";
import { RetryRow, Subpage } from "../system/Subpage";
import { bugReportUrl, loadLicense, loadLicenses, loadNotice, reflow, sourceUrl, type ThirdParty } from "./documents";
import "./about.css";

type View = null | "bug" | "about" | "licenses" | "license" | "notices" | { package: ThirdParty; texts: string[] };

export function HelpPage() {
  const t = useT();
  const [view, setView] = useState<View>(null);
  if (view === "bug") return <BugReport onBack={() => setView(null)} />;
  if (view === "about") return <About onBack={() => setView(null)} onView={setView} />;
  if (view === "licenses") {
    return (
      <Subpage title={t("help.licenses")} onBack={() => setView("about")} data-testid="subpage-licenses">
        <Licenses onOpen={(open) => setView(open)} />
      </Subpage>
    );
  }
  if (view === "license" || view === "notices") {
    return (
      <Subpage
        title={t(view === "license" ? "help.license" : "help.notices")}
        onBack={() => setView("about")}
        data-testid={`subpage-${view}`}
      >
        <Document load={view === "license" ? loadLicense : loadNotice} />
      </Subpage>
    );
  }
  if (view !== null) {
    return (
      <Subpage title={view.package.name} onBack={() => setView("licenses")} data-testid="subpage-package">
        <PackageNotice thirdParty={view.package} texts={view.texts} />
      </Subpage>
    );
  }
  return (
    <div className="system-page" data-testid="help">
      <ListRow
        icon="flag"
        label={t("help.report-bug")}
        subtitle={t("help.report-bug-subtitle")}
        chevron
        data-testid="help-report-bug"
        onClick={() => setView("bug")}
      />
      <ListRow
        icon="info"
        label={t("help.about")}
        subtitle={t("help.about-subtitle")}
        chevron
        data-testid="help-about"
        onClick={() => setView("about")}
      />
    </div>
  );
}

/** A hand-off to the browser; a refusal keeps the page and offers Retry, as HelpOpenFailureDialog does. */
function useOpener(url: string) {
  const [failed, setFailed] = useState(false);
  const open = useCallback(async () => {
    setFailed(!(await openExternal(url)));
  }, [url]);
  return { failed, open: () => void open(), dismiss: () => setFailed(false) };
}

function OpenFailed({ title, message, onRetry, onClose }: { title: string; message: string; onRetry: () => void; onClose: () => void }) {
  const t = useT();
  return (
    <ConfirmDialog
      title={title}
      message={message}
      action={{ label: t("ui.retry") }}
      onConfirm={onRetry}
      onClose={onClose}
      data-testid="help-open-failed"
    />
  );
}

function BugReport({ onBack }: { onBack: () => void }) {
  const t = useT();
  const opener = useOpener(bugReportUrl);
  return (
    <Subpage title={t("help.report-bug")} onBack={onBack} data-testid="subpage-bug">
      <SectionHeading>{t("help.report-form")}</SectionHeading>
      <ListRow
        icon="flag"
        label={t("help.bug-destination")}
        subtitle={t("help.bug-destination-detail")}
        data-testid="help-bug-destination"
      />
      <SectionHeading>{t("help.before-you-continue")}</SectionHeading>
      <div className="about-cards">
        <InfoCard icon="shield" title={t("help.nothing-attached")}>
          <span data-testid="help-bug-privacy">{t("help.nothing-attached-detail")}</span>
        </InfoCard>
        <InfoCard icon="globe" tone="warning">
          <span data-testid="help-bug-public">{t("help.public-reminder")}</span>
        </InfoCard>
      </div>
      <div className="about-action">
        <Button data-testid="help-bug-open" onClick={opener.open}>
          {t("help.open-github")}
        </Button>
      </div>
      {opener.failed && (
        <OpenFailed
          title={t("help.open-github-failed")}
          message={t("help.open-github-failed-detail")}
          onRetry={opener.open}
          onClose={opener.dismiss}
        />
      )}
    </Subpage>
  );
}

function About({ onBack, onView }: { onBack: () => void; onView: (view: View) => void }) {
  const t = useT();
  const { state } = useLoad(useBackend().commands.appInfo);
  const info = state.status === "ready" ? state.data : null;
  const source = useOpener(sourceUrl);
  return (
    <Subpage title={t("help.about")} onBack={onBack} data-testid="subpage-about">
      <section aria-label={t("help.app")}>
        <SectionHeading>{t("help.app")}</SectionHeading>
        <ListRow icon="info" label={t("help.version")} value={info?.version ?? "—"} data-testid="about-version" />
        <ListRow
          icon="database"
          label={t("help.mdk")}
          value={info ? t("help.mdk-value", { version: info.mdkVersion, commit: info.mdkCommit.slice(0, 8) }) : "—"}
          data-testid="about-mdk"
        />
      </section>
      <AboutUpdates />
      <section aria-label={t("help.legal")}>
        <SectionHeading>{t("help.legal")}</SectionHeading>
        <ListRow
          icon="file"
          label={t("help.license")}
          subtitle={t("help.license-subtitle")}
          chevron
          data-testid="about-license"
          onClick={() => onView("license")}
        />
        <ListRow
          icon="file"
          label={t("help.notices")}
          subtitle={t("help.notices-subtitle")}
          chevron
          data-testid="about-notices"
          onClick={() => onView("notices")}
        />
        <ListRow
          icon="file"
          label={t("help.licenses")}
          subtitle={t("help.licenses-subtitle")}
          chevron
          data-testid="about-licenses"
          onClick={() => onView("licenses")}
        />
        <ListRow
          icon="arrow-up-right"
          label={t("help.source")}
          subtitle={sourceUrl}
          data-testid="about-source"
          onClick={source.open}
        />
      </section>
      {source.failed && (
        <OpenFailed
          title={t("help.source-failed")}
          message={t("help.external-failed-detail")}
          onRetry={source.open}
          onClose={source.dismiss}
        />
      )}
    </Subpage>
  );
}

/** Loading, a failure with Retry, or the selectable text, as OpenSourceLicensesContent shows a notice. */
function Document({ load }: { load: () => Promise<string> }) {
  const t = useT();
  const { state, reload } = useLoad(load);
  if (state.status === "loading") return <LoadingState />;
  if (state.status === "failed") return <RetryRow message={t("help.licenses-failed")} label={t("ui.retry")} onRetry={reload} />;
  return (
    <pre className="about-text" data-testid="about-text">
      {reflow(state.data)}
    </pre>
  );
}

function Licenses({ onOpen }: { onOpen: (view: View) => void }) {
  const t = useT();
  const { state, reload } = useLoad(loadLicenses);
  if (state.status === "loading") return <LoadingState />;
  if (state.status === "failed") {
    return <RetryRow message={t("help.licenses-failed")} label={t("ui.retry")} onRetry={reload} />;
  }
  const { packages, texts } = state.data;
  return (
    <div className="system-page" data-testid="licenses-list">
      {packages.map((thirdParty) => (
        <ListRow
          key={`${thirdParty.ecosystem}:${thirdParty.name}:${thirdParty.version}`}
          label={thirdParty.name}
          subtitle={thirdParty.license ? `${thirdParty.version} · ${thirdParty.license}` : thirdParty.version}
          chevron
          data-testid="license-row"
          onClick={() => onOpen({ package: thirdParty, texts: thirdParty.notices.map((at) => texts[at] ?? "") })}
        />
      ))}
    </div>
  );
}

function PackageNotice({ thirdParty, texts }: { thirdParty: ThirdParty; texts: string[] }) {
  const t = useT();
  const repository = useOpener(thirdParty.repository ?? "");
  return (
    <div className="system-page" data-testid="package-notice">
      <ListRow
        label={thirdParty.version}
        subtitle={thirdParty.license ? t("help.package-license", { license: thirdParty.license }) : undefined}
      />
      {thirdParty.repository && (
        <ListRow
          icon="arrow-up-right"
          label={t("help.open-repository")}
          subtitle={thirdParty.repository}
          data-testid="package-repository"
          onClick={repository.open}
        />
      )}
      {texts.length === 0 && <p className="about-note">{t("help.no-notice-file")}</p>}
      {texts.map((text, index) => (
        // The same text is never twice in one package.
        <pre key={index} className="about-text" data-testid="about-text">
          {reflow(text)}
        </pre>
      ))}
      {repository.failed && (
        <OpenFailed
          title={t("help.open-repository")}
          message={t("help.external-failed-detail")}
          onRetry={repository.open}
          onClose={repository.dismiss}
        />
      )}
    </div>
  );
}
