// SPDX-License-Identifier: AGPL-3.0-only
// "Add people" of boards 1.7.4 (m-call-group) and 2.1.5 (d-call), design audit P6 (#1067). White Noise has no calls; the
// members and who may add more are White Noise's, as the group's details read them (GroupDetailsViewModel.swift,
// through useGroupDetails), and Add members is its AddMembersSheet.swift (#924).
// The sheet lists the members of the call's group who are not in the call. "Ring again" sends the call's invite again
// under the same call (core/crates/calls/src/machine.rs, `ring_again`), so that they ring; an admin can also add members to
// the group, who then ring with Ring again, or join through the chat's banner once it has rung for them.
import { useEffect, useMemo, useState } from "react";
import type { Participant } from "../../backend/backend";
import { useBackendEvent } from "../../backend/hooks";
import { useT, userFacingError } from "../../i18n";
import { Button, Icon, InfoCard, ListRow, LoadingState, SectionHeading, Sheet } from "../../ui";
import { AddMembersSheet } from "../groups/details/AddMembersSheet";
import { canInviteMembers, excludedInviteAccountIds } from "../groups/details/rules";
import { useGroupDetails } from "../groups/details/useGroupDetails";
import { useKnownNames } from "../groups/details/useKnownNames";
import { PersonAvatar } from "../people/PersonAvatar";
import { MAX_IN_CALL } from "./machine";

/** Whom Ring again would ring: the group's other members who are not in the call, as given. */
export function notInCall(
  members: readonly { memberIdHex: string; isSelf: boolean }[],
  participants: readonly Pick<Participant, "accountIdHex">[],
): string[] {
  const inCall = new Set(participants.map(({ accountIdHex }) => accountIdHex.toLowerCase()));
  return members
    .filter(({ isSelf, memberIdHex }) => !isSelf && !inCall.has(memberIdHex.toLowerCase()))
    .map(({ memberIdHex }) => memberIdHex);
}

/** Whether the call has `MAX_IN_CALL` people in it, this account among them. */
export const callIsFull = (participants: readonly unknown[]) => participants.length + 1 >= MAX_IN_CALL;

type Rung = { status: "idle" } | { status: "ringing" } | { status: "rang" } | { status: "refused"; reason: unknown };

export function AddPeopleSheet({
  scopeId,
  selfIdHex,
  groupIdHex,
  participants,
  onRingAgain,
  onClose,
}: {
  scopeId: string;
  selfIdHex: string;
  groupIdHex: string;
  /** The others in the call. */
  participants: readonly Participant[];
  /** Answers why it was refused, or null. */
  onRingAgain: () => Promise<unknown>;
  onClose: () => void;
}) {
  const t = useT();
  const model = useGroupDetails(scopeId, groupIdHex);
  const { refresh } = model;
  // Members added here, or by another admin meanwhile, show as they come (as the group's details).
  useBackendEvent("groupStateUpdated", (event) => {
    if (event.accountIdHex === selfIdHex && event.groupIdHex === groupIdHex) void refresh();
  });
  const [adding, setAdding] = useState(false);
  const [rung, setRung] = useState<Rung>({ status: "idle" });
  const snapshot = model.state.status === "ready" ? model.state.data : null;
  const members = useMemo(() => snapshot?.details.members ?? [], [snapshot]);
  const out = useMemo(() => notInCall(members, participants), [members, participants]);
  const names = useKnownNames(out);  const full = callIsFull(participants);
  const canAdd = snapshot !== null && canInviteMembers(snapshot.details.group, snapshot.managementState);
  // Somebody new is not in the call: what was rung before does not stand for them.
  const outKey = out.join(",");
  useEffect(() => setRung((now) => (now.status === "rang" ? { status: "idle" } : now)), [outKey]);

  if (adding && snapshot) {
    return (
      <AddMembersSheet
        scopeId={scopeId}
        selfIdHex={selfIdHex}
        excluded={excludedInviteAccountIds(selfIdHex, members)}
        error={model.actionError}
        onInvite={model.invite}
        onClose={() => setAdding(false)}
        aboveCalls
      />
    );
  }

  const ringAgain = async () => {
    setRung({ status: "ringing" });
    const refused = await onRingAgain();
    setRung(refused ? { status: "refused", reason: refused } : { status: "rang" });
  };
  const nameOf = (id: string) => {
    const member = members.find(({ memberIdHex }) => memberIdHex === id);
    return names.get(id.toLowerCase()) ?? member?.displayName ?? t("chats.someone");
  };

  return (
    <Sheet title={t("calls.add-people")} onClose={onClose} aboveCalls data-testid="call-add-people-sheet">
      {model.state.status === "loading" ? (
        <LoadingState />
      ) : (
        <div className="call-add-people">
          <section aria-label={t("calls.not-in-call")} data-testid="call-not-in-call">
            <SectionHeading level={3}>{t("calls.not-in-call")}</SectionHeading>
            {out.length === 0 ? (
              <p className="call-picker-hint" data-testid="call-everyone-in">
                {t("calls.everyone-in-call")}
              </p>
            ) : (
              out.map((id) => (
                <ListRow
                  key={id}
                  avatar={<PersonAvatar accountIdHex={id} name={nameOf(id)} size={40} />}
                  label={nameOf(id)}
                  data-testid="call-not-in-call-member"
                />
              ))
            )}
          </section>
          {canAdd && (
            <ListRow
              icon="user-plus"
              label={t("groupDetails.add-members")}
              chevron
              onClick={() => setAdding(true)}
              data-testid="call-add-members"
            />
          )}
          <div className="call-add-people-footer">
            {full && out.length > 0 && (
              <div data-testid="call-add-people-full">
                <InfoCard icon="info" tone="warning" title={t("calls.full")}>
                  {t("errors.call-full")}
                </InfoCard>
              </div>
            )}
            {rung.status === "refused" && (
              <p className="call-add-people-error" role="alert" data-testid="call-ring-again-error">
                <Icon name="info" size={20} />
                <span>{userFacingError(rung.reason)}</span>
              </p>
            )}
            {rung.status === "rang" && (
              <p className="call-picker-hint" role="status" data-testid="call-rang-again">
                {t("calls.rang-again")}
              </p>
            )}
            {out.length > 0 && !full && rung.status !== "rang" && (
              <p className="call-picker-hint">{t("calls.ring-again-hint")}</p>
            )}
            <Button
              icon="phone"
              disabled={out.length === 0 || full || rung.status === "rang"}
              loading={rung.status === "ringing"}
              data-testid="call-ring-again"
              onClick={() => void ringAgain()}
            >
              {t("calls.ring-again")}
            </Button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
