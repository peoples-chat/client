// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Conversation/LinkPreviewMetadata.swift and
// whitenoise-mac/whitenoise-mac/Core/LinkPreview/LinkPreviewMetadata.swift
//! The title, summary and picture a link preview shows, read out of the `<head>` of a page. The page is as untrusted as the
//! message that linked it: every text is made one safe line and bounded, and every address checked as one to fetch from.
//! White Noise matches with regular expressions; the small scanners here match the same text.

use url::Url;

use super::text::single_line;
use crate::people::image_url;

pub(crate) const MAX_TITLE_CHARS: usize = 200;
pub(crate) const MAX_SUMMARY_CHARS: usize = 400;
/// Only the start of a page is read. The `<head>` is near the top, and a page can be anything.
pub(crate) const MAX_SCANNED_BYTES: usize = 2 * 1024 * 1024;

const TITLE_KEYS: &[&str] = &["og:title", "twitter:title"];
const IMAGE_KEYS: &[&str] = &[
    "og:image:secure_url",
    "og:image",
    "og:image:url",
    "twitter:image",
    "twitter:image:src",
];
const SUMMARY_KEYS: &[&str] = &["og:description", "twitter:description", "description"];

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct PageMetadata {
    pub title: Option<String>,
    pub summary: Option<String>,
    pub image_url: Option<Url>,
}
crate::ipc::redact!(PageMetadata);

/// None when the page names no title, summary or picture.
pub(crate) fn parse(html: &[u8], base: &Url) -> Option<PageMetadata> {
    let html = String::from_utf8_lossy(&html[..html.len().min(MAX_SCANNED_BYTES)]);
    let head = head_of(&html);
    let properties = meta_properties(head);
    let property = |key: &&str| {
        properties
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, content)| content.as_str())
    };

    let title = TITLE_KEYS
        .iter()
        .find_map(property)
        .map(str::to_owned)
        .or_else(|| document_title(head))
        .and_then(|raw| single_line(&decode_entities(&raw), MAX_TITLE_CHARS));
    let image_url = IMAGE_KEYS
        .iter()
        .filter_map(property)
        .find_map(|raw| resolved_image_url(&decode_entities(raw), base));
    let summary = SUMMARY_KEYS
        .iter()
        .filter_map(property)
        .find_map(|raw| single_line(&decode_entities(raw), MAX_SUMMARY_CHARS));
    (title.is_some() || image_url.is_some() || summary.is_some()).then_some(PageMetadata {
        title,
        summary,
        image_url,
    })
}

/// Everything before the first `</head>`, or the whole text.
fn head_of(html: &str) -> &str {
    let lower = html.to_ascii_lowercase();
    let mut from = 0;
    while let Some(at) = lower[from..].find("</head").map(|at| at + from) {
        let rest = lower[at + "</head".len()..].trim_start();
        if rest.starts_with('>') {
            return &html[..at];
        }
        from = at + 1;
    }
    html
}

/// `<meta>` tags by `property`, else `name`, in lower case. The first of a key wins.
fn meta_properties(head: &str) -> Vec<(String, String)> {
    let lower = head.to_ascii_lowercase();
    let mut properties: Vec<(String, String)> = Vec::new();
    let mut from = 0;
    while let Some(at) = lower[from..].find("<meta").map(|at| at + from) {
        let after = at + "<meta".len();
        from = after;
        // `\b`: `<metadata>` is not one.
        if lower[after..]
            .chars()
            .next()
            .is_some_and(|c| c.is_alphanumeric() || c == '_')
        {
            continue;
        }
        let Some(end) = lower[after..].find('>').map(|end| end + after) else {
            break;
        };
        let attributes = attributes(&head[at..=end]);
        let get = |name: &str| {
            attributes
                .iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value)
        };
        if let (Some(key), Some(content)) =
            (get("property").or_else(|| get("name")), get("content"))
        {
            let key = key.to_lowercase();
            if !properties.iter().any(|(known, _)| *known == key) {
                properties.push((key, content.clone()));
            }
        }
        from = end + 1;
    }
    properties
}

/// `name="value"`, `name='value'` and `name=value`. Names in lower case; the first of a name wins.
fn attributes(tag: &str) -> Vec<(String, String)> {
    let bytes = tag.as_bytes();
    let mut found: Vec<(String, String)> = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        match attribute_at(tag, at) {
            Some((name, value, end)) => {
                let name = name.to_ascii_lowercase();
                if !found.iter().any(|(known, _)| *known == name) {
                    found.push((name, value.to_owned()));
                }
                at = end;
            }
            None => at += 1,
        }
    }
    found
}

/// `([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))` at `start`.
fn attribute_at(tag: &str, start: usize) -> Option<(&str, &str, usize)> {
    let bytes = tag.as_bytes();
    let first = *bytes.get(start)?;
    if !(first.is_ascii_alphabetic() || first == b'_' || first == b':') {
        return None;
    }
    let mut at = start + 1;
    while bytes
        .get(at)
        .is_some_and(|b| b.is_ascii_alphanumeric() || b"-_:.".contains(b))
    {
        at += 1;
    }
    let name = &tag[start..at];
    at = skip_space(bytes, at);
    if bytes.get(at) != Some(&b'=') {
        return None;
    }
    at = skip_space(bytes, at + 1);
    match *bytes.get(at)? {
        quote @ (b'"' | b'\'') => {
            let close = tag[at + 1..].find(quote as char)? + at + 1;
            Some((name, &tag[at + 1..close], close + 1))
        }
        _ => {
            let end = tag[at..]
                .find(|c: char| c.is_whitespace() || "\"'>".contains(c))
                .map_or(tag.len(), |end| end + at);
            (end > at).then(|| (name, &tag[at..end], end))
        }
    }
}

fn skip_space(bytes: &[u8], mut at: usize) -> usize {
    while bytes.get(at).is_some_and(u8::is_ascii_whitespace) {
        at += 1;
    }
    at
}

/// `<title\b[^>]*>([^<]*)</title\s*>`.
fn document_title(head: &str) -> Option<String> {
    let lower = head.to_ascii_lowercase();
    let mut from = 0;
    while let Some(at) = lower[from..].find("<title").map(|at| at + from) {
        from = at + 1;
        let after = at + "<title".len();
        if lower[after..]
            .chars()
            .next()
            .is_some_and(|c| c.is_alphanumeric() || c == '_')
        {
            continue;
        }
        let open_end = lower[after..].find('>').map(|end| end + after + 1)?;
        let text_end = lower[open_end..]
            .find('<')
            .map_or(lower.len(), |end| end + open_end);
        let closing = &lower[text_end..];
        if let Some(rest) = closing.strip_prefix("</title")
            && rest.trim_start().starts_with('>')
        {
            return Some(head[open_end..text_end].to_owned());
        }
    }
    None
}

fn resolved_image_url(raw: &str, base: &Url) -> Option<Url> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > super::MAX_URL_BYTES {
        return None;
    }
    let resolved = base.join(trimmed).ok()?;
    image_url(resolved.as_str())
}

/// `&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`, `&nbsp;` and numeric references. Anything else stays as written.
pub(crate) fn decode_entities(text: &str) -> String {
    if !text.contains('&') {
        return text.to_owned();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        let candidate = &rest[at + 1..];
        match entity(candidate) {
            Some((decoded, used)) => {
                out.push_str(&decoded);
                rest = &candidate[used..];
            }
            None => {
                out.push('&');
                rest = candidate;
            }
        }
    }
    out.push_str(rest);
    out
}

/// The text of the reference at the start of `text` (after its `&`), and how many bytes it takes with its `;`.
fn entity(text: &str) -> Option<(String, usize)> {
    let end = text.find(';')?;
    let body = &text[..end];
    let named = (2..=6).contains(&body.len()) && body.bytes().all(|b| b.is_ascii_alphabetic());
    let hex = body
        .strip_prefix("#x")
        .or_else(|| body.strip_prefix("#X"))
        .filter(|digits| {
            (1..=6).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_hexdigit())
        });
    let decimal = body.strip_prefix('#').filter(|digits| {
        (1..=7).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_digit())
    });
    let decoded = if let Some(digits) = hex {
        char::from_u32(u32::from_str_radix(digits, 16).ok()?)?.to_string()
    } else if let Some(digits) = decimal {
        char::from_u32(digits.parse().ok()?)?.to_string()
    } else if named {
        match body.to_ascii_lowercase().as_str() {
            "amp" => "&",
            "lt" => "<",
            "gt" => ">",
            "quot" => "\"",
            "apos" => "'",
            "nbsp" => " ",
            _ => return None,
        }
        .to_owned()
    } else {
        return None;
    };
    Some((decoded, end + 1))
}

#[cfg(test)]
#[path = "metadata_tests.rs"]
mod tests;
