// SPDX-License-Identifier: AGPL-3.0-only
// Sharing the screen in a call (#1068): the picker of screens and windows, macOS's screen-recording permission, and the
// "You are sharing your screen" bar. White Noise has no calls; the button and its icon are board 2.1.5's (d-call), and the
// picker is built from the app's sheet and rows, as the design draws no picker.
import type { ScreenSource } from "../../backend/backend";
import { type Translate, useT, userFacingError } from "../../i18n";
import { Button, ErrorState, Icon, InfoCard, ListRow, LoadingState, SectionHeading, Sheet } from "../../ui";
import type { CallScreenShare } from "./useCallScreen";

/** What a source is called: a window by its title, a screen by its number, or "Entire screen" when there is one. */
export function sourceLabel(source: ScreenSource, sources: readonly ScreenSource[], t: Translate): string {
  if (source.kind === "window") return source.title;
  const screens = sources.filter((each) => each.kind === "screen");
  const at = screens.findIndex((each) => each.id === source.id);
  return screens.length <= 1 || at < 0 ? t("calls.screen-entire") : t("calls.screen-number", { number: at + 1 });
}

/** Over the tiles while the screen is shared: what is going on, and Stop sharing. */
export function ScreenSharingBar({ onStop }: { onStop(): void }) {
  const t = useT();
  return (
    <div className="call-sharing" role="status" data-testid="call-sharing">
      <Icon name="screen-share" size={18} />
      <span className="call-sharing-text">{t("calls.sharing-screen")}</span>
      <button type="button" className="call-sharing-stop" data-testid="call-sharing-stop" onClick={onStop}>
        {t("calls.stop-sharing")}
      </button>
    </div>
  );
}

/** The picker: the screens, then the windows; or how to allow screen recording; or why nothing could be listed. */
export function ScreenPickerSheet({ screen }: { screen: CallScreenShare }) {
  const t = useT();
  const { picker } = screen;
  const body = (() => {
    switch (picker.status) {
      case "loading":
        return <LoadingState label={t("calls.screen-loading")} />;
      case "noAccess":
        return (
          <div className="call-picker-access" data-testid="screen-access">
            <InfoCard icon="info" tone="warning" title={t("calls.screen-access-title")}>
              {t("calls.screen-access-mac")}
            </InfoCard>
            <Button size="standard" emphasis="primary" data-testid="screen-access-open" onClick={screen.openSettings}>
              {t("calls.screen-access-open")}
            </Button>
          </div>
        );
      case "failed":
        return (
          <ErrorState
            title={userFacingError(picker.error)}
            onRetry={screen.choose}
            data-testid="screen-picker-error"
          />
        );
      case "ready": {
        const screens = picker.sources.filter((source) => source.kind === "screen");
        const windows = picker.sources.filter((source) => source.kind === "window");
        const row = (source: ScreenSource) => (
          <ListRow
            key={`${source.kind}-${source.id}`}
            icon="screen-share"
            label={sourceLabel(source, picker.sources, t)}
            data-testid={`screen-source-${source.kind}-${source.id}`}
            onClick={() => void screen.share(source)}
          />
        );
        return (
          <div className="call-picker" data-testid="screen-sources">
            <p className="call-picker-hint">{t("calls.screen-picker-hint")}</p>
            {screens.length > 0 && (
              <section aria-label={t("calls.screen-screens")}>
                <SectionHeading level={3}>{t("calls.screen-screens")}</SectionHeading>
                {screens.map(row)}
              </section>
            )}
            {windows.length > 0 && (
              <section aria-label={t("calls.screen-windows")}>
                <SectionHeading level={3}>{t("calls.screen-windows")}</SectionHeading>
                {windows.map(row)}
              </section>
            )}
          </div>
        );
      }
      default:
        return null;
    }
  })();
  return (
    <Sheet title={t("calls.screen-picker-title")} onClose={screen.closePicker} aboveCalls data-testid="screen-picker">
      {body}
    </Sheet>
  );
}
