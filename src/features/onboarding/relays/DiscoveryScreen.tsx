// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupDiscoverySheet.swift
// Looking for the user's settings on a relay they name. It publishes nothing.
import { useState } from "react";
import { useBackend } from "../../../backend/context";
import { type MessageKey, useT } from "../../../i18n";
import { Button, TextField } from "../../../ui";
import { failureText } from "../setup/presentation";
import { Callout, StepLayout, type StepProps } from "../setup/StepLayout";
import type { ChildFailure, RelayStep } from "./plan";

export function DiscoveryScreen({
  setup,
  state,
  step,
  onFailure,
  onStarted,
  onClose,
}: Pick<StepProps, "setup" | "state"> & {
  step: RelayStep;
  onFailure: (failure: ChildFailure["failure"]) => void;
  onStarted: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const { commands } = useBackend();
  const [relay, setRelay] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [failure, setFailure] = useState<MessageKey | null>(null);
  const busy = state.running !== null;
  const empty = relay.trim() === "";

  const search = async () => {
    if (busy || empty || !state.connected) return;
    const entered = await commands.enteredRelay(relay);
    if (entered === null) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    onStarted();
    if (await setup.send({ type: "search", relays: [entered.address] })) {
      onClose();
      return;
    }
    const failed = setup.state().failure ?? "updatesStopped";
    const of = failed === "operation" ? "discovery" : failed;
    setFailure(of === "discovery" ? "onboarding.setup-not-found" : failureText[of]);
    onFailure(of);
  };

  const inbox = step === "inboxRelays";
  const title: MessageKey = inbox ? "relaySetup.find-your-settings" : "relaySetup.find-relay-settings";
  const shown = busy ? null : failure;
  const explanation: MessageKey = inbox ? "relaySetup.search-inbox-text" : "relaySetup.search-relays-text";
  return (
    <StepLayout
      setup={setup}
      state={state}
      onBack={onClose}
      title={title}
      testId="relay-discovery"
      actions={
        <Button
          data-testid="search-relay"
          loading={busy}
          disabled={!busy && (!state.connected || empty)}
          onClick={() => void search()}
        >
          {t(failure ? "onboarding.try-again" : "relaySetup.search-relay")}
        </Button>
      }
    >
      <Callout
        title={busy ? title : shown ? "onboarding.relays-not-found" : "relaySetup.search-title"}
        icon="search"
        failed={shown !== null}
        working={busy}
        lines={[{ text: busy ? "onboarding.searching" : (shown ?? explanation) }]}
        more={[{ text: "relaySetup.search-publishes-nothing" }]}
      />
      <TextField
        label={t("relaySetup.relay-url")}
        placeholder="wss://relay.example.com"
        value={relay}
        onChange={(next) => {
          setRelay(next);
          setInvalid(false);
          setFailure(null);
        }}
        error={invalid ? t("relaySetup.url-invalid") : undefined}
        disabled={busy}
        enterKeyHint="go"
        onSubmit={() => void search()}
        data-testid="discovery-url"
      />
    </StepLayout>
  );
}
