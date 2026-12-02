// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/GroupSharedMediaSection.swift (GroupSharedMediaSection)
// and whitenoise-ios/whitenoise-ios/Group/GroupDetailsView.swift (sharedMediaSection, the task that reads it and asks every
// 2 s whether something was added), in the rows of m-group-details
// In a group's details: its newest pictures and films in a strip, and the way into the whole library.
import { useEffect, useId, useMemo, useSyncExternalStore } from "react";
import { useT } from "../../i18n";
import { ErrorState, ListRow, SectionHeading, Spinner } from "../../ui";
import { waitingForFirstPage, type SharedMediaLibraryModel } from "./libraryModel";
import { Thumbnail, useGalleryViewer, useSharedMediaModel } from "./SharedMediaLibrary";
import { visualItems } from "./sharedMedia";

/** How many tiles the strip shows (GroupSharedMediaSection.previewCount). */
export const PREVIEW_COUNT = 12;

export interface SharedMediaSectionProps {
  scopeId: string;
  groupIdHex: string;
  onSeeAll: () => void;
  onGoToMessage: (messageIdHex: string) => void;
}

export function SharedMediaSection(props: SharedMediaSectionProps) {
  const t = useT();
  const heading = useId();
  const model = useSharedMediaModel(props.scopeId, props.groupIdHex);
  return (
    <section aria-labelledby={heading} data-testid="group-shared-media">
      <SectionHeading id={heading}>{t("search.shared-media")}</SectionHeading>
      {model ? <Content {...props} model={model} /> : <Loading />}
    </section>
  );
}

function Loading() {
  return (
    <div className="shared-media-strip-state" data-testid="group-shared-media-loading">
      <Spinner />
    </div>
  );
}

function Content({ scopeId, groupIdHex, onSeeAll, onGoToMessage, model }: SharedMediaSectionProps & { model: SharedMediaLibraryModel }) {
  const t = useT();
  const state = useSyncExternalStore(model.subscribe, model.state);
  // The strip shows the newest: what was added is read again from there.
  useEffect(() => {
    if (state.hasNewAttachments) void model.load({ force: true });
  }, [state.hasNewAttachments, model]);
  const visual = useMemo(() => visualItems(state.items), [state.items]);
  const viewer = useGalleryViewer({ visual, scopeId, groupIdHex, onGoToMessage });

  if (waitingForFirstPage(state)) return <Loading />;
  if (state.loadError && state.items.length === 0) {
    return (
      <div className="shared-media-strip-state" data-testid="group-shared-media-failed">
        <ErrorState
          title={t("search.media-unavailable")}
          message={t("search.media-load-failed")}
          onRetry={() => void model.load({ force: true })}
        />
      </div>
    );
  }
  return (
    <>
      {visual.length > 0 && (
        <ul className="shared-media-strip" data-testid="group-shared-media-strip">
          {visual.slice(0, PREVIEW_COUNT).map((item) => (
            <li key={item.id}>
              <Thumbnail item={item} scopeId={scopeId} groupIdHex={groupIdHex} onOpen={viewer.open} />
            </li>
          ))}
        </ul>
      )}
      <ListRow icon="picture" label={t("search.open-shared-media")} chevron onClick={onSeeAll} data-testid="open-shared-media" />
      {viewer.layer}
    </>
  );
}
