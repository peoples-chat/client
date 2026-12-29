// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-iosTests/LinkPreviewTests.swift (the parse tests)

use super::*;

fn parse_html(html: &str) -> Option<PageMetadata> {
    parse(
        html.as_bytes(),
        &Url::parse("https://example.com/articles/one").expect("URL"),
    )
}

fn image(metadata: &PageMetadata) -> Option<&str> {
    metadata.image_url.as_ref().map(Url::as_str)
}

#[test]
fn reads_the_open_graph_title_and_resolves_a_relative_image() {
    let metadata = parse_html(
        "<html><head>\n<meta property=\"og:title\" content=\"Tom &amp; Jerry&#39;s &#x201C;Day&#x201D;\">\n\
         <meta content='/img/cover.jpg' property='og:image'>\n<title>Fallback</title>\n</head><body></body></html>",
    )
    .expect("metadata");
    assert_eq!(
        metadata.title.as_deref(),
        Some("Tom & Jerry's \u{201C}Day\u{201D}")
    );
    assert_eq!(image(&metadata), Some("https://example.com/img/cover.jpg"));
}

#[test]
fn falls_back_to_twitter_then_the_document_title() {
    let twitter = parse_html(
        r#"<head><meta name="twitter:title" content="Tweet title"><title>Doc</title></head>"#,
    )
    .expect("metadata");
    assert_eq!(twitter.title.as_deref(), Some("Tweet title"));
    assert_eq!(twitter.image_url, None);
    let document = parse_html("<head><TITLE lang=en>\n  Document   title \n</title ></head>")
        .expect("metadata");
    assert_eq!(document.title.as_deref(), Some("Document title"));
}

#[test]
fn selects_the_first_usable_summary_and_decodes_it() {
    let metadata = parse_html(
        "<head><meta name=\"description\" content=\"Page text\">\n<meta name=\"twitter:description\" \
         content=\"Fallback text\">\n<meta property=\"og:description\" content=\"  Fish &amp;  chips  \"></head>",
    )
    .expect("metadata");
    assert_eq!(metadata.summary.as_deref(), Some("Fish & chips"));
    assert!(metadata.title.is_none() && metadata.image_url.is_none());
    let fallback = parse_html(
        "<head><meta property=\"og:description\" content=\"   \">\n<meta name=\"description\" content=\"Page description\"></head>",
    )
    .expect("metadata");
    assert_eq!(fallback.summary.as_deref(), Some("Page description"));
}

#[test]
fn bounds_the_summary_and_ignores_metadata_in_the_body() {
    let untrusted = format!("\u{202E}{}", "x".repeat(500));
    let metadata = parse_html(&format!(
        r#"<head><meta name="description" content="{untrusted}"></head>"#
    ))
    .expect("metadata");
    assert_eq!(metadata.summary, Some("x".repeat(400)));
    assert!(
        parse_html(r#"<head></head><body><meta name="description" content="Unexpected"></body>"#)
            .is_none()
    );
}

#[test]
fn prefers_the_secure_image_and_refuses_unsafe_ones() {
    let secure = parse_html(
        "<head>\n<meta property=\"og:image\" content=\"https://cdn.example.com/plain.png\">\n\
         <meta property=\"og:image:secure_url\" content=\"https://cdn.example.com/secure.png\">\n</head>",
    )
    .expect("metadata");
    assert_eq!(image(&secure), Some("https://cdn.example.com/secure.png"));
    for unsafe_url in [
        "http://cdn.example.com/a.png",
        "https://127.0.0.1/a.png",
        "https://10.0.0.4/a.png",
        "javascript:alert(1)",
        "https://cdn.example.com:8443/a.png",
    ] {
        assert!(
            parse_html(&format!(
                r#"<head><meta property="og:image" content="{unsafe_url}"></head>"#
            ))
            .is_none(),
            "{unsafe_url}"
        );
    }
}

#[test]
fn finds_metadata_behind_a_large_script_in_the_head() {
    let script = format!("<script>{}</script>", "x".repeat(900 * 1024));
    let metadata = parse_html(&format!(
        r#"<head>{script}<meta property="og:image" content="https://i.example.com/v.jpg"></head>"#
    ))
    .expect("metadata");
    assert_eq!(image(&metadata), Some("https://i.example.com/v.jpg"));
}

#[test]
fn ignores_what_follows_the_head_and_is_nothing_when_empty() {
    assert!(
        parse_html(r#"<head></head><body><meta property="og:title" content="Body"></body>"#)
            .is_none()
    );
    assert!(parse_html("<html><body>No metadata</body></html>").is_none());
    assert!(parse_html(r#"<head><meta property="og:title" content="   "></head>"#).is_none());
    // `<metadata>` is no `<meta>`.
    assert!(parse_html(r#"<head><metadata property="og:title" content="No"></head>"#).is_none());
}

#[test]
fn bounds_and_sanitizes_the_title() {
    let long = "a".repeat(1000);
    let metadata = parse_html(&format!(
        r#"<head><meta property="og:title" content="&#x202E;{long}"></head>"#
    ))
    .expect("metadata");
    let title = metadata.title.expect("title");
    assert_eq!(title.chars().count(), MAX_TITLE_CHARS);
    assert!(!title.contains('\u{202E}'));
}

#[test]
fn only_the_first_two_mebibytes_are_read() {
    let padding = " ".repeat(MAX_SCANNED_BYTES);
    assert!(
        parse_html(&format!(
            r#"<head>{padding}<meta property="og:title" content="Late"></head>"#
        ))
        .is_none()
    );
}

#[test]
fn the_first_of_a_key_wins_and_unquoted_values_are_read() {
    let metadata = parse_html("<head><meta property=og:title content=First><meta property=og:title content=Second></head>")
        .expect("metadata");
    assert_eq!(metadata.title.as_deref(), Some("First"));
}

#[test]
fn unknown_entities_stay_as_written() {
    assert_eq!(
        decode_entities("&copy; &#xZZ; & &amp;amp; &#128512;"),
        "&copy; &#xZZ; & &amp; 😀"
    );
}
