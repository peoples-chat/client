// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageBubble.swift (MessageDocumentAttachmentView) and
// MessageDocumentPreview.swift (DocumentSharePresentation.openDocument, MessageDocumentPreviewSheet)
// A file in a bubble, and what is in it when the app can read it.
import { useEffect, useRef, useState } from "react";
import { type AttachmentPlace, type AttachmentSource, tapDemand } from "../../backend/attachments";
import type { Backend, DocumentContent, DocumentFormat, SharedContact } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { saveExternal } from "../../backend/external";
import { reportShare, shareAttachment } from "../share/shareOut";
import { useShareCapability } from "../share/useShareCapability";
import { useLanguage, useT } from "../../i18n";
import { Button, Icon, Sheet, Spinner, toasts } from "../../ui";
import { documentFormat } from "./documents";
import type { MediaPlace } from "./MediaAttachments";
import { fileDetail, type MediaItem } from "./rules";
import { useAttachment, useVisible } from "./useAttachment";

/** What is in a file, as the core read it. Null also when it could not be asked. */
async function readDocument(
  { commands }: Backend,
  { scopeId, groupIdHex, target }: AttachmentPlace,
  { reference }: AttachmentSource,
  format: DocumentFormat,
): Promise<DocumentContent | null> {
  try {
    return await unwrap(commands.documentPreview(scopeId, groupIdHex, target, reference, format));
  } catch {
    return null;
  }
}

export function DocumentRow({ item, place, extent }: { item: MediaItem; place: MediaPlace; extent: number }) {
  const t = useT();
  const { locale } = useLanguage();
  const [visible, ref] = useVisible();
  const [contactName, setContactName] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [preview, setPreview] = useState<{ content: DocumentContent; source: AttachmentSource } | null>(null);
  const { scopeId, groupIdHex, intent } = place;
  const { source, failed, load } = useAttachment({
    scopeId,
    groupIdHex,
    target: item.target,
    mediaType: item.reference.mediaType,
    id: item.id,
    visible,
  });
  const format = documentFormat(item);
  const backend = useBackend();
  const { target } = item;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A contact's row has the person's name once the file is here.
  useEffect(() => {
    if (format !== "contact" || !source || !target) return;
    let current = true;
    void readDocument(backend, { scopeId, groupIdHex, target }, source, "contact").then((content) => {
      if (current && content?.format === "contact") setContactName(content.contact.name);
    });
    return () => {
      current = false;
    };
    // The target is the item's, and the source is of that target.
  }, [backend, scopeId, groupIdHex, item.id, format, source]);

  const save = (from: AttachmentSource) => saveMedia(from, item, t);
  // Where there is a share sheet, a file goes to it, as White Noise iOS hands a document that it cannot show to it.
  const capability = useShareCapability();
  const [sharing, setSharing] = useState(false);
  const share = async () => {
    if (!item.target || sharing) return;
    setSharing(true);
    try {
      reportShare(await shareAttachment(backend, { scopeId, groupIdHex, target: item.target }));
    } finally {
      if (mounted.current) setSharing(false);
    }
  };

  const open = async () => {
    if (opening) return;
    intent.current += 1;
    const pressed = intent.current;
    const isCurrent = () => mounted.current && intent.current === pressed;
    setOpening(true);
    try {
      const got = await load(tapDemand(failed));
      if (!got || !isCurrent()) return;
      // What cannot be read here can still be saved.
      const content = format && target ? await readDocument(backend, { scopeId, groupIdHex, target }, got, format) : null;
      if (!isCurrent()) return;
      if (content) setPreview({ content, source: got });
      else if (capability.share) await share();
      else save(got);
    } finally {
      if (mounted.current) setOpening(false);
    }
  };

  const name = contactName ?? item.name ?? t("media.attachment");
  const detail = fileDetail(item, source?.byteCount ?? null, locale);
  return (
    <>
      <button
        ref={ref}
        type="button"
        className="media-file"
        style={{ width: extent }}
        aria-label={[t("media.open-attachment"), name, detail, failed ? t("media.unreadable") : null].filter(Boolean).join(", ")}
        aria-busy={opening || undefined}
        disabled={item.target === null}
        data-state={failed ? "failed" : source ? "ready" : "waiting"}
        data-testid="media-file"
        onClick={() => void open()}
      >
        <span className="media-file-icon">
          <Icon name={format === "contact" ? "user" : item.kind === "audio" ? "mic" : "file"} size={22} />
        </span>
        <span className="media-file-text">
          <span className="media-file-name">{name}</span>
          <span className="media-file-detail">{detail}</span>
        </span>
        {opening ? <Spinner size={18} /> : <Icon name={failed ? "info" : "chevron-right"} size={18} />}
      </button>
      {preview && (
        <Sheet title={item.name ?? t("media.attachment")} onClose={() => setPreview(null)} data-testid="document">
          <div className="media-document" tabIndex={0} role="group" aria-label={name}>
            {preview.content.format === "text" ? (
              <p className="media-document-text">{preview.content.text}</p>
            ) : (
              <ContactCard contact={preview.content.contact} />
            )}
          </div>
          <div className="media-document-foot">
            {capability.share ? (
              <Button
                size="standard"
                emphasis="secondary"
                icon="share"
                loading={sharing}
                data-testid="document-share"
                onClick={() => void share()}
              >
                {t("share.share")}
              </Button>
            ) : (
              <Button size="standard" emphasis="secondary" icon="download" data-testid="document-save" onClick={() => save(preview.source)}>
                {t("media.save")}
              </Button>
            )}
            <Button size="standard" data-testid="document-done" onClick={() => setPreview(null)}>
              {t("media.done")}
            </Button>
          </div>
        </Sheet>
      )}
    </>
  );
}

function ContactCard({ contact: { name, emails, phones } }: { contact: SharedContact }) {
  return (
    <ul className="media-contact">
      {name && <li className="media-contact-name">{name}</li>}
      {emails.map((email, index) => (
        <li key={`e${index}`}>
          <Icon name="message" size={20} />
          {email}
        </li>
      ))}
      {phones.map((phone, index) => (
        <li key={`p${index}`}>
          <Icon name="phone" size={20} />
          {phone}
        </li>
      ))}
    </ul>
  );
}

/** Where the user keeps their files, or they are told that it could not be. A computer says where it went. */
export async function saveMedia({ url }: AttachmentSource, item: MediaItem, t: ReturnType<typeof useT>): Promise<boolean> {
  const name = item.name ?? t("media.attachment");
  const result = await saveExternal(url, name, {
    mediaType: item.reference.mediaType,
    folderTitle: t("desktop.save-folder-change"),
  });
  if (result.saved && result.fileName !== null) toasts.success({ title: t("desktop.saved", { name: result.fileName }) });
  if (!result.saved && !result.cancelled) toasts.error({ title: t("media.save-failed") });
  return result.saved;
}
