// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageDocumentPreview.swift
// (DocumentPreviewFormat, SharedContactPreview, MessageDocumentPreview.parse). Not PDF: the web view has no reader for it
// that the app may use.
//! What is in a text file or a contact somebody sent, made safe to show. The page shows what this reads, and reads no
//! file itself.

use pc_media::kinds::{canonical_media_type, safe_file_extension};
use pc_rules::{shown_text::text_run, text::compact_single_line};
use serde::{Deserialize, Serialize};
use specta::Type;

/// What a file is read as.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DocumentFormat {
    Text,
    /// A vCard.
    Contact,
}

impl DocumentFormat {
    /// How an attachment is read here, by its type; by its name when the type says nothing (`.txt`, `.vcf`). None: it is
    /// not read here.
    pub fn of(media_type: &str, file_name: &str) -> Option<Self> {
        let mut canonical = canonical_media_type(media_type);
        if canonical.is_empty() || canonical == "application/octet-stream" {
            match safe_file_extension(Some(file_name)).as_deref() {
                Some("txt") => canonical = "text/plain".to_owned(),
                Some("vcf") => canonical = "text/vcard".to_owned(),
                _ => {}
            }
        }
        match canonical.as_str() {
            "text/plain" => Some(Self::Text),
            "text/vcard" | "text/x-vcard" => Some(Self::Contact),
            _ => None,
        }
    }

    /// A longer one is not read here.
    pub fn max_bytes(self) -> usize {
        match self {
            Self::Text => 64 * 1024,
            Self::Contact => 256 * 1024,
        }
    }
}

/// One person of a vCard.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SharedContact {
    pub name: Option<String>,
    pub emails: Vec<String>,
    pub phones: Vec<String>,
}

/// What is in a file.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "format", rename_all = "camelCase")]
pub enum DocumentContent {
    Text { text: String },
    Contact { contact: SharedContact },
}
crate::ipc::redact!(DocumentContent);

/// None: it is not what it says it is, or there is nothing in it.
pub fn read_document(bytes: &[u8], format: DocumentFormat) -> Option<DocumentContent> {
    if bytes.len() > format.max_bytes() {
        return None;
    }
    let decoded = std::str::from_utf8(bytes).ok()?;
    let decoded = decoded.strip_prefix('\u{feff}').unwrap_or(decoded);
    match format {
        DocumentFormat::Text => {
            let text = text_run(decoded);
            (!text.is_empty()).then_some(DocumentContent::Text { text })
        }
        DocumentFormat::Contact => {
            read_contact(decoded).map(|contact| DocumentContent::Contact { contact })
        }
    }
}

/// `\n` is a space on one line, and every other escaped character is itself.
fn unescaped(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut letters = value.chars();
    while let Some(letter) = letters.next() {
        match (letter, letters.clone().next()) {
            ('\\', Some(next)) => {
                letters.next();
                out.push(if matches!(next, 'n' | 'N') { ' ' } else { next });
            }
            _ => out.push(letter),
        }
    }
    out
}

/// Whether a line is this one, in any case, with nothing but white space after it.
fn is_line(line: &str, wanted: &str) -> bool {
    line.trim_end().eq_ignore_ascii_case(wanted)
}

/// One person.
fn read_contact(text: &str) -> Option<SharedContact> {
    // A line that begins with a space or a tab goes on from the one before.
    let unfolded = text
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace("\n ", "")
        .replace("\n\t", "");
    let lines: Vec<&str> = unfolded.split('\n').collect();
    let cards = lines
        .iter()
        .filter(|line| is_line(line, "BEGIN:VCARD"))
        .count();
    if cards != 1 || !lines.iter().any(|line| is_line(line, "END:VCARD")) {
        return None;
    }
    let values = |property: &str, max: usize| -> Vec<String> {
        lines
            .iter()
            .filter_map(|line| {
                let (name, value) = line.split_once(':')?;
                // Without its parameters and its group: `item1.EMAIL;TYPE=INTERNET`.
                let name = name.split(';').next()?.rsplit('.').next()?;
                name.eq_ignore_ascii_case(property)
                    .then(|| compact_single_line(Some(&unescaped(value)), max))
                    .flatten()
            })
            .collect()
    };
    let structured = values("N", 256).into_iter().next().unwrap_or_default();
    let mut parts = structured.split(';');
    let (family, given) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    let given_first = [given, family]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let organisation = values("ORG", 256).into_iter().next();
    let organisation = organisation
        .as_deref()
        .and_then(|all| all.split(';').next());
    let name = values("FN", 128)
        .into_iter()
        .next()
        .or_else(|| compact_single_line(Some(&given_first), 128))
        .or_else(|| compact_single_line(organisation, 128));
    let contact = SharedContact {
        name,
        emails: values("EMAIL", 320),
        phones: values("TEL", 64),
    };
    let something =
        contact.name.is_some() || !contact.emails.is_empty() || !contact.phones.is_empty();
    something.then_some(contact)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(bytes: &[u8]) -> Option<String> {
        match read_document(bytes, DocumentFormat::Text)? {
            DocumentContent::Text { text } => Some(text),
            DocumentContent::Contact { .. } => panic!("a text"),
        }
    }

    fn contact(card: &str) -> Option<SharedContact> {
        match read_document(card.as_bytes(), DocumentFormat::Contact)? {
            DocumentContent::Contact { contact } => Some(contact),
            DocumentContent::Text { .. } => panic!("a contact"),
        }
    }

    #[test]
    fn a_text_or_a_contact_is_read_here_and_nothing_else() {
        assert_eq!(
            DocumentFormat::of("text/plain", "a.txt"),
            Some(DocumentFormat::Text)
        );
        assert_eq!(
            DocumentFormat::of("Text/Plain; charset=utf-8", "a"),
            Some(DocumentFormat::Text)
        );
        assert_eq!(
            DocumentFormat::of("text/x-vcard", "a.vcf"),
            Some(DocumentFormat::Contact)
        );
        assert_eq!(
            DocumentFormat::of("application/octet-stream", "a.vcf"),
            Some(DocumentFormat::Contact)
        );
        assert_eq!(
            DocumentFormat::of("", "notes.TXT"),
            Some(DocumentFormat::Text)
        );
        assert_eq!(DocumentFormat::of("application/pdf", "a.pdf"), None);
        assert_eq!(
            DocumentFormat::of("application/octet-stream", "a.pdf"),
            None
        );
        assert_eq!(
            DocumentFormat::of("image/png", "a.txt"),
            None,
            "the type says"
        );
    }

    #[test]
    fn a_text_is_made_safe_and_bounded() {
        let hidden = "Hello\u{202e} world\n\u{feff}again";
        assert_eq!(
            text(hidden.as_bytes()).as_deref(),
            Some("Hello world\nagain")
        );
        assert_eq!(text("\u{feff}Hello".as_bytes()).as_deref(), Some("Hello"));
        assert_eq!(text(&[0xff, 0xfe]), None, "not UTF-8");
        assert_eq!(text(&vec![b'x'; 64 * 1024 + 1]), None, "too long");
        assert!(text(&vec![b'x'; 64 * 1024]).is_some());
        assert_eq!(text(b""), None);
        assert_eq!(text("\u{202e}".as_bytes()), None, "nothing to see");
    }

    #[test]
    fn a_contact_has_one_person() {
        let card = "BEGIN:VCARD\r\nN:Stone;Ella;;;\r\nitem1.EMAIL;TYPE=INTERNET:ella@\r\n example.com\r\nTEL:+45 1\r\nEND:VCARD";
        let ella = SharedContact {
            name: Some("Ella Stone".into()),
            emails: vec!["ella@example.com".into()],
            phones: vec!["+45 1".into()],
        };
        assert_eq!(contact(card), Some(ella.clone()));
        assert_eq!(contact(&format!("\u{feff}{card}")), Some(ella));
        assert_eq!(contact(&format!("{card}\n{card}")), None, "two people");
        assert_eq!(contact("BEGIN:VCARD\nEND:VCARD"), None, "nobody");
        assert_eq!(contact("BEGIN:VCARD\nFN:Ella"), None, "no end");
        assert_eq!(contact("FN:Ella\nEND:VCARD"), None, "no beginning");
        let long = format!("BEGIN:VCARD\nNOTE:{}\nEND:VCARD", "x".repeat(256 * 1024));
        assert_eq!(contact(&long), None, "too long");
    }

    #[test]
    fn a_contact_is_named_by_its_name_its_parts_or_where_it_works() {
        let named = |lines: &str| {
            contact(&format!("begin:vcard \n{lines}\nEnd:VCard\t")).and_then(|contact| contact.name)
        };
        assert_eq!(
            named("N:Stone;Ella\nFN:Dr. Ella Stone\nORG:Quarry").as_deref(),
            Some("Dr. Ella Stone")
        );
        assert_eq!(named("N:Stone;;;;\nORG:Quarry").as_deref(), Some("Stone"));
        assert_eq!(named("ORG:Quarry;Sales").as_deref(), Some("Quarry"));
        assert_eq!(named("fn;charset=utf-8:Ella").as_deref(), Some("Ella"));
        // Nothing hides in a name, and it is one line.
        assert_eq!(
            named("FN:Ella\\nStone\\, the \u{202e}first\u{3164}").as_deref(),
            Some("Ella Stone, the first")
        );
        assert_eq!(
            named(&format!("FN:{}", "x".repeat(200))).map(|name| name.len()),
            Some(128)
        );
        assert_eq!(named("TEL:1"), None);
    }

    #[test]
    fn the_answer_has_the_shape_the_page_reads() {
        let content = DocumentContent::Contact {
            contact: SharedContact {
                name: None,
                emails: vec!["a@b.c".into()],
                phones: vec![],
            },
        };
        assert_eq!(
            serde_json::to_value(content).expect("json"),
            serde_json::json!({ "format": "contact", "contact": { "name": null, "emails": ["a@b.c"], "phones": [] } })
        );
        let text = DocumentContent::Text { text: "x".into() };
        assert_eq!(
            serde_json::to_value(text).expect("json"),
            serde_json::json!({ "format": "text", "text": "x" })
        );
        assert_eq!(
            serde_json::from_str::<DocumentFormat>("\"contact\"").expect("a format"),
            DocumentFormat::Contact
        );
    }
}
