// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/NewGroupPickerView.swift and
// whitenoise-ios/whitenoise-ios/Recipients/RecipientRowViews.swift (SelectedRecipientRail), drawn as m-group-new-members
// The first step of a new group: who is in it.
import { type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { useBackend } from "../../../backend/context";
import { profilePictureSrc } from "../../../backend/people";
import { useT } from "../../../i18n";
import { useLayout } from "../../../shell/layout";
import { Avatar, Button, Icon, SearchField } from "../../../ui";
import type { ChatScope } from "../../chats/useChats";
import { personLines } from "../../people/identity";
import { canPaste, paste } from "../../people/NewChat";
import { PeopleList } from "../../people/PeopleList";
import { type Person, usePeople } from "../../people/usePeople";
import type { NewGroup } from "./useNewGroup";

export function PickPeople({
  scope: { scopeId, accountIdHex },
  group,
  onNext,
}: {
  scope: ChatScope;
  group: NewGroup;
  onNext: () => void;
}) {
  const t = useT();
  const phone = useLayout().columns === 1;
  const [query, setQuery] = useState("");
  const excluded = useMemo(() => [accountIdHex], [accountIdHex]);
  const people = usePeople(scopeId, query, excluded);
  const step = useRef<HTMLDivElement>(null);

  // On a desktop the search field takes it. The keyboard of a phone stays away until the field is chosen.
  useEffect(() => {
    if (phone) step.current?.focus();
  }, [phone]);

  const found = people.resolution?.type === "resolved" ? people.resolution.person : null;
  const latest = useRef({ found, group });
  useEffect(() => {
    latest.current = { found, group };
  });
  // Who was named by a key or an address was named on purpose: chosen at once. Whom one takes out again is not.
  const foundId = found?.accountIdHex;
  useEffect(() => {
    const { found: person, group: now } = latest.current;
    if (foundId === undefined || !person || now.isChosen(person)) return;
    now.add(person);
    setQuery("");
  }, [foundId]);

  const choose = (person: Person) => {
    if (people.mode !== "resolve" && group.isChosen(person)) {
      group.remove(person);
      return;
    }
    group.add(person);
    if (query === "") return;
    setQuery("");
    // The rows of the search go away, and the focus would with them.
    step.current?.focus();
  };

  return (
    <div ref={step} className="new-group-step" tabIndex={-1} data-testid="new-group-people">
      <div className="new-chat-search">
        <SearchField
          prompt={t("newGroup.search")}
          query={query}
          onChange={setQuery}
          onPaste={canPaste() ? () => void paste(setQuery) : undefined}
          focusesOnAppear={!phone}
          data-testid="people-search"
        />
      </div>
      <div className="new-chat-list" data-testid="new-group-list">
        <Chosen
          scopeId={scopeId}
          members={group.draft.members}
          onRemove={group.remove}
          onLastRemoved={() => step.current?.focus()}
        />
        <PeopleList
          people={people}
          query={query}
          scopeId={scopeId}
          emptyHint={t("newGroup.empty-hint")}
          isChosen={group.isChosen}
          onSelect={choose}
        />
      </div>
      <div className="new-group-footer">
        <Button data-testid="new-group-next" onClick={onNext}>
          {t("newGroup.next")}
        </Button>
      </div>
    </div>
  );
}

/** The first word of a name ("Astrid" of "Astrid Holm"); the name itself when it has one word only. */
export const firstName = (name: string) => name.trim().split(/\s+/u)[0] || name;

/** The people chosen so far, a chip each; a press takes one out. Also the rail of Add members. */
export function Chosen({
  scopeId,
  members,
  onRemove,
  onLastRemoved,
}: {
  scopeId: string;
  members: Person[];
  onRemove: (person: Person) => void;
  onLastRemoved: () => void;
}) {
  const t = useT();
  const backend = useBackend();
  if (members.length === 0) return null;

  const remove = (person: Person) => (event: MouseEvent<HTMLElement>) => {
    const item = event.currentTarget.closest("li");
    const next = (item?.nextElementSibling ?? item?.previousElementSibling)?.querySelector("button");
    if (next) next.focus();
    else onLastRemoved();
    onRemove(person);
  };
  return (
    <ul className="new-group-chosen" aria-label={t("newGroup.chosen-people")}>
      {members.map((person) => {
        const { title } = personLines(person.name, person.npub);
        return (
          <li key={person.accountIdHex}>
            <button
              type="button"
              className="new-group-chip"
              aria-label={t("newGroup.remove", { name: title })}
              data-testid={`chosen-${person.accountIdHex}`}
              onClick={remove(person)}
            >
              <span>
                <Avatar
                  name={title}
                  publicKey={person.accountIdHex}
                  src={profilePictureSrc(backend, scopeId, person.pictureUrl)}
                  size={28}
                />
                {/* The first name, as the design's chips have it; the label says the whole name. */}
                <span className="new-group-chip-name" aria-hidden="true">
                  {firstName(title)}
                </span>
                <Icon name="close" size={14} stroke={2.4} />
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
