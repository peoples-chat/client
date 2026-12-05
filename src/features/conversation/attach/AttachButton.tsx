// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ComposerBar.swift (attachmentButton,
// selectAttachmentOption, ComposerAttachmentUnavailableTooltip) and whitenoise-mac/whitenoise-mac/Views/ComposerAttachmentMenu.swift
// The composer's +: a drawer of options on a phone, as the redrawn m-attach and m-attach-more draw it (one row of four, the rest
// behind More), and a menu on a desktop, as the Mac has, in the same order. Where media
// cannot be sent it says so instead. Photos and Videos opens the phone's picker, Photos and Videos and Files the computer's
// open panel in the app; elsewhere they open the web view's file field.
import { type ChangeEvent, useEffect, useRef, useState } from "react";
import { useT } from "../../../i18n";
import { useLayout } from "../../../shell/layout";
import { Icon, IconButton, type IconName, Menu, Sheet } from "../../../ui";
import "./attach.css";
import { type AttachmentOption, attachButtonBehaviour, drawer, optionIcon, optionTitle, pickerAccept } from "./options";

export interface AttachButtonProps {
  /** In the order they are offered. */
  options: readonly AttachmentOption[];
  /** The conversation can take media (iOS `mediaEnabled`). */
  mediaEnabled: boolean;
  /** A voice note owns the composer until it is sent or removed. */
  hasVoiceDraft?: boolean;
  /** The files picked with the files, photos or camera option. */
  onFiles: (files: File[]) => void;
  /** The options other features open. */
  onOption: (option: AttachmentOption) => void;
  /** The phone's own photo picker, in place of the web view's, where there is one. */
  onPickPhotos?: () => void;
  /** The computer's open panel for Photos and Videos and Files, in place of the web view's file field, where there is one. */
  onChooseFiles?: (kind: "photosAndVideos" | "files") => void;
}

type Picker = keyof typeof pickerAccept;
const pickers: readonly Picker[] = ["files", "photosAndVideos", "camera"];
const isPicker = (option: AttachmentOption): option is Picker => (pickers as readonly string[]).includes(option);

/**
 * The camera beside a phone's empty field, as m-chat draws it: the attach sheet's Camera in one press. The web view's file field
 * with `capture` opens the system camera, as the sheet's option does.
 */
export function CameraButton({ onFiles }: { onFiles: (files: File[]) => void }) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept={pickerAccept.camera}
        capture="environment"
        hidden
        tabIndex={-1}
        aria-hidden="true"
        data-testid="composer-camera-input"
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          // The same photo can be taken again.
          event.target.value = "";
          if (files.length > 0) onFiles(files);
        }}
      />
      <IconButton icon="camera" label={t("attach.take-photo")} data-testid="composer-camera" onClick={() => input.current?.click()} />
    </>
  );
}

/** One of the drawer's round buttons with its name under it. */
function OptionButton({
  id,
  icon,
  label,
  autofocus = false,
  onClick,
}: {
  id: string;
  icon: IconName;
  label: string;
  autofocus?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="attach-option"
      data-autofocus={autofocus || undefined}
      data-testid={`attach-option-${id}`}
      onClick={onClick}
    >
      <span className="attach-option-icon">
        <Icon name={icon} size={26} />
      </span>
      <span>{label}</span>
    </button>
  );
}

export function AttachButton({
  options,
  mediaEnabled,
  hasVoiceDraft = false,
  onFiles,
  onOption,
  onPickPhotos,
  onChooseFiles,
}: AttachButtonProps) {
  const t = useT();
  const { columns } = useLayout();
  // The drawer, and on it the main row or More's page.
  const [sheet, setSheet] = useState<"closed" | "options" | "more">("closed");
  const sheetBody = useRef<HTMLDivElement>(null);
  const { row, more } = drawer(options);
  const [unavailable, setUnavailable] = useState(false);
  const inputs = useRef<Partial<Record<Picker, HTMLInputElement | null>>>({});
  const behaviour = attachButtonBehaviour({ mediaEnabled, hasVoiceDraft });

  // The note goes with the next press anywhere, or Escape.
  useEffect(() => {
    if (!unavailable) return;
    const hide = () => setUnavailable(false);
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && hide();
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [unavailable]);
  useEffect(() => {
    if (!mediaEnabled) return;
    setUnavailable(false);
  }, [mediaEnabled]);

  // A page of the drawer starts with its first option in focus; back from More, with More.
  const firstPage = useRef(true);
  useEffect(() => {
    if (sheet === "closed") {
      firstPage.current = true;
      return;
    }
    if (firstPage.current) {
      firstPage.current = false;
      return;
    }
    const target = sheet === "more" ? "button" : '[data-testid="attach-option-more"]';
    sheetBody.current?.querySelector<HTMLElement>(target)?.focus();
  }, [sheet]);

  const choose = (option: AttachmentOption) => {
    setSheet("closed");
    // The system's picker needs the press itself, so it opens now; what other features open comes once the sheet is gone.
    if (option === "photosAndVideos" && onPickPhotos) onPickPhotos();
    else if ((option === "photosAndVideos" || option === "files") && onChooseFiles) onChooseFiles(option);
    else if (isPicker(option)) inputs.current[option]?.click();
    else onOption(option);
  };

  const picked = (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    // The same file can be picked again.
    event.target.value = "";
    if (files.length > 0) onFiles(files);
  };

  const fileInputs = pickers
    .filter((picker) => options.includes(picker))
    .map((picker) => (
      <input
        key={picker}
        ref={(element) => {
          inputs.current[picker] = element;
        }}
        type="file"
        multiple={picker !== "camera"}
        accept={pickerAccept[picker]}
        capture={picker === "camera" ? "environment" : undefined}
        hidden
        tabIndex={-1}
        aria-hidden="true"
        data-testid={`attach-input-${picker}`}
        onChange={picked}
      />
    ));

  if (behaviour === "showUnavailable") {
    return (
      <span className="attach-anchor">
        <span className="attach-unavailable-button">
          <IconButton icon="plus" label={t("attach.add")} data-testid="attach-button" onClick={() => setUnavailable(true)} />
        </span>
        <span className="attach-unavailable" role="status" data-testid="attach-unavailable">
          {unavailable ? t("attach.unavailable") : ""}
        </span>
      </span>
    );
  }

  const items = options.map((option) => ({ id: option, label: t(optionTitle[option]), icon: optionIcon[option] }));
  return (
    <span className="attach-anchor">
      {fileInputs}
      {columns === 2 ? (
        behaviour === "disabled" ? (
          <IconButton icon="plus" label={t("attach.add")} disabled data-testid="attach-button" />
        ) : (
          <Menu label={t("attach.add")} icon="plus" items={items} onSelect={choose} data-testid="attach-button" />
        )
      ) : (
        <IconButton
          icon="plus"
          label={t("attach.add")}
          popup="dialog"
          expanded={sheet !== "closed"}
          disabled={behaviour === "disabled"}
          data-testid="attach-button"
          onClick={() => setSheet("options")}
        />
      )}
      {sheet !== "closed" && (
        <Sheet
          // m-attach-more: More's page has Back, not Close.
          title={sheet === "more" ? t("attach.more") : t("attach.add")}
          onBack={sheet === "more" ? () => setSheet("options") : undefined}
          closable={sheet !== "more"}
          onClose={() => setSheet("closed")}
          data-testid="attach-sheet"
        >
          <div ref={sheetBody} className="attach-options" data-page={sheet}>
            {(sheet === "more" ? more : row).map((option, index) => (
              <OptionButton
                key={option}
                id={option}
                icon={optionIcon[option]}
                label={t(optionTitle[option])}
                autofocus={index === 0}
                onClick={() => choose(option)}
              />
            ))}
            {sheet === "options" && more.length > 0 && (
              <OptionButton id="more" icon="more" label={t("attach.more")} onClick={() => setSheet("more")} />
            )}
          </div>
        </Sheet>
      )}
    </span>
  );
}
