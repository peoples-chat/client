// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/conversation/
// ConversationScreen.kt (the Share user picker: oneself is not offered, a person named by a key or an address is chosen at
// once, several can be chosen, Send sends them) and ui/chats/newchat/ContactPickerScreen.kt, drawn with the people picker of
// m-group-new-members (the chosen chips, the list, one button at the foot), as AddMembersSheet is
// Whom to share: the people of the account, searched as in New chat.
import { useEffect, useRef, useState } from "react";
import { useT } from "../../../i18n";
import { useLayout } from "../../../shell/layout";
import { Button, SearchField, Sheet } from "../../../ui";
import { Chosen } from "../../groups/new/PickPeople";
import "../../groups/new/newGroup.css";
import { isChosen, withMember, withoutMember } from "../../groups/new/rules";
import { canPaste, paste } from "../../people/NewChat";
import "../../people/people.css";
import { PeopleList } from "../../people/PeopleList";
import { type Person, usePeople } from "../../people/usePeople";

export interface ContactPickerProps {
  scopeId: string;
  accountIdHex: string;
  /** Who were chosen, in the order they were. The picker closes then. */
  onSend: (people: Person[]) => void;
  onClose: () => void;
}

export function ContactPicker({ scopeId, accountIdHex, onSend, onClose }: ContactPickerProps) {
  const t = useT();
  const phone = useLayout().columns === 1;
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<Person[]>([]);
  const [excluded] = useState(() => [accountIdHex]);
  const people = usePeople(scopeId, query, excluded);
  const step = useRef<HTMLDivElement>(null);

  // Somebody named by a key or an address is chosen at once (autoSelectResolvedIdentifier), unless they are already.
  const found = people.resolution?.type === "resolved" ? people.resolution.person : null;
  const latest = useRef({ found, chosen });
  useEffect(() => {
    latest.current = { found, chosen };
  });
  const foundId = found?.accountIdHex;
  useEffect(() => {
    const { found: person, chosen: now } = latest.current;
    if (foundId === undefined || !person || isChosen(now, person)) return;
    setChosen((before) => withMember(before, person));
    setQuery("");
  }, [foundId]);

  const choose = (person: Person) => {
    if (people.mode !== "resolve" && isChosen(chosen, person)) {
      setChosen((before) => withoutMember(before, person));
      return;
    }
    setChosen((before) => withMember(before, person));
    if (query === "") return;
    setQuery("");
    step.current?.focus();
  };

  return (
    <Sheet
      title={t("attach.contact-title")}
      subtitle={t("groupDetails.selected", { count: chosen.length })}
      onClose={onClose}
      data-testid="contact-picker"
    >
      <div className="new-chat add-members">
        <div ref={step} className="new-group-step" tabIndex={-1}>
          <div className="new-chat-search">
            <SearchField
              prompt={t("people.search-prompt")}
              query={query}
              onChange={setQuery}
              onPaste={canPaste() ? () => void paste(setQuery) : undefined}
              focusesOnAppear={!phone}
              data-testid="contact-picker-search"
            />
          </div>
          <div className="new-chat-list" data-testid="contact-picker-list">
            <Chosen
              scopeId={scopeId}
              members={chosen}
              onRemove={(person) => setChosen((before) => withoutMember(before, person))}
              onLastRemoved={() => step.current?.focus()}
            />
            <PeopleList
              people={people}
              query={query}
              scopeId={scopeId}
              emptyHint={t("attach.contact-empty")}
              isChosen={(person) => isChosen(chosen, person)}
              onSelect={choose}
            />
          </div>
          <div className="new-group-footer">
            <Button icon="arrow-up"disabled={chosen.length === 0} data-testid="contact-picker-send" onClick={() => onSend(chosen)}>
              {t("composer.send")}
            </Button>
          </div>
        </div>
      </div>
    </Sheet>
  );
}
