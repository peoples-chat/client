// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ShareAndConnectView.swift (the Connect side),
// Profile/QRScannerUnavailableView.swift, and the target of whitenoise-android's ui/qr/QrScannerChrome.kt. The Scan tab
// of "Add someone who is here"
// Scans somebody's code, and shows their profile over the camera, or opens the chat an invite leads to. Closing the
// profile goes on scanning.
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigation } from "../../../app/context";
import { useBackend } from "../../../backend/context";
import { useBackendEvent } from "../../../backend/hooks";
import { useT } from "../../../i18n";
import { Button, EmptyState, Icon, LoadingState } from "../../../ui";
import { ProfileSheet } from "../../profile/ProfileSheet";
import { useOpenPerson } from "../../people/joinInvite";
import { type PersonLink, personOf } from "../links";
import "../lock.css";
import { CameraError, type CameraFailure, closeCamera, failureMessage, openCamera, recoveryOf, watchCamera } from "./camera";
import { readFrames } from "./frames";
import { createReader } from "./reader";

/**
 * Runs `onLeft` once what was scanned led to a chat, or elsewhere: what the scanner is in is not to stay over it.
 */
export function useLeaveOnChat(onLeft: () => void) {
  const { items, section, pendingChat } = useNavigation();
  const place = `${section}/${items.chats}/${pendingChat?.groupIdHex ?? ""}`;
  const [openedAt] = useState(place);
  const left = useRef(onLeft);
  useEffect(() => {
    left.current = onLeft;
  });
  useEffect(() => {
    if (place !== openedAt) left.current();
  }, [place, openedAt]);
}

/**
 * The camera, and the profile of whom it read over it. A code with an invite starts the chat instead, and opens it: what
 * the scanner is in then leaves (docs/invite-protocol.md, section 5).
 */
export function ProfileScanner() {
  const t = useT();
  const [profile, setProfile] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const person = useOpenPerson(setProfile);
  const { commands } = useBackend();
  // The core reads a code. The camera sees the same one many times: it is asked about once.
  const read = useRef<{ payload: string; person: Promise<PersonLink | null> } | null>(null);
  const personIn = (payload: string) => {
    if (read.current?.payload !== payload) {
      read.current = { payload, person: commands.resolveLink(payload).then(personOf, () => null) };
    }
    return read.current.person;
  };
  const scan = (payload: string) => {
    setJoining(true);
    void personIn(payload)
      .then((link) => link && person.open(link))
      .finally(() => setJoining(false));
  };
  return (
    <>
      <CodeScanner
        paused={profile !== null || joining}
        validate={async (payload) => (await personIn(payload)) !== null}
        onScan={scan}
        hint={t("lock.scan-hint")}
        invalidHint={t("lock.not-a-profile")}
      />
      {profile !== null && <ProfileSheet npub={profile} onClose={() => setProfile(null)} />}
    </>
  );
}

export interface CodeScannerProps {
  /** While something that was scanned is shown. */
  paused?: boolean;
  /** Whether a code is one this scanner is for. One that the core reads answers later. */
  validate: (payload: string) => boolean | Promise<boolean>;
  /** A code that `validate` took. */
  onScan: (payload: string) => void;
  hint: string;
  /** Shown while another code is in front of the camera. */
  invalidHint: string;
}

/** The camera and what it reads, or why there is none: the inside of a scanner's sheet. */
export function CodeScanner(props: CodeScannerProps) {
  const [failure, setFailure] = useState<CameraFailure | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Not while a system alert or the app switcher is over the app.
  const [active, setActive] = useState(true);
  useBackendEvent("scenePhaseChanged", ({ change }) => {
    setActive(change.phase === "active");
    // The camera can have been allowed in the system's settings meanwhile.
    if (change.phase === "active") setFailure(null);
  });
  if (failure) {
    return (
      <Unavailable
        failure={failure}
        onRetry={() => {
          setFailure(null);
          setAttempt((count) => count + 1);
        }}
      />
    );
  }
  return active ? <Camera key={attempt} {...props} onFailure={setFailure} /> : <div className="scanner" />;
}

function Camera({
  paused = false,
  validate,
  onScan,
  hint,
  invalidHint,
  onFailure,
}: CodeScannerProps & { onFailure: (failure: CameraFailure) => void }) {
  const t = useT();
  const { commands } = useBackend();
  const video = useRef<HTMLVideoElement>(null);
  const [started, setStarted] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const latest = useRef({ validate, onScan, onFailure });
  useEffect(() => {
    latest.current = { validate, onScan, onFailure };
  });
  // What `validate` said of the codes in the frame that is being read.
  const valid = useRef<ReadonlyMap<string, boolean>>(new Map());
  const [reader] = useState(() =>
    createReader({
      validate: (payload) => valid.current.get(payload) === true,
      onScan: (payload) => {
        setInvalid(false);
        latest.current.onScan(payload);
      },
      onInvalid: () => setInvalid(true),
      onInvalidCleared: () => setInvalid(false),
    }),
  );
  useEffect(() => reader.setEnabled(!paused, performance.now()), [reader, paused]);

  useEffect(() => {
    let current = true;
    let stop = () => {};
    const start = async () => {
      const stream = await openCamera({ access: () => commands.cameraAccess() });
      // Closed before the camera came: it must not stay on.
      if (!current || !video.current) {
        closeCamera(stream);
        return;
      }
      const element = video.current;
      const stopWatching = watchCamera(stream, () => latest.current.onFailure("interrupted"));
      stop = () => {
        stopWatching();
        closeCamera(stream);
        element.srcObject = null;
      };
      element.srcObject = stream;
      await element.play();
      if (!current) return;
      setStarted(true);
      let asking = false;
      const stopReading = readFrames(element, (payloads) => {
        // A frame that comes while the last one's codes are asked about is left out: there are five a second.
        if (asking) return;
        const answers = payloads.map((payload) => latest.current.validate(payload));
        const receive = (said: boolean[]) => {
          if (!current) return;
          valid.current = new Map(payloads.map((payload, index) => [payload, said[index] === true]));
          reader.receiveFrame(payloads, performance.now());
        };
        if (answers.every((answer) => typeof answer === "boolean")) return receive(answers);
        asking = true;
        // Without an answer the frame says nothing about what is in front of the camera.
        void Promise.all(answers)
          .then(receive, () => {})
          .finally(() => {
            asking = false;
          });
      });
      const release = stop;
      stop = () => {
        stopReading();
        release();
      };
    };
    start().catch((error: unknown) => {
      if (current) latest.current.onFailure(error instanceof CameraError ? error.failure : "configurationFailed");
    });
    return () => {
      current = false;
      stop();
    };
  }, [commands, reader]);

  return (
    <div className="scanner" data-testid="scanner-camera">
      <video ref={video} muted playsInline aria-hidden="true" hidden={!started} />
      {started ? (
        <>
          <svg className="scanner-target" aria-hidden="true" viewBox="0 0 280 280" fill="none" stroke="#ffffff" strokeWidth="3" strokeLinecap="round">
            <path d="M4 62V28A24 24 0 0 1 28 4H62M218 4h34a24 24 0 0 1 24 24v34M276 218v34a24 24 0 0 1-24 24h-34M62 276H28a24 24 0 0 1-24-24v-34" />
          </svg>
          <div className="scanner-hint" role="status" data-testid="scanner-hint">
            <Icon name="qr-code" size={20} />
            <span>{invalid ? invalidHint : hint}</span>
          </div>
        </>
      ) : (
        <LoadingState label={t("lock.preparing")} />
      )}
    </div>
  );
}

function Unavailable({ failure, onRetry }: { failure: CameraFailure; onRetry: () => void }) {
  const t = useT();
  const { commands } = useBackend();
  const [settingsFailed, setSettingsFailed] = useState(false);
  const openSettings = useCallback(() => {
    setSettingsFailed(false);
    commands.openAppSettings().then(
      (opened) => setSettingsFailed(!opened),
      () => setSettingsFailed(true),
    );
  }, [commands]);
  const recovery = recoveryOf[failure];
  return (
    <div className="scanner-state" role="alert" data-testid={`scanner-${failure}`}>
      <EmptyState
        icon="qr-code"
        title={t("lock.unavailable")}
        action={
          recovery !== "none" && (
            <Button size="compact" data-testid="scanner-recover" onClick={recovery === "settings" ? openSettings : onRetry}>
              {t(recovery === "settings" ? "lock.open-settings" : "lock.try-again")}
            </Button>
          )
        }
      >
        {t(failureMessage[failure])}
      </EmptyState>
      {settingsFailed && <p className="scanner-feedback">{t("lock.settings-failed")}</p>}
    </div>
  );
}
