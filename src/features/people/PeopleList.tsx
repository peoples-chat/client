// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Recipients/RecipientRowViews.swift (RecipientRow,
// RecipientUserSearchStatus, RecipientResolvingRow), RecipientPeopleSection.swift and
// whitenoise-ios/whitenoise-ios/Chats/NewChatFlowView.swift (RecipientResolutionSection), drawn as the rows of m-new-chat
// The people of a picker, in every state they can be in.
import { type ReactNode, useId, useMemo, useState } from "react";
import { useBackend } from "../../backend/context";
import { profilePictureSrc } from "../../backend/people";
import { useT, userFacingError } from "../../i18n";
import { Avatar, Button, CheckboxRow, EmptyState, Icon, type IconName, ListRow, LoadingState, SectionHeading, Spinner } from "../../ui";
import { useInvites } from "../profile/useInvites";
import { PersonRadioMark } from "../radio/marks";
import { nameToInvite, personLines, secondLines } from "./identity";
import type { People, Person } from "./usePeople";

interface RowProps {
  scopeId: string;
  onSelect: (person: Person) => void;
  /** After a person's text, such as whether they are chosen. */
  trailing?: (person: Person) => ReactNode;
  /** In a picker of several: whether a person is chosen. */
  isChosen?: (person: Person) => boolean;
  /** Why somebody who was named is not offered. Without it, they are oneself. */
  excludedMessage?: (accountIdHex: string) => string;
}

function PersonRow({
  person,
  scopeId,
  onSelect,
  trailing,
  isChosen,
  verified,
  second,
}: RowProps & { person: Person; verified?: boolean; second?: string | null }) {
  const t = useT();
  const backend = useBackend();
  const { title } = personLines(person.name, person.npub);
  const row = {
    label: title,
    // By name only; a second line tells apart two of one name (5.2.6), never with a key.
    subtitle: second ? <span className="person-line" data-testid="person-second-line">{second}</span> : undefined,
    avatar: (
      <Avatar
        name={title}
        publicKey={person.accountIdHex}
        src={profilePictureSrc(backend, scopeId, person.pictureUrl)}
      />
    ),
    trailing: (
      <>
        {verified && (
          <span className="person-verified">
            <Icon name="shield-check" size={20} label={t("people.verified")} />
          </span>
        )}
        {/* m-new-chat: the contacts whose radio the paired radio heard lately (#1032). */}
        <PersonRadioMark accountIdHex={person.accountIdHex} />
        {trailing?.(person)}
      </>
    ),
    "data-testid": `person-${person.accountIdHex}`,
  };
  return isChosen ? (
    <CheckboxRow {...row} checked={isChosen(person)} onChange={() => onSelect(person)} />
  ) : (
    <ListRow {...row} onClick={() => onSelect(person)} />
  );
}

/** Marks whose chat is being started. */
export function StartingMark() {
  const t = useT();
  return (
    <span className="person-busy" role="img" aria-label={t("people.starting")}>
      <Spinner />
    </span>
  );
}

function Note({ icon, children, onRetry, id }: { icon?: IconName; children: ReactNode; onRetry?: () => void; id: string }) {
  const t = useT();
  return (
    <div className="people-note" data-testid={id}>
      <p role="status">
        {icon ? <Icon name={icon} size={20} /> : <Spinner />}
        <span>{children}</span>
      </p>
      {onRetry && (
        <Button emphasis="secondary" size="compact" data-testid="people-retry" onClick={onRetry}>
          {t("ui.retry")}
        </Button>
      )}
    </div>
  );
}

/** Where a dead end leads instead (#401): a new invite for the person, and, where there is one, the scanner. */
export interface Inviting {
  scan?: () => void;
}

/** "Invite Mikkel" makes an invite for Mikkel and shares it with "Hi Mikkel, …" (#393); "Scan their code". */
export function InviteButtons({ name, scan }: Inviting & { name: string | null }) {
  const t = useT();
  const { share } = useInvites();
  return (
    <>
      <Button size="compact" icon="share" data-testid="share-invite" onClick={() => void share(name)}>
        {name ? t("people.invite-named", { name }) : t("people.invite-action")}
      </Button>
      {scan && (
        <Button size="compact" emphasis="secondary" icon="qr-code" data-testid="scan-their-code" onClick={scan}>
          {t("people.scan-their-code")}
        </Button>
      )}
    </>
  );
}

/** How many more rows are drawn when the end of those that are comes near. */
const step = 60;

/** The second line of each of `people`, for two or more of one name. */
export function usePersonLines(people: readonly Person[]): (string | null)[] {
  const t = useT();
  return useMemo(
    () =>
      secondLines(
        people,
        (person) => personLines(person.name, person.npub).title,
        (person) => person.distinction,
        (count) => t("people.in-chats", { count }),
      ),
    [people, t],
  );
}

function Rows({ people, label, ...row }: RowProps & { people: Person[]; label: string }) {
  const [count, setCount] = useState(step);
  const lines = usePersonLines(people);
  const drawn = people.slice(0, count);
  return (
    <ul className="people-rows" aria-label={label}>
      {drawn.map((person, index) => (
        <li
          key={person.accountIdHex}
          // The last one draws more when it comes on screen, or is reached with Tab.
          ref={index === drawn.length - 1 && count < people.length ? watchEnd(() => setCount(count + step)) : undefined}
        >
          <PersonRow person={person} second={lines[index]} {...row} />
        </li>
      ))}
    </ul>
  );
}

const watchEnd = (onSeen: () => void) => (element: HTMLElement | null) => {
  if (!element || typeof IntersectionObserver === "undefined") return;
  const observer = new IntersectionObserver((entries) => {
    if (entries.some(({ isIntersecting }) => isIntersecting)) onSeen();
  });
  observer.observe(element);
  return () => observer.disconnect();
};

function ResolutionSection({
  people: { resolution, retryResolution },
  excludedMessage,
  ...row
}: RowProps & { people: People }) {
  const t = useT();
  switch (resolution?.type) {
    case undefined:
      return null;
    case "resolving":
      return <Note id="people-resolving">{t("people.resolving")}</Note>;
    case "resolved":
      return <PersonRow person={resolution.person} verified={resolution.verified} {...row} />;
    case "excluded":
      return (
        <Note id="people-excluded" icon="info">
          {excludedMessage?.(resolution.accountIdHex) ?? t("people.self")}
        </Note>
      );
    // Drawn as 5.2.7: one sentence for a link, key or address that names nobody, whatever was wrong with it.
    case "noProfile":
      return <Note id="people-no-profile" icon="help">{t("people.not-found")}</Note>;
    case "failed":
      return (
        <Note id="people-identifier-failed" icon="info" onRetry={retryResolution}>
          {t("people.identifier-failed")}
        </Note>
      );
    case "invalid":
      return <Note id="people-invalid" icon="help">{t("people.not-found")}</Note>;
  }
}

function SearchStatus({ search: { state, retry } }: { search: People["search"] }) {
  const t = useT();
  if (state.isSearching) return <Note id="people-searching">{t("people.searching")}</Note>;
  if (state.didFail) return <Note id="people-search-failed" icon="info" onRetry={retry}>{t("people.search-failed")}</Note>;
  if (state.isIncomplete) return <Note id="people-incomplete" icon="info">{t("people.search-incomplete")}</Note>;
  return null;
}

/**
 * `query` is what `people` was made for; `emptyHint` says how to find the first person. With `invite`, a name that finds
 * nobody, and an empty list, end in an invite (7.6.2).
 */
export function PeopleList({
  people,
  query,
  emptyHint,
  excludedMessage,
  invite,
  ...row
}: RowProps & { people: People; query: string; emptyHint: string; invite?: Inviting }) {
  const t = useT();
  const heading = useId();
  if (people.mode === "resolve") {
    return <ResolutionSection people={people} excludedMessage={excludedMessage} {...row} />;
  }

  let list: ReactNode = null;
  switch (people.browseState) {
    case "people":
      list = <Rows key={query.trim()} people={people.people} label={t("people.contacts")} {...row} />;
      break;
    case "loading":
      list = <LoadingState />;
      break;
    case "failed":
      list = (
        <Note id="people-load-failed" icon="info" onRetry={people.reload}>
          {userFacingError(people.loadError)}
        </Note>
      );
      break;
    // Drawn as 5.2.5: one line in place of the list, under the rows that lead to somebody.
    case "noPeople":
      list = (
        <>
          <p className="people-empty-line" role="status" data-testid="people-empty">
            {emptyHint}
          </p>
          {invite && (
            <div className="people-invite-actions people-empty-invite">
              <InviteButtons name={null} {...invite} />
            </div>
          )}
        </>
      );
      break;
    case "noMatches": {
      // A key, link or address keeps its line: there is no name to carry. After a failed search nobody is known missing.
      const name = nameToInvite(query);
      if (invite && name !== null && !people.search.state.didFail) {
        list = (
          <div className="people-empty" data-testid="people-not-here">
            <EmptyState
              icon="user-plus"
              title={t("people.not-here-yet", { name })}
              action={
                <div className="people-invite-actions">
                  <InviteButtons name={name} {...invite} />
                </div>
              }
            >
              {t("people.not-here-yet-hint", { name })}
            </EmptyState>
          </div>
        );
        break;
      }
      list = (
        <div role="status" className="people-empty">
          <EmptyState icon="search" title={t("people.no-results", { query: query.trim() })}>
            {t("people.no-results-hint")}
          </EmptyState>
        </div>
      );
    }
  }
  return (
    <>
      {people.mode === "browse" && people.browseState === "people" && (
        <SectionHeading id={heading}>{t("people.contacts")}</SectionHeading>
      )}
      {list}
      {people.mode === "search" && <SearchStatus search={people.search} />}
    </>
  );
}
