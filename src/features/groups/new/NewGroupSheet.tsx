// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/NewChatFlowView.swift (the steps of a new group)
// New chat, and over it the two steps of a new group.
import { useCallback, useMemo, useState } from "react";
import { useApp, useSession } from "../../../app/context";
import { useT, userFacingError } from "../../../i18n";
import { ErrorState, LoadingState, Sheet } from "../../../ui";
import { type ChatScope, useChatScope } from "../../chats/useChats";
import { NewChatSheet, type NewChatSheetProps } from "../../people/NewChat";
import { NewChatWithSharing } from "../../profile/AddSomeoneHere";
import "./newGroup.css";
import { PickPeople } from "./PickPeople";
import { SetUpGroup } from "./SetUpGroup";
import { type NewGroupEditing, useNewGroup, useNewGroupDraft } from "./useNewGroup";

/** The button of the chat list. */
export function NewChatActionsButton() {
  return <NewChatWithSharing Flow={NewChatFlow} />;
}

/** Nothing of one account stays in another. */
export function NewChatFlow(props: NewChatSheetProps) {
  const { activeAccountRef } = useSession();
  return <Flow key={activeAccountRef} {...props} />;
}

type Step = "people" | "setup";

function Flow({ actions, onClose }: NewChatSheetProps) {
  const [step, setStep] = useState<Step | null>(null);
  const editing = useNewGroupDraft();
  const all = useMemo(() => ({ ...actions, newGroup: () => setStep("people") }), [actions]);
  return (
    <>
      {/* Before the sheet it lies over: the one that closes first gives the focus back first. */}
      {step && <NewGroupSheet step={step} editing={editing} onStep={setStep} onClose={onClose} />}
      <NewChatSheet actions={all} onClose={onClose} />
    </>
  );
}

interface StepProps {
  step: Step;
  editing: NewGroupEditing;
  onStep: (step: Step) => void;
  /** Leaves all of it. */
  onClose: () => void;
}

function NewGroupSheet(props: StepProps) {
  const t = useT();
  const { state, reload } = useChatScope();
  if (state.status === "ready" && state.data) return <Steps key={state.data.scopeId} scope={state.data} {...props} />;
  return (
    <Sheet
      page
      title={t("newGroup.title")}
      onClose={props.onClose}
      data-testid="new-group-sheet"
    >
      <div className="new-chat new-group">
        {state.status === "loading" && <LoadingState />}
        {state.status === "failed" && <ErrorState title={userFacingError(state.error)} onRetry={reload} />}
        {state.status === "ready" && <ErrorState title={t("errors.unknown-account")} />}
      </div>
    </Sheet>
  );
}

function Steps({ scope, step, editing, onStep, onClose }: StepProps & { scope: ChatScope }) {
  const t = useT();
  const { presentChat } = useApp();
  const open = useCallback(
    (groupIdHex: string) => {
      onClose();
      presentChat({ groupIdHex });
    },
    [onClose, presentChat],
  );
  const group = useNewGroup(scope.scopeId, editing, open);
  const count = group.draft.members.length;
  const people = step === "people";
  return (
    // The design's headers: "New group" and how many are chosen, with Close alone (m-group-new-members); then "Name the
    // group" with Back alone (m-group-new-name). White Noise has a chevron and ✕ on both.
    <Sheet
      page
      title={t(people ? "newGroup.title" : "newGroup.name-title")}
      subtitle={people && count > 0 ? t("newGroup.chosen", { count }) : undefined}
      // Not left while the group is being made: the user would not be brought to it.
      dismissible={!group.creating}
      onBack={people ? undefined : () => onStep("people")}
      closable={people}
      onClose={onClose}
      data-testid="new-group-sheet"
    >
      <div className="new-chat new-group">
        {people ? (
          <PickPeople
            scope={scope}
            group={group}
            onNext={() => {
              group.prewarm();
              onStep("setup");
            }}
          />
        ) : (
          <SetUpGroup scope={scope} group={group} />
        )}
      </div>
    </Sheet>
  );
}
