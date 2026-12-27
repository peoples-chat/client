// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/ComposerViews.swift (ComposerPasteInterceptingTextView.paste,
// handleMediaPaste: files on the pasteboard are attached, anything else is pasted as text), whitenoise-ios/whitenoise-ios/
// Conversation/ComposerBar.swift (onPasteImage, the + and its options), ComposerAttachmentCapabilities.swift and
// whitenoise-mac/whitenoise-mac/Views/MessengerShellView.swift (the `.fileImporter` of +)
// The attachments of an open conversation, for its screen: the + button, the tray in the composer, paste, and dropping files.
import {
  type ClipboardEvent,
  type DragEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { TimelineMessageRecord } from "../../../backend/backend";
import { useBackend } from "../../../backend/context";
import { t as translate, useT } from "../../../i18n";
import { Icon, toasts } from "../../../ui";
import { dropShare, takeHandedOver } from "../../share/incoming";
import { pickMedia, releasePicked } from "../../share/pickMedia";
import { pickRecent, recentMedia } from "../../share/recentMedia";
import { useShareCapability } from "../../share/useShareCapability";
import type { ComposerAttachments } from "../composer/Composer";
import type { Composing } from "../composer/useComposer";
import { AttachButton, CameraButton, type RecentStrip } from "./AttachButton";
import { chooseFiles, releaseChosen } from "./chooseFiles";
import { type AddedFile, attachmentsOf, type AttachModel, type AttachState } from "./model";
import { type AttachmentOption, availableOptions } from "./options";
import { outgoingIdOf } from "./outgoing";
import type { PhotoCard } from "../../media/polaroid/Polaroids";
import { OutgoingAttachments, outgoingPhotos, OutgoingPolaroids } from "./OutgoingAttachments";
import { Tray } from "./Tray";

/** The options other features open; one that is not given is not offered. */
export type OptionHandlers = Partial<Record<Exclude<AttachmentOption, "camera" | "photosAndVideos" | "files">, () => void>>;

export interface AttachmentsSetup {
  composing: Composing;
  scopeId: string;
  groupIdHex: string;
  /** Whether this conversation can take media. Where it cannot, + says so. */
  mediaEnabled?: boolean;
  handlers?: OptionHandlers;
  /** A camera and a photo library; by default where the screen is touched. */
  phone?: boolean;
}

export interface Attachments {
  model: AttachModel;
  state: AttachState;
  /** For the composer's `leading`. */
  button: ReactNode;
  /** The attachments of a media message on its way (#1080), for its bubble; null for any other row. */
  part: (row: TimelineMessageRecord) => ReactNode;
  /** The same as polaroids, when it has nothing but photos. */
  photos: (row: TimelineMessageRecord, card: PhotoCard) => ReactNode;
  /** The camera of m-chat, for a phone's empty composer: the system camera. Null where there is none or media cannot be sent. */
  camera: ReactNode;
  /** For the composer's `attachments`. */
  composer: ComposerAttachments;
  /** For what files can be dropped on: the conversation's pane. */
  dropTarget: {
    onDragEnter: (event: DragEvent) => void;
    onDragOver: (event: DragEvent) => void;
    onDragLeave: (event: DragEvent) => void;
    onDrop: (event: DragEvent) => void;
  };
  /** Files are dragged over it. */
  dragging: boolean;
  /** What shows over the drop target meanwhile; put it in it. */
  dropOverlay: ReactNode;
}

function DropOverlay() {
  const t = useT();
  return (
    <div className="attach-drop" aria-hidden="true" data-testid="attach-drop">
      <Icon name="plus" size={28} />
      <span>{t("attach.add")}</span>
    </div>
  );
}

/** A phone has a camera and a photo library; a desktop has its open panel for photos and videos, and for files. */
const isPhone = () => window.matchMedia?.("(hover: none) and (pointer: coarse)").matches ?? false;

const hasFiles = (event: DragEvent) => [...event.dataTransfer.types].includes("Files");

export function useAttachments({
  composing,
  scopeId,
  groupIdHex,
  mediaEnabled = true,
  handlers = {},
  phone = isPhone(),
}: AttachmentsSetup): Attachments {
  const backend = useBackend();
  const { model: composer, state: composerState, availability } = composing;
  const { outgoing } = composing;
  const model = useMemo(
    () => attachmentsOf({ backend, scopeId, groupIdHex, composer, outgoing }),
    [backend, scopeId, groupIdHex, composer, outgoing],
  );
  const state = useSyncExternalStore(model.subscribe, model.state);
  const [dragDepth, setDragDepth] = useState(0);
  const capability = useShareCapability();
  // The app on a computer: Photos and Videos and Files open the system's open panel through the back end.
  const openPanel = !phone && capability.chooseFiles;

  const options = availableOptions({
    camera: phone,
    photoLibrary: phone || openPanel,
    gifs: handlers.gifs !== undefined,
    customEmoji: handlers.customEmoji !== undefined,
    location: handlers.location !== undefined,
    contact: handlers.contact !== undefined,
    poll: handlers.poll !== undefined,
  });
  const canSend = availability?.canSend === true;
  const accepts = mediaEnabled && availability !== null && availability.inactive === null;

  const add = (files: AddedFile[], origin: "picked" | "pasted" | "dropped") => {
    if (accepts) void model.add(files, origin);
  };

  // What another app shared and the user sent here: its text into an empty field, its files as the picker's.
  const draftRead = composerState.draft === "ready" && availability !== null;
  useEffect(() => {
    if (!draftRead) return;
    const shared = takeHandedOver(backend, groupIdHex);
    if (!shared) return;
    if (shared.text !== null && composer.state().text.trim() === "") composer.setText(shared.text);
    if (shared.files.length === 0) return;
    if (accepts) void model.add(shared.files, "picked");
    else {
      dropShare(backend, shared);
      toasts.error({ title: translate("attach.unavailable") });
    }
  }, [draftRead, backend, groupIdHex, composer, model, accepts]);

  // The phone's own picker gives files, not bytes: videos as large as any file. The Mac's says what was chosen as it closes,
  // and a tile shows for each while it copies them (#1078); meanwhile it does not open again, so one pick is one tile each.
  const picking = useRef(false);
  const pickPhotos = async () => {
    if (picking.current) return;
    picking.current = true;
    let reserved: string[] = [];
    try {
      const picked = await pickMedia(backend, await model.room(), (kinds) => {
        if (accepts && reserved.length === 0) reserved = model.reserve(kinds);
      });
      if (picked && picked.length > 0 && accepts) void model.add(picked, "picked", reserved);
      else {
        model.unreserve(reserved);
        for (const file of picked ?? []) releasePicked(backend, file);
      }
    } finally {
      picking.current = false;
    }
  };

  // m-attach's strip (#1062): a phone's newest photos and videos, read when the drawer opens; a press copies one into the app
  // and adds it as the picker's are. A computer has none.
  const loadRecent = useCallback(() => recentMedia(backend), [backend]);
  const strip: RecentStrip | undefined =
    capability.pickMedia && options.includes("photosAndVideos")
      ? {
          load: loadRecent,
          onPick: (token) =>
            void pickRecent(backend, token).then((picked) => {
              if (!picked) return;
              if (accepts) void model.add(picked, "picked");
              else for (const file of picked) releasePicked(backend, file);
            }),
        }
      : undefined;

  // The computer's open panel gives handles, not bytes: what was chosen is added like dropped files, without the web view's
  // limit.
  const choose = async (kind: "photosAndVideos" | "files") => {
    const chosen = await chooseFiles(backend, kind);
    if (chosen && chosen.length > 0) {
      if (accepts) void model.add(chosen, "picked");
      else for (const file of chosen) releaseChosen(backend, file);
    }
  };

  const button = (
    <AttachButton
      options={options}
      mediaEnabled={mediaEnabled}
      onFiles={(files) => add(files, "picked")}
      onOption={(option) => handlers[option as keyof OptionHandlers]?.()}
      onPickPhotos={capability.pickMedia ? () => void pickPhotos() : undefined}
      onChooseFiles={openPanel ? (kind) => void choose(kind) : undefined}
      recent={strip}
    />
  );

  const tray = (
    <Tray
      attachments={composerState.attachments}
      state={state}
      model={model}
      scopeId={scopeId}
      revision={composer.revision}
    />
  );

  return {
    model,
    state,
    button,
    part(row) {
      const id = outgoingIdOf(row.messageIdHex);
      const item = id === null ? undefined : outgoing.list(groupIdHex).find((one) => one.id === id);
      return item ? <OutgoingAttachments outgoing={item} scopeId={scopeId} /> : null;
    },
    photos(row, card) {
      const id = outgoingIdOf(row.messageIdHex);
      const item = id === null ? undefined : outgoing.list(groupIdHex).find((one) => one.id === id);
      return item && outgoingPhotos(item) ? <OutgoingPolaroids outgoing={item} scopeId={scopeId} card={card} /> : null;
    },
    camera: accepts && options.includes("camera") ? <CameraButton onFiles={(files) => add(files, "picked")} /> : null,
    composer: {
      tray,
      count: composerState.attachments.length,
      ready: state.staging.length === 0,
      send: (onSent) => model.send(canSend, onSent),
      onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
        const files = [...(event.clipboardData?.files ?? [])];
        // Text is pasted as text.
        if (files.length === 0 || !accepts) return;
        event.preventDefault();
        add(files, "pasted");
      },
    },
    dropTarget: {
      onDragEnter(event) {
        if (!accepts || !hasFiles(event)) return;
        event.preventDefault();
        setDragDepth((depth) => depth + 1);
      },
      onDragOver(event) {
        if (!accepts || !hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      },
      onDragLeave(event) {
        if (!hasFiles(event)) return;
        setDragDepth((depth) => Math.max(0, depth - 1));
      },
      onDrop(event) {
        setDragDepth(0);
        if (!accepts || !hasFiles(event)) return;
        event.preventDefault();
        add([...event.dataTransfer.files], "dropped");
      },
    },
    dragging: dragDepth > 0,
    dropOverlay: dragDepth > 0 ? <DropOverlay /> : null,
  };
}
