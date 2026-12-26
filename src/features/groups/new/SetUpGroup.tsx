// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/NewGroupSetupView.swift (also RetentionPresetPickerView) and
// whitenoise-ios/whitenoise-ios/Group/GroupInfoFormSections.swift, drawn as m-group-new-name
// The second step of a new group: what it is called, how long its messages stay, and who is in it.
import { useEffect, useId, useRef, useState } from "react";
import { useSession } from "../../../app/context";
import { useBackend } from "../../../backend/context";
import { profilePictureSrc } from "../../../backend/people";
import { useT } from "../../../i18n";
import { useLayout } from "../../../shell/layout";
import { Avatar, Button, Icon, ListRow, RadioGroup, SectionHeading, Sheet, TextField } from "../../../ui";
import { PersonAvatar } from "../../people/PersonAvatar";
import type { ChatScope } from "../../chats/useChats";
import "../../onboarding/onboarding.css";
import { browserPhotos } from "../../onboarding/photo";
import { ProfilePhotoField } from "../../onboarding/ProfilePhotoField";
import { personLines } from "../../people/identity";
import { usePersonLines } from "../../people/PeopleList";
import { canCreate, normalizedName, retentionLabel, retentionPresets } from "./rules";
import type { NewGroup } from "./useNewGroup";

export function SetUpGroup({ scope, group }: { scope: ChatScope; group: NewGroup }) {
  const t = useT();
  const backend = useBackend();
  const phone = useLayout().columns === 1;
  const members = useId();
  const step = useRef<HTMLDivElement>(null);
  const nameField = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const [choosingTimer, setChoosingTimer] = useState(false);
  const { draft, change, creating, error } = group;
  const alone = draft.members.length === 0;
  const lines = usePersonLines(draft.members);

  useEffect(() => {
    (phone ? step : nameField).current?.focus();
  }, [phone]);

  return (
    <div ref={step} className="new-group-step" tabIndex={-1} aria-busy={creating} data-testid="new-group-setup">
      <div className="new-chat-list">
        <div className="new-group-fields">
          {/* 84 px, as m-group-new-name draws it. */}
          <ProfilePhotoField
            size={84}
            group
            name={draft.name}
            icon={normalizedName(draft.name) === "" ? "users" : undefined}
            photo={draft.photo}
            disabled={creating}
            tools={browserPhotos}
            onChange={(photo) => change({ photo })}
          />
          <TextField
            ref={nameField}
            label={t(alone ? "newGroup.name" : "newGroup.name-optional")}
            hideLabel
            placeholder={t("newGroup.called")}
            value={draft.name}
            onChange={(name) => change({ name })}
            helper={t(alone ? "newGroup.name-required-hint" : "newGroup.name-optional-hint")}
            disabled={creating}
            autoCapitalize="words"
            enterKeyHint="done"
            data-testid="group-name"
          />
          <TextField
            label={t("newGroup.description")}
            value={draft.description}
            onChange={(description) => change({ description })}
            lines={[2, 5]}
            disabled={creating}
            autoCapitalize="sentences"
            autoCorrect
            data-testid="group-description"
          />
        </div>
        <ListRow
          icon="timer"
          label={t("newGroup.timer")}
          value={retentionLabel(draft.retentionSeconds)}
          chevron
          disabled={creating}
          data-testid="group-timer"
          onClick={() => setChoosingTimer(true)}
        />
        <SectionHeading id={members}>{t("newGroup.members")}</SectionHeading>
        <ul className="people-rows" aria-labelledby={members}>
          <li>
            <You scope={scope} />
          </li>
          {draft.members.map((person, index) => {
            const { title } = personLines(person.name, person.npub);
            const second = lines[index];
            return (
              <li key={person.accountIdHex}>
                <ListRow
                  label={title}
                  subtitle={second ? <span className="person-line" data-testid="person-second-line">{second}</span> : undefined}
                  avatar={
                    <Avatar
                      name={title}
                      publicKey={person.accountIdHex}
                      src={profilePictureSrc(backend, scope.scopeId, person.pictureUrl)}
                    />
                  }
                  data-testid={`member-${person.accountIdHex}`}
                />
              </li>
            );
          })}
        </ul>
        {alone && <p className="new-group-note">{t("newGroup.members-later")}</p>}
      </div>
      <div className="new-group-footer">
        {error !== null && (
          <p className="new-group-error" role="alert" data-testid="new-group-error">
            <Icon name="info" size={20} />
            <span>{error}</span>
          </p>
        )}
        <Button
          loading={creating}
          disabled={!canCreate({ members: draft.members.length, name: draft.name, creating: false })}
          data-testid="create-group"
          onClick={group.create}
        >
          {t("newGroup.create")}
        </Button>
      </div>
      {choosingTimer && (
        <TimerPicker
          seconds={draft.retentionSeconds}
          onChoose={(retentionSeconds) => change({ retentionSeconds })}
          onClose={() => setChoosingTimer(false)}
        />
      )}
    </div>
  );
}

function You({ scope: { accountIdHex } }: { scope: ChatScope }) {
  const t = useT();
  const { accounts } = useSession();
  const name = accounts.find((account) => account.accountIdHex === accountIdHex)?.displayName ?? t("newGroup.you");
  return (
    <ListRow
      label={t("newGroup.you")}
      value={<span className="new-group-admin">{t("newGroup.admin")}</span>}
      avatar={<PersonAvatar accountIdHex={accountIdHex} name={name} />}
      data-testid="member-self"
    />
  );
}

function TimerPicker({
  seconds,
  onChoose,
  onClose,
}: {
  seconds: number;
  onChoose: (seconds: number) => void;
  onClose: () => void;
}) {
  const t = useT();
  return (
    <Sheet title={t("newGroup.timer")} onClose={onClose} data-testid="timer-picker">
      {/* The radio group of the details editor (m-timer); as in White Noise, a tap chooses and closes, the arrows only move. */}
      <RadioGroup<`${number}`>
        label={t("newGroup.timer")}
        value={`${seconds}`}
        options={retentionPresets.map((preset) => ({
          value: `${preset}` as const,
          label: retentionLabel(preset),
          "data-testid": `timer-${preset}`,
        }))}
        onChange={(preset) => onChoose(Number(preset))}
        onPick={onClose}
        data-testid="timer-options"
      />
      <p className="new-group-note">{t(seconds === 0 ? "newGroup.timer-off-hint" : "newGroup.timer-hint")}</p>
    </Sheet>
  );
}
