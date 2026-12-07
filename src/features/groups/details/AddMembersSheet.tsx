// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/AddMembersSheet.swift and AddMembersSheetViewModel.swift
// (toggle, remove, invite), with the picker of the new group (PickPeople), drawn as m-group-new-members
// More people for a group that exists: who is in it already, and oneself, are not offered.
import { useEffect, useMemo, useRef, useState } from "react";
import { useBackend } from "../../../backend/context";
import { useT } from "../../../i18n";
import { useLayout } from "../../../shell/layout";
import { Button, Icon, SearchField, Sheet } from "../../../ui";
import { canPaste, paste } from "../../people/NewChat";
import { PeopleList } from "../../people/PeopleList";
import "../../people/people.css";
import { usableName } from "../../people/identity";
import { type Person, useFetchedProfiles, usePeople } from "../../people/usePeople";
import { Chosen } from "../new/PickPeople";
import "../new/newGroup.css";
import { isChosen, withMember, withoutMember } from "../new/rules";
import { usePrewarm } from "../new/useNewGroup";
import { canInvite, excludedInviteMessage } from "./rules";

export function AddMembersSheet({
  scopeId,
  selfIdHex,
  excluded,
  error,
  onInvite,
  onClose,
  aboveCalls = false,
}: {
  scopeId: string;
  selfIdHex: string;
  /** Oneself and the members: never offered. */
  excluded: readonly string[];
  /** Why the last invite failed. */
  error: string | null;
  /** True when somebody was added: the sheet closes then. */
  onInvite: (people: Person[]) => Promise<boolean>;
  onClose: () => void;
  /** Over the call screen: Add members of a group call's Add people (#1067). */
  aboveCalls?: boolean;
}) {
  const t = useT();
  const { commands } = useBackend();
  const phone = useLayout().columns === 1;
  const [query, setQuery] = useState("");
  const [picked, setChosen] = useState<Person[]>([]);
  // Somebody who was named by a key is chosen before there is a name for them; the notices name them (knownDisplayName).
  const unnamed = useMemo(() => picked.flatMap(({ name, npub }) => (name === null ? [npub] : [])), [picked]);
  const fetched = useFetchedProfiles(unnamed);
  const chosen = useMemo(
    () =>
      picked.map((person) => {
        const known = fetched.get(person.accountIdHex);
        return {
          ...person,
          name: person.name ?? usableName(known?.displayName, known?.profile?.displayName, known?.profile?.name),
          pictureUrl: person.pictureUrl ?? known?.pictureUrl ?? null,
        };
      }),
    [picked, fetched],
  );
  const [inviting, setInviting] = useState(false);
  const running = useRef(false);
  /** The error is this sheet's only after its own invite failed. */
  const [failed, setFailed] = useState(false);
  const people = usePeople(scopeId, query, excluded);
  const step = useRef<HTMLDivElement>(null);
  const prewarm = usePrewarm(commands, scopeId);
  const latestPrewarm = useRef(prewarm);
  useEffect(() => {
    latestPrewarm.current = prewarm;
  });
  // A change of who is chosen looks them up ahead of the invite (scheduleMemberKeyPackagePrewarm).
  const refs = useMemo(() => chosen.map(({ memberRef }) => memberRef), [chosen]);
  useEffect(() => latestPrewarm.current(refs), [refs]);

  useEffect(() => {
    if (phone) step.current?.focus();
  }, [phone]);

  // Somebody named by a key or an address selects themselves, unless they are chosen already (autoSelect).
  const found = people.resolution?.type === "resolved" ? people.resolution.person : null;
  const latest = useRef({ found, chosen, inviting });
  useEffect(() => {
    latest.current = { found, chosen, inviting };
  });
  const foundId = found?.accountIdHex;
  useEffect(() => {
    const { found: person, chosen: now, inviting: busy } = latest.current;
    if (foundId === undefined || !person || busy || isChosen(now, person)) return;
    setChosen((before) => withMember(before, person));
    setQuery("");
  }, [foundId]);

  const add = (person: Person) => setChosen((before) => withMember(before, person));
  const remove = (person: Person) => setChosen((before) => withoutMember(before, person));
  const choose = (person: Person) => {
    if (inviting) return;
    if (people.mode !== "resolve" && isChosen(chosen, person)) {
      remove(person);
      return;
    }
    add(person);
    if (query === "") return;
    setQuery("");
    step.current?.focus();
  };

  const invite = async () => {
    // Taken before the first await: a second press starts no second invite.
    if (!canInvite({ chosen: chosen.length, inviting: running.current })) return;
    running.current = true;
    setInviting(true);
    const added = await onInvite(chosen);
    running.current = false;
    setInviting(false);
    setFailed(!added);
    if (added) onClose();
  };

  return (
    <Sheet
      title={t("groupDetails.add-members-title")}
      subtitle={t("groupDetails.selected", { count: chosen.length })}
      dismissible={!inviting}
      onClose={onClose}
      aboveCalls={aboveCalls}
      data-testid="add-members-sheet"
    >
      <div className="new-chat add-members" aria-busy={inviting}>
        <div ref={step} className="new-group-step" tabIndex={-1}>
          <div className="new-chat-search">
            <SearchField
              prompt={t("newGroup.search")}
              query={query}
              onChange={setQuery}
              onPaste={canPaste() ? () => void paste(setQuery) : undefined}
              focusesOnAppear={!phone}
              data-testid="add-members-search"
            />
          </div>
          <div className={inviting ? "new-chat-list new-chat-busy" : "new-chat-list"} data-testid="add-members-list">
            <Chosen
              scopeId={scopeId}
              members={chosen}
              onRemove={(person) => !inviting && remove(person)}
              onLastRemoved={() => step.current?.focus()}
            />
            <PeopleList
              people={people}
              query={query}
              scopeId={scopeId}
              emptyHint={t("newGroup.empty-hint")}
              isChosen={(person) => isChosen(chosen, person)}
              excludedMessage={(accountIdHex) => excludedInviteMessage(selfIdHex, accountIdHex)}
              onSelect={choose}
            />
          </div>
          <div className="new-group-footer">
            {failed && error !== null && !inviting && (
              <p className="new-group-error" role="alert" data-testid="add-members-error">
                <Icon name="info" size={20} />
                <span>{error}</span>
              </p>
            )}
            <Button
              disabled={!canInvite({ chosen: chosen.length, inviting: false })}
              loading={inviting}
              data-testid="add-members-invite"
              onClick={() => void invite()}
            >
              {inviting ? t("groupDetails.invite-sending") : t("groupDetails.invite")}
            </Button>
          </div>
        </div>
      </div>
    </Sheet>
  );
}
