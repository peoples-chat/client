// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/SignOutForm.swift, SignOutView.swift,
// WipeOutcomeReportView.swift, EraseAppDataView.swift and AccountsView.swift (AddProfileSheet). Sign out's sheet: UI spec
// U24, board 7.9.12 (#428), its switch as two choices in words, and a warning while the key has no backup.
// What stays on screen while the account's own screens go away.
import { useState } from "react";
import { useApp, useSession } from "../../../app/context";
import { resolvePresentation } from "../../../app/session";
import { type MessageKey, useT } from "../../../i18n";
import { Button, Icon, InfoCard, RadioGroup, SectionHeading, Sheet, TextField } from "../../../ui";
import { Onboarding } from "../../onboarding/Onboarding";
import { useBackup } from "./backup";
import { type AccountExit, type ExitState, useAccountExit } from "./exit";
import { advancedPageId, keysPageId, openSettingsPage, profilePageId } from "./pageIds";
import { AccountSummary } from "./Profiles";
import { canExit, erasePhrase, hasExtraSpaces, matchesPhrase } from "./rules";
import { Mark } from "./SettingsHome";
import "./account.css";
import { hasCleanupIssues, type StageReport, stageHasCleanupIssues, type WipeFailure, type WipeReport } from "./wipeReport";

export function AccountOverlay() {
  const t = useT();
  const { exit, state } = useAccountExit();
  const presentation = resolvePresentation(useSession());
  // Nothing here works without the runtime; what was begun comes back with it.
  if (presentation === "bootstrap" || presentation === "failed") return null;
  if (state.erase.open) return <EraseAppData exit={exit} state={state.erase} />;
  if (state.report) {
    return (
      <Report report={state.report} choosing={presentation === "profileSelection"} onClose={exit.closeReport} />
    );
  }
  if (state.leaving) return <LeaveSheet key={state.leaving.intent} exit={exit} state={state} leaving={state.leaving} />;
  if (state.adding) {
    return (
      <Sheet title={t("accountSettings.add-profile")} onClose={exit.closeAddProfile} data-testid="add-profile-sheet">
        <div className="add-profile">
          <Onboarding addingProfile={{ onClose: exit.closeAddProfile, onDone: exit.closeAddProfile }} />
        </div>
      </Sheet>
    );
  }
  return null;
}

const deletion: [MessageKey, MessageKey][] = [
  ["accountSettings.delete-chats", "accountSettings.delete-chats-text"],
  ["accountSettings.delete-key", "accountSettings.delete-key-text"],
  ["accountSettings.delete-groups", "accountSettings.delete-groups-text"],
  ["accountSettings.delete-settings", "accountSettings.delete-settings-text"],
  ["accountSettings.delete-copies", "accountSettings.delete-copies-text"],
  ["accountSettings.delete-again", "accountSettings.delete-again-text"],
];

/** What signing out does with the profile's chats on this device: White Noise's "Wipe local data", as two choices in words. */
type ChatsChoice = "keep" | "remove";

/** Stands for the name until it is drawn apart, also when the name is in the sentence itself. */
const placeholder = "￼";

function LeaveSheet({
  exit,
  state,
  leaving: { intent, account, name },
}: {
  exit: AccountExit;
  state: ExitState;
  leaving: NonNullable<ExitState["leaving"]>;
}) {
  const t = useT();
  const { navigation } = useApp();
  const [chats, setChats] = useState<ChatsChoice>("keep");
  const [input, setInput] = useState("");
  const backup = useBackup(account.accountIdHex);
  const { busy, error } = state;
  const deleting = intent === "deleteProfile";
  const wiping = deleting || chats === "remove";
  // Said only of a key this device holds, which it knows no backup of (#410); a signer app holds the other kind.
  const unbackedKey = account.localSigning && backup.backedUp === undefined;
  const allowed = canExit({ wiping, input, name, busy });
  const title = t(deleting ? "accountSettings.delete-profile" : "accountSettings.sign-out");
  const [before = "", after = ""] = t("accountSettings.type-to-confirm", { name: placeholder }).split(placeholder);
  const action = deleting
    ? t("accountSettings.delete-profile")
    : t(wiping ? "accountSettings.sign-out-and-delete" : "accountSettings.sign-out");
  const progress = deleting
    ? t("accountSettings.deleting")
    : t(wiping ? "accountSettings.signing-out-wiping" : "accountSettings.signing-out");

  return (
    <Sheet title={title} onClose={exit.cancel} dismissible={!busy} data-testid="leave-sheet">
      <div className="account-sheet">
        <AccountSummary account={account} size={48} />
        {unbackedKey && (
          <InfoCard icon="key" tone="warning" title={t("accountSettings.not-backed-up")} data-testid="backup-warning">
            <p>{t("accountSettings.not-backed-up-text")}</p>
            <div className="card-more">
              <Button
                emphasis="secondary"
                size="compact"
                disabled={busy}
                data-testid="back-up-first"
                onClick={() => {
                  // Back to the sheet is a new start: nothing was done yet.
                  exit.cancel();
                  openSettingsPage(navigation, keysPageId, deleting ? advancedPageId : profilePageId);
                }}
              >
                {t("accountSettings.back-up-first")}
              </Button>
            </div>
          </InfoCard>
        )}
        {!deleting && (
          <div className="account-sheet-wide">
            <RadioGroup<ChatsChoice>
              label={t("accountSettings.chats-on-device")}
              value={chats}
              disabled={busy}
              options={[
                {
                  value: "keep",
                  label: t("accountSettings.keep-chats"),
                  subtitle: t("accountSettings.sign-out-hint"),
                  icon: "smartphone",
                  "data-testid": "keep-chats",
                },
                {
                  value: "remove",
                  label: t("accountSettings.remove-chats"),
                  subtitle: t("accountSettings.remove-chats-hint"),
                  icon: "trash",
                  "data-testid": "remove-chats",
                },
              ]}
              onChange={(choice) => {
                if (choice === chats) return;
                setChats(choice);
                setInput("");
                exit.clearError();
              }}
              data-testid="chats-choice"
            />
          </div>
        )}
        {deleting && (
          <>
            <p className="account-sheet-intro">{t("accountSettings.delete-intro")}</p>
            {deletion.map(([heading, text]) => (
              <section key={heading} className="account-detail">
                <h3>{t(heading)}</h3>
                <p>{t(text)}</p>
              </section>
            ))}
          </>
        )}
        {wiping && !deleting && (
          <InfoCard icon="info" tone="warning" title={t("accountSettings.lose-chats")}>
            <p>{t("accountSettings.lose-chats-text")}</p>
            <p className="card-more">{t("accountSettings.copies-remain")}</p>
          </InfoCard>
        )}
        {wiping && (
          <TextField
            label={t("accountSettings.profile-name")}
            value={input}
            onChange={setInput}
            disabled={busy}
            enterKeyHint="done"
            helper={
              <>
                {before}
                <strong className="confirm-name">{name}</strong>
                {after}
                {hasExtraSpaces(input, name) && <span className="confirm-spaces">{t("accountSettings.extra-spaces")}</span>}
              </>
            }
            data-testid="confirm-name"
          />
        )}
        {error && (
          <p className="settings-error" role="alert" data-testid="leave-error">
            {error}
          </p>
        )}
        <Button
          emphasis={wiping ? "danger" : "primary"}
          loading={busy}
          disabled={!allowed && !busy}
          data-testid="leave-confirm"
          onClick={() => void exit.leave(wiping)}
        >
          {action}
        </Button>
        <p className={busy && wiping ? "account-sheet-progress" : "ui-visually-hidden"} role="status">
          {busy ? (wiping ? t("accountSettings.wipe-progress") : progress) : ""}
        </p>
      </div>
    </Sheet>
  );
}

const stageTitles: Record<StageReport["stage"], MessageKey> = {
  leavingGroups: "accountSettings.stage-groups",
  deletingKeyPackages: "accountSettings.stage-key-packages",
  wipingLocalData: "accountSettings.stage-device",
};

/** While a profile is still to be chosen, only its button closes it: not a swipe, a press beside it or Escape. */
function Report({ report, choosing, onClose }: { report: WipeReport; choosing: boolean; onClose: () => void }) {
  const t = useT();
  const issues = hasCleanupIssues(report);
  return (
    <Sheet
      title={t("accountSettings.cleanup-details")}
      onClose={onClose}
      dismissible={!choosing}
      data-testid="wipe-report"
    >
      <div className="account-sheet">
        <div className="account-detail">
          <h3>{t(issues ? "accountSettings.cleanup-incomplete" : "accountSettings.refresh-failed")}</h3>
          <p>{t(issues ? "accountSettings.cleanup-incomplete-text" : "accountSettings.refresh-failed-text")}</p>
        </div>
      </div>
      {(report.siblingsNotReached || report.leftToSiblings > 0) && (
        <section data-testid="report-siblings">
          <SectionHeading>{t("accountSettings.other-devices")}</SectionHeading>
          {report.leftToSiblings > 0 && (
            <p className="report-line">
              <Mark warning={false} label={t("accountSettings.cleanup-done")} />
              <span>{t("accountSettings.left-to-devices", { count: report.leftToSiblings })}</span>
            </p>
          )}
          {report.siblingsNotReached && (
            <p className="report-line">
              <Mark warning label={t("accountSettings.cleanup-warning")} />
              <span>{t("accountSettings.devices-not-reached")}</span>
            </p>
          )}
        </section>
      )}
      {report.stages.map((stage) => (
        <Stage key={stage.stage} stage={stage} wiped={report.wiped} />
      ))}
      {choosing && (
        <div className="account-sheet-actions">
          <Button data-testid="report-close" onClick={onClose}>
            {t("ui.close")}
          </Button>
        </div>
      )}
    </Sheet>
  );
}

const shownFailures = 3;

function Stage({ stage, wiped }: { stage: StageReport; wiped: boolean }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const issues = stageHasCleanupIssues(stage);
  const hidden = stage.failures.length - shownFailures;

  const summary = () => {
    switch (stage.stage) {
      case "leavingGroups":
        return t("accountSettings.groups-left", { count: stage.completed ?? 0 });
      case "deletingKeyPackages":
        return t("accountSettings.key-packages-deleted", { count: stage.completed ?? 0 });
      case "wipingLocalData":
        if (!wiped) return t("accountSettings.data-kept");
        return t(issues ? "accountSettings.data-incomplete" : "accountSettings.data-wiped");
    }
  };
  const explanation: Record<StageReport["stage"], MessageKey> = {
    leavingGroups: "accountSettings.groups-failed",
    deletingKeyPackages: "accountSettings.key-packages-failed",
    wipingLocalData: "accountSettings.data-may-remain",
  };

  return (
    <section data-testid={`report-${stage.stage}`}>
      <SectionHeading>{t(stageTitles[stage.stage])}</SectionHeading>
      <div className="report-line">
        <Mark
          warning={issues}
          label={t(issues ? "accountSettings.cleanup-warning" : "accountSettings.cleanup-done")}
        />
        <div>
          <p>{summary()}</p>
          {issues && <p className="report-explanation">{t(explanation[stage.stage])}</p>}
        </div>
      </div>
      <ul className="report-failures">
        {(all ? stage.failures : stage.failures.slice(0, shownFailures)).map((failure, index) => (
          <li key={index}>
            <Failure failure={failure} />
          </li>
        ))}
      </ul>
      {!all && hidden > 0 && (
        <Button emphasis="text" size="compact" data-testid="report-more" onClick={() => setAll(true)}>
          {t("accountSettings.show-more", { count: hidden })}
        </Button>
      )}
    </section>
  );
}

function Failure({ failure }: { failure: WipeFailure }) {
  const t = useT();
  if (failure.kind === "accountRefresh") return t("accountSettings.refresh-failed-item");
  if (failure.subject) return <span className="ui-mono">{failure.subject}</span>;
  return t("accountSettings.no-details");
}

function EraseAppData({ exit, state }: { exit: AccountExit; state: ExitState["erase"] }) {
  const t = useT();
  const [phrase] = useState(() => erasePhrase());
  const [input, setInput] = useState("");
  // Once it has begun there is no way back: what is left of the data is of no use.
  const recovering = state.failed;
  const allowed = recovering || matchesPhrase(input, phrase);
  return (
    <Sheet
      title={t("accountSettings.erase-app-data")}
      onClose={exit.cancelErase}
      dismissible={!state.busy && !recovering}
      data-testid="erase-sheet"
    >
      <div className="account-sheet">
        <InfoCard icon="info" tone="warning" title={t("accountSettings.erase-warning")}>
          {t("accountSettings.erase-warning-text")}
        </InfoCard>
        {recovering ? (
          <p className="settings-error" role="alert" data-testid="erase-failed">
            {t("accountSettings.erase-failed")}
          </p>
        ) : (
          <>
            <p className="erase-phrase" data-testid="erase-phrase">
              {phrase}
            </p>
            <TextField
              label={t("accountSettings.confirmation-phrase")}
              value={input}
              onChange={setInput}
              disabled={state.busy}
              helper={t("accountSettings.enter-words")}
              data-testid="erase-input"
            />
          </>
        )}
        <Button
          emphasis="danger"
          loading={state.busy}
          disabled={!allowed && !state.busy}
          data-testid="erase"
          onClick={() => void exit.erase()}
        >
          {t(recovering ? "ui.retry" : "accountSettings.erase")}
        </Button>
        <p className={state.busy ? "account-sheet-progress" : "ui-visually-hidden"} role="status">
          {state.busy && (
            <>
              <Icon name="timer" size={16} /> {t("accountSettings.erasing")} {t("accountSettings.erase-progress")}
            </>
          )}
        </p>
      </div>
    </Sheet>
  );
}
