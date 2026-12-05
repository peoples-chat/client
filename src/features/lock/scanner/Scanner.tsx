// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ShareAndConnectView.swift (the Connect side),
// Profile/QRScannerUnavailableView.swift, and the target of whitenoise-android's ui/qr/QrScannerChrome.kt. A sheet of the
// design's
// Scans somebody's code, and shows their profile over the camera. Closing it goes on scanning.
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useNavigation } from "../../../app/context";
import { useBackend } from "../../../backend/context";
import { useBackendEvent } from "../../../backend/hooks";
import { useT } from "../../../i18n";
import { Button, EmptyState, Icon, LoadingState, Sheet } from "../../../ui";
import { ProfileSheet } from "../../profile/ProfileSheet";
import { scannedProfile } from "../links";
import "../lock.css";
import { usePhoneSystem } from "../phoneSystem";
import { CameraError, type CameraFailure, closeCamera, failureMessage, openCamera, recoveryOf, watchCamera } from "./camera";
import { readFrames } from "./frames";
import { createReader } from "./reader";

/**
 * Opens the scanner; `null` where there is none: a computer shows its own code instead. `onLeft` runs when what was scanned
 * led to a chat: what the scanner was opened from is not to stay over it.
 */
export function useScanner(onLeft?: () => void): { open: () => void; scanner: ReactNode } | null {
  const system = usePhoneSystem();
  const [scanning, setScanning] = useState(false);
  const close = useCallback(() => setScanning(false), []);
  const leave = () => {
    close();
    onLeft?.();
  };
  if (!system) return null;
  return {
    open: () => setScanning(true),
    scanner: scanning && <ScannerSheet onClose={close} onLeft={leave} />,
  };
}

/** Beside the own code: the other side of it. */
export function ScanButton({ onLeft }: { onLeft?: () => void }) {
  const t = useT();
  const scanner = useScanner(onLeft);
  if (!scanner) return null;
  return (
    <>
      <Button icon="camera" emphasis="secondary" data-testid="scan-code" onClick={scanner.open}>
        {t("lock.scan")}
      </Button>
      {scanner.scanner}
    </>
  );
}

export function ScannerSheet({ onClose, onLeft }: { onClose: () => void; onLeft: () => void }) {
  const t = useT();
  const { items, section, pendingChat } = useNavigation();
  const [profile, setProfile] = useState<string | null>(null);

  // The profile led to a chat.
  const place = `${section}/${items.chats}/${pendingChat?.groupIdHex ?? ""}`;
  const [openedAt] = useState(place);
  const left = useRef(onLeft);
  useEffect(() => {
    left.current = onLeft;
  });
  useEffect(() => {
    if (place !== openedAt) left.current();
  }, [place, openedAt]);

  return (
    <Sheet title={t("lock.scan")} onClose={onClose} data-testid="scanner">
      <CodeScanner
        paused={profile !== null}
        validate={(payload) => scannedProfile(payload) !== null}
        onScan={(payload) => setProfile(scannedProfile(payload))}
        hint={t("lock.scan-hint")}
        invalidHint={t("lock.not-a-profile")}
      />
      {profile !== null && <ProfileSheet npub={profile} onClose={() => setProfile(null)} />}
    </Sheet>
  );
}

export interface CodeScannerProps {
  /** While something that was scanned is shown. */
  paused?: boolean;
  /** Whether a code is one this scanner is for. */
  validate: (payload: string) => boolean;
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
  const [reader] = useState(() =>
    createReader({
      validate: (payload) => latest.current.validate(payload),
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
      const stopReading = readFrames(element, (payloads) => reader.receiveFrame(payloads, performance.now()));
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
