// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Devices/LinkedDevicesView.swift. Layout: m-devices (1.9.1)
// Settings → Linked devices: this profile's devices with when each was linked and last active, a new sign-in as the
// yellow "Was this you?" card, the requests to link that wait here, and one "Link a new device" button. Linking this device
// to another, the earlier sign-ins and the chat counts are behind an Advanced row, as the revised board asks.
import { useState } from "react";
import { useApp, useSession } from "../../app/context";
import type { LinkedDevice, UnrecognizedSignIn } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useLanguage, useT, userFacingError } from "../../i18n";
import { Avatar, Button, ConfirmDialog, Icon, InfoCard, ListRow, LoadingState, Menu, SectionHeading } from "../../ui";
import { useAccountExit } from "../settings/account/exit";
import { syncStatusPageId } from "../settings/account/pageIds";
import { Subpage } from "../settings/system/Subpage";
import { devicesPage } from "./DeviceBanner";
import { DeviceDetailSheet } from "./DeviceDetailSheet";
import { RunError, useRun } from "./LinkParts";
import {
  answeredElsewhere,
  chatProgress,
  compromiseDetail,
  deviceIcon,
  deviceName,
  deviceStatus,
  isInProgress,
  isNewSignIn,
  linkedLine,
  moveSiblings,
  moveTitle,
  offersStartFresh,
  promptSummary,
  shortDate,
  siblingMessage,
  signInDetail,
  signInTitle,
} from "./presentation";
import {
  type DeviceLinks,
  type DeviceLinksState,
  hasDeviceGroup,
  otherDevices,
  pendingOf,
  stalledOf,
  stepOf,
  thisDevice,
  warnsBeforeMove,
} from "./store";
import { syncRowSubtitle } from "./syncStatus";
import { now, useWantDeviceLinks } from "./useDeviceLinks";
import "./devices.css";

type Confirmation = { type: "reject"; signIn: UnrecognizedSignIn } | { type: "startFresh" } | { type: "reset" };

export function DevicesPage() {
  const t = useT();
  const { links, state } = useWantDeviceLinks();
  const { busy, error, run } = useRun();
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState(false);

  if (state.scope === null) return <LoadingState />;
  const acting = { state, links, busy, run, onConfirm: setConfirmation };
  return (
    <div className="devices" data-testid="devices">
      {advanced ? (
        <Subpage title={t("devices.advanced")} onBack={() => setAdvanced(false)} data-testid="devices-advanced">
          <SignIns {...acting} />
          <LinkSection state={state} links={links} />
        </Subpage>
      ) : (
        <>
          {state.compromiseWarning.length > 0 && <Compromise {...acting} />}
          {stalledOf(state) && (
            <section className="device-card" data-testid="stalled">
              <InfoCard icon="info" tone="warning" title={t("devices.stalled")}>
                {t("devices.stalled-message")}
              </InfoCard>
              <Button
                size="standard"
                emphasis="secondary"
                disabled={busy !== null}
                data-testid="reset-repair"
                onClick={() => setConfirmation({ type: "reset" })}
              >
                {t("devices.reset-and-link")}
              </Button>
            </section>
          )}
          {(state.signIns ?? []).filter(isNewSignIn).map((signIn) => (
            <NewSignInCard key={signIn.slotIdHex} signIn={signIn} {...acting} />
          ))}
          <Requests state={state} links={links} />
          <OtherProfiles state={state} links={links} />
          <Devices state={state} links={links} onOpen={setOpen} />
          {state.snapshot && state.snapshot.moves.length > 0 && <Moves {...acting} />}
          {state.keyPackageRefreshOverdue && (
            <div className="device-card" data-testid="key-package-overdue">
              <InfoCard icon="info" tone="warning">
                {t("devices.key-package-overdue")}
              </InfoCard>
            </div>
          )}
          <SyncStatusRow state={state} />
          <ListRow
            icon="sliders"
            label={t("devices.advanced")}
            chevron
            data-testid="open-devices-advanced"
            onClick={() => setAdvanced(true)}
          />
          <div className="device-footer">
            <Button icon="plus" data-testid="add-device" onClick={() => links.present({ type: "codeLink" })}>
              {t("devices.add-device")}
            </Button>
          </div>
        </>
      )}
      <RunError error={error} />
      {open !== null && <DeviceDetailSheet slotIdHex={open} onClose={() => setOpen(null)} />}
      {confirmation && (
        <ConfirmDialog
          title={t(
            confirmation.type === "reject"
              ? "devices.reject-title"
              : confirmation.type === "startFresh"
                ? "devices.start-fresh-title"
                : "devices.reset-title",
          )}
          message={t(
            confirmation.type === "reject"
              ? "devices.reject-message"
              : confirmation.type === "startFresh"
                ? "devices.start-fresh-message"
                : "devices.reset-message",
          )}
          action={{
            label: t(
              confirmation.type === "reject"
                ? "devices.not-me"
                : confirmation.type === "startFresh"
                  ? "devices.start-fresh-action"
                  : "devices.reset",
            ),
            destructive: confirmation.type !== "startFresh",
          }}
          data-testid="device-confirm"
          onClose={() => setConfirmation(null)}
          onConfirm={() => {
            if (confirmation.type === "reject") {
              const { slotIdHex } = confirmation.signIn;
              run(`signIn:${slotIdHex}`, () => links.answerSignIn(slotIdHex, "reject"));
            } else if (confirmation.type === "startFresh") run("startFresh", links.startFresh);
            else run("reset", links.resetForRepair);
          }}
        />
      )}
    </div>
  );
}

interface Part {
  state: DeviceLinksState;
  links: DeviceLinks;
}

interface Acting extends Part {
  busy: string | null;
  run: (key: string, action: () => Promise<unknown>) => void;
  onConfirm: (confirmation: Confirmation) => void;
}

function Compromise({ state, links, busy, run }: Acting) {
  const t = useT();
  const { locale } = useLanguage();
  return (
    <section className="device-card" data-testid="compromise">
      <InfoCard icon="shield" tone="warning" title={t("devices.compromise-title")}>
        <p>{t("devices.compromise-message")}</p>
        <ul className="device-compromise-items">
          {state.compromiseWarning.map((item, index) => (
            <li key={index}>{compromiseDetail(item, t, now(), locale)}</li>
          ))}
        </ul>
      </InfoCard>
      <Button
        size="standard"
        emphasis="secondary"
        disabled={busy !== null}
        data-testid="dismiss-compromise"
        onClick={() => run("compromise", links.dismissCompromiseWarning)}
      >
        {t("devices.dismiss")}
      </Button>
    </section>
  );
}

/**
 * m-devices' yellow card. MDK links only from the new device's side, so "Yes, it was me" says how and waits for its
 * request, as White Noise's "Link This Device…"; "No, it wasn't me" rejects it, which cannot remove the device.
 */
function NewSignInCard({ signIn, links, busy, onConfirm }: Acting & { signIn: UnrecognizedSignIn }) {
  const t = useT();
  const { locale } = useLanguage();
  const titleId = `new-sign-in-${signIn.slotIdHex}`;
  const client = signIn.client.trim();
  return (
    <section className="device-sign-in-card" aria-labelledby={titleId} data-testid="new-sign-in">
      <div className="device-sign-in-card-head">
        <Icon name="shield" size={22} />
        <p id={titleId} className="device-sign-in-card-title">
          {t("devices.new-sign-in-on", { date: shortDate(signIn.appearedAt, now(), locale) })}
        </p>
      </div>
      <p className="device-sign-in-card-message">
        {t("devices.new-sign-in-message")}
        {client !== "" && <span className="device-sign-in-card-client">{client}</span>}
      </p>
      <div className="device-sign-in-card-actions">
        <Button
          size="standard"
          emphasis="secondary"
          data-testid="it-was-me"
          onClick={() => links.present({ type: "addDevice" })}
        >
          {t("devices.it-was-me")}
        </Button>
        <Button
          size="standard"
          emphasis="danger"
          disabled={busy !== null}
          data-testid="it-was-not-me"
          onClick={() => onConfirm({ type: "reject", signIn })}
        >
          {t("devices.it-was-not-me")}
        </Button>
      </div>
    </section>
  );
}

function Requests({ state, links }: Part) {
  const t = useT();
  const { locale } = useLanguage();
  const pending = pendingOf(state);
  if (pending.length === 0) return null;
  return (
    <section aria-labelledby="link-requests">
      <SectionHeading id="link-requests">{t("devices.link-requests")}</SectionHeading>
      {pending.map(({ promptId, state: promptState }) => (
        <ListRow
          key={promptId}
          icon="link"
          iconTone="accent"
          label={t("devices.wants-to-link")}
          subtitle={promptSummary(promptState, t, now(), locale)}
          chevron
          data-testid="link-request"
          onClick={() => links.present({ type: "approve", promptId })}
        />
      ))}
    </section>
  );
}

function OtherProfiles({ state, links }: Part) {
  const t = useT();
  const { accounts } = useSession();
  const { commands } = useBackend();
  const { exit } = useAccountExit();
  if (state.otherRequests.length === 0) return null;
  const nameOf = (accountIdHex: string) =>
    accounts.find((account) => account.accountIdHex === accountIdHex)?.displayName ?? "";
  const activate = async (accountIdHex: string) => {
    const { accounts: items } = await unwrap(commands.listAccounts());
    const item = items.find((account) => account.accountIdHex === accountIdHex);
    return item ? exit.activate(item) : false;
  };
  return (
    <section aria-labelledby="other-profiles">
      <SectionHeading id="other-profiles">{t("devices.other-profiles")}</SectionHeading>
      {state.otherRequests.map((request) => (
        <div key={`${request.accountIdHex}:${request.promptId}`} className="device-row" data-testid="other-request">
          <span className="device-row-text">{t("devices.wants-to-link-profile", { name: nameOf(request.accountIdHex) })}</span>
          <Button
            size="compact"
            emphasis="secondary"
            data-testid="review-other"
            onClick={() => void links.reviewOtherRequest(request, activate)}
          >
            {t("devices.review")}
          </Button>
        </div>
      ))}
      <p className="device-footnote">{t("devices.review-switches")}</p>
    </section>
  );
}

/** m-devices' "Your devices": this one first, then the others, one row each. */
function Devices({ state, links, onOpen }: Part & { onOpen: (slotIdHex: string) => void }) {
  const t = useT();
  const heading = <SectionHeading id="your-devices">{t("devices.your-devices")}</SectionHeading>;
  if (state.devicesError !== null) {
    return (
      <section className="device-card" data-testid="devices-failed">
        <p role="alert">{userFacingError(state.devicesError)}</p>
        <Button size="standard" emphasis="secondary" data-testid="devices-retry" onClick={() => void links.refresh()}>
          {t("devices.try-again")}
        </Button>
      </section>
    );
  }
  if (state.devices === null) return <LoadingState />;
  if (!hasDeviceGroup(state)) {
    return (
      <section aria-labelledby="your-devices" data-testid="not-linked">
        {heading}
        <div className="device-row">
          <Icon name="smartphone" size={22} />
          <span className="device-row-text device-muted">{t("devices.not-linked")}</span>
        </div>
        {state.startedFresh && (
          <p className="device-footnote" data-testid="started-fresh">
            {t("devices.started-fresh")}
          </p>
        )}
      </section>
    );
  }
  const me = thisDevice(state);
  return (
    <section aria-labelledby="your-devices" data-testid="your-devices">
      {heading}
      {me && <DeviceRow device={me} state={state} onOpen={onOpen} />}
      {otherDevices(state).map((device) => (
        <DeviceRow key={device.slotIdHex} device={device} state={state} onOpen={onOpen} />
      ))}
    </section>
  );
}

function DeviceRow({
  device,
  state,
  onOpen,
}: {
  device: LinkedDevice;
  state: DeviceLinksState;
  onOpen: (slotIdHex: string) => void;
}) {
  const t = useT();
  const { locale } = useLanguage();
  const status = deviceStatus(device, t);
  const progress = chatProgress(device, state.snapshot?.chatProgress ?? [], t);
  return (
    <ListRow
      avatar={<Avatar name="" icon={deviceIcon(device)} tone="neutral" size={44} />}
      label={deviceName(device, t)}
      subtitle={
        <>
          <span className="device-detail">{linkedLine(device, t, now(), locale)}</span>
          {status && <span className="device-status-line">{status}</span>}
          {progress && <span className="device-detail device-progress">{progress}</span>}
        </>
      }
      chevron
      data-testid={device.isThisDevice ? "this-device" : "device-row"}
      onClick={() => onOpen(device.slotIdHex)}
    />
  );
}

/**
 * Board 7.9.4's one "Sync status" row (#424, UI spec U35), in place of the chat counts that were under Advanced: what
 * still waits, said in a line, and the page that says it chat by chat.
 */
function SyncStatusRow({ state }: { state: DeviceLinksState }) {
  const t = useT();
  const { navigation } = useApp();
  const subtitle = syncRowSubtitle(state.linkedDeviceChats, t);
  return (
    <ListRow
      icon="activity"
      label={t("devices.sync-status")}
      subtitle={subtitle ?? undefined}
      chevron
      data-testid="open-sync-status-page"
      onClick={() => navigation.select(syncStatusPageId, devicesPage)}
    />
  );
}

/** White Noise's "Link to Another Device", for the new device's side, under Advanced. */
function LinkSection({ state, links }: Part) {
  const t = useT();
  const linking = isInProgress(stepOf(state));
  return (
    <section className="device-link-section" data-testid="link-section">
      <div className="device-actions">
        <Button
          size="standard"
          emphasis="secondary"
          icon={linking ? "clock" : "link"}
          data-testid="link-this-device"
          onClick={() => links.present({ type: "linkThisDevice" })}
        >
          {t(linking ? "devices.linking-in-progress" : "devices.link-this-device")}
        </Button>
      </div>
      <p className="device-footnote">{t("devices.link-footer")}</p>
      {hasDeviceGroup(state) && !stalledOf(state) && <p className="device-footnote">{t("devices.already-linked-move")}</p>}
      {warnsBeforeMove(state) && (
        <p className="device-footnote device-warning" data-testid="finish-before-move">
          {t("devices.finish-before-move")}
        </p>
      )}
    </section>
  );
}

function Moves({ state, links, busy, run }: Acting) {
  const t = useT();
  return (
    <section aria-labelledby="moving" data-testid="moves">
      <SectionHeading id="moving">{t("devices.moving-section")}</SectionHeading>
      {state.snapshot?.moves.map((move) => (
        <div key={move.moveId}>
          <p className="device-row device-row-text">{moveTitle(move.state, t)}</p>
          {moveSiblings(move).map((sibling) => (
            <div key={sibling.slotIdHex} className="device-row" data-testid="move-sibling">
              <span className="device-row-text device-muted">{siblingMessage(sibling, t)}</span>
              <Button
                size="compact"
                emphasis="text"
                disabled={busy !== null}
                onClick={() =>
                  run(`moveSibling:${move.moveId}:${sibling.slotIdHex}`, () =>
                    links.dismissMoveSibling(move.moveId, sibling.slotIdHex),
                  )
                }
              >
                {t("devices.dismiss")}
              </Button>
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}

/** The sign-ins that are not a "Was this you?" card: earlier ones, put off, or answered on another device. */
function SignIns({ state, links, busy, run, onConfirm }: Acting) {
  const t = useT();
  const all = state.signIns ?? [];
  const signIns = all.filter((signIn) => !isNewSignIn(signIn));
  return (
    <section aria-labelledby="sign-ins" data-testid="sign-ins">
      <SectionHeading id="sign-ins">{t("devices.earlier-sign-ins")}</SectionHeading>
      {state.signInsError !== null && all.length === 0 ? (
        <p className="device-error" role="alert" data-testid="sign-ins-failed">
          <Icon name="info" size={20} />
          <span>{userFacingError(state.signInsError)}</span>
        </p>
      ) : state.signIns === null ? (
        <LoadingState />
      ) : (
        signIns.length === 0 && (
          <p className="device-footnote" data-testid="no-sign-ins">
            {t("devices.no-earlier-sign-ins")}
          </p>
        )
      )}
      {signIns.map((signIn) => (
        <SignInRow key={signIn.slotIdHex} signIn={signIn} links={links} busy={busy} run={run} onConfirm={onConfirm} />
      ))}
      <div className="device-actions device-actions-row">
        {offersStartFresh(all, hasDeviceGroup(state), state.startedFresh) && (
          <Button
            size="standard"
            emphasis="secondary"
            disabled={busy !== null}
            data-testid="start-fresh"
            onClick={() => onConfirm({ type: "startFresh" })}
          >
            {t("devices.start-fresh")}
          </Button>
        )}
        <Button
          size="standard"
          emphasis="secondary"
          icon="clock"
          loading={busy === "check"}
          disabled={busy !== null && busy !== "check"}
          data-testid="check-sign-ins"
          onClick={() => run("check", links.checkSignIns)}
        >
          {t("devices.check-now")}
        </Button>
      </div>
      <p className="device-footnote">{t("devices.sign-ins-footer")}</p>
    </section>
  );
}

type SignInAction = "link" | "notNow" | "reject" | "dismiss";

function SignInRow({
  signIn,
  links,
  busy,
  run,
  onConfirm,
}: {
  signIn: UnrecognizedSignIn;
  links: DeviceLinks;
  busy: string | null;
  run: (key: string, action: () => Promise<unknown>) => void;
  onConfirm: (confirmation: Confirmation) => void;
}) {
  const t = useT();
  const { locale } = useLanguage();
  const elsewhere = answeredElsewhere(signIn);
  const items: { id: SignInAction; label: string; danger?: boolean }[] = elsewhere
    ? [{ id: "dismiss", label: t("devices.dismiss") }]
    : [
        { id: "link", label: t("devices.link-this-device-action") },
        ...(signIn.state === "prompt" ? [{ id: "notNow" as const, label: t("devices.not-now") }] : []),
        { id: "reject", label: t("devices.not-me"), danger: true },
      ];
  const answer = (response: "notNow" | "dismiss") =>
    run(`signIn:${signIn.slotIdHex}`, () => links.answerSignIn(signIn.slotIdHex, response));
  const summary = (
    <span className="device-row-text">
      <span className="device-row-title">{signInTitle(signIn, t)}</span>
      <span className="device-detail">{signInDetail(signIn, t, now(), locale)}</span>
      {signIn.previouslyLinkedHere && <span className="device-status-line">{t("devices.previously-linked")}</span>}
    </span>
  );
  return (
    <div className="device-row" data-testid="sign-in">
      {elsewhere ? (
        summary
      ) : (
        // MDK links only from the new device's side: a press says how, and waits for its request.
        <button type="button" className="device-row-button" onClick={() => links.present({ type: "addDevice" })}>
          {summary}
        </button>
      )}
      {busy === null && (
        <Menu<SignInAction>
          label={t("devices.actions")}
          items={items}
          data-testid="sign-in-actions"
          onSelect={(id) => {
            if (id === "link") links.present({ type: "addDevice" });
            else if (id === "reject") onConfirm({ type: "reject", signIn });
            else answer(id);
          }}
        />
      )}
    </div>
  );
}
