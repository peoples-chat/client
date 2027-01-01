// SPDX-License-Identifier: AGPL-3.0-only
// Measures the search of src/features/search/ (after White Noise's whitenoise-mac/whitenoise-mac/Core/
// WorkspaceState+GlobalMessageSearch.swift) over MDK v0.19.0's storage-sqlite. Not a translation.
//! How long a search of all messages takes over 50,000 of them in 20 chats: the pages the web view read before #957, and
//! what the search in Rust (src/search/) costs. A measurement, not a check: run it with
//! `npm run cargo -- run --manifest-path src-tauri/Cargo.toml -p pc-domain --release --example search_timing`.
//! It also writes the pages as the web view received them to `.factory/search-pages.jsonl` (ignored by git), for
//! `scripts/search-timing.ts`. See docs/search.md.

use std::{
    io::Write,
    time::{Duration, Instant},
};

use marmot_app::{TimelineMessageQuery, TimelinePagination};
use pc_domain::{
    conversation::mutations::TimelinePage, conversation::search, conversation::withheld::Withheld,
};
use storage_sqlite::{SqliteAccountStorage, SqliteAppStorage, StoredAppEvent};

const CHATS: usize = 20;
const PER_CHAT: usize = 2_500;
const PAGE: usize = 200;
const START: u64 = 1_700_000_000;

const WORDS: [&str; 24] = [
    "morning",
    "lunch",
    "tomorrow",
    "meeting",
    "photos",
    "train",
    "weekend",
    "dinner",
    "**great**",
    "thanks",
    "see",
    "you",
    "later",
    "the",
    "a",
    "and",
    "plan",
    "_maybe_",
    "running",
    "late",
    "call",
    "me",
    "when",
    "free",
];

fn hex(value: usize, salt: u8) -> String {
    format!("{salt:02x}{value:062x}")
}

/// A sentence of 8 to 20 words, with some Markdown, the same for the same number.
fn text(number: usize) -> String {
    let length = 8 + number % 13;
    let words =
        (0..length).map(|place| WORDS[(number * 7 + place * 5 + place * place) % WORDS.len()]);
    words.collect::<Vec<_>>().join(" ")
}

fn seeded() -> SqliteAccountStorage {
    let storage = SqliteAccountStorage::in_memory_for_test().expect("a store");
    let app = storage.app_storage();
    let senders: Vec<String> = (0..8).map(|person| hex(person, 0xee)).collect();
    for number in 0..CHATS * PER_CHAT {
        let chat = number % CHATS;
        let at = START + (number as u64) * 30;
        app.record_app_event(&StoredAppEvent {
            group_id_hex: hex(chat, 0xc0),
            message_id_hex: hex(number, 0xa0),
            source_message_id_hex: Some(hex(number, 0xb0)),
            source_epoch: Some(1),
            direction: if number % 3 == 0 { "sent" } else { "received" }.to_owned(),
            sender: senders[number % senders.len()].clone(),
            plaintext: text(number),
            kind: 9,
            tags: Vec::new(),
            recorded_at: at,
            received_at: at,
            origin_commit_id: None,
            moderation_grant: false,
        })
        .expect("recorded");
    }
    storage
}

fn page_query(group: &str, before: Option<(u64, String)>) -> TimelineMessageQuery {
    let (before, before_message_id) = before.map_or((None, None), |(at, id)| (Some(at), Some(id)));
    TimelineMessageQuery {
        group_id_hex: Some(group.to_owned()),
        pagination: TimelinePagination {
            before,
            before_message_id,
            limit: Some(PAGE),
            ..Default::default()
        },
        ..Default::default()
    }
}

/// Today's worst case, a query with fewer than 50 matches: every page of every chat, as the command answers it.
fn read_everything(
    app: &SqliteAppStorage,
    mut pages: Option<&mut std::fs::File>,
) -> (Duration, Duration, usize, usize) {
    let (mut storage, mut answer, mut bytes, mut rows) = (Duration::ZERO, Duration::ZERO, 0, 0);
    for chat in 0..CHATS {
        let group = hex(chat, 0xc0);
        let mut before = None;
        loop {
            let started = Instant::now();
            let page = app
                .message_timeline(page_query(&group, before.take()))
                .expect("a page");
            storage += started.elapsed();
            let started = Instant::now();
            let more = page.has_more_before;
            let oldest = page
                .messages
                .first()
                .map(|row| (row.timeline_at, row.message_id_hex.clone()));
            let json =
                serde_json::to_string(&TimelinePage::withholding(page, &Withheld::default(), ""))
                    .expect("serialise");
            answer += started.elapsed();
            bytes += json.len();
            rows += serde_json::from_str::<serde_json::Value>(&json).expect("JSON")["messages"]
                .as_array()
                .map_or(0, Vec::len);
            if let Some(file) = pages.as_mut() {
                writeln!(file, "{json}").expect("written");
            }
            if !more {
                break;
            }
            before = oldest;
        }
    }
    (storage, answer, bytes, rows)
}

/// What a search in Rust over the same pages costs: the words matched on the stored text, nothing serialised.
fn match_in_rust(app: &SqliteAppStorage, words: &[&str]) -> (Duration, usize) {
    let started = Instant::now();
    let mut found = 0;
    for chat in 0..CHATS {
        let group = hex(chat, 0xc0);
        let mut before = None;
        loop {
            let page = app
                .message_timeline(page_query(&group, before.take()))
                .expect("a page");
            for row in &page.messages {
                let folded = row.plaintext.to_lowercase();
                let mut from = 0;
                let all = words.iter().all(|word| match folded[from..].find(word) {
                    Some(at) => {
                        from += at + word.len();
                        true
                    }
                    None => false,
                });
                found += usize::from(all);
            }
            if !page.has_more_before {
                break;
            }
            before = page
                .messages
                .first()
                .map(|row| (row.timeline_at, row.message_id_hex.clone()));
        }
    }
    (started.elapsed(), found)
}

/// MDK's own search of all chats: one literal substring, the newest 50.
fn mdk_account_search(app: &SqliteAppStorage, needle: &str) -> (Duration, usize) {
    let started = Instant::now();
    let page = app
        .message_timeline(TimelineMessageQuery {
            search: Some(needle.to_owned()),
            search_wall_clock: true,
            pagination: TimelinePagination {
                limit: Some(50),
                ..Default::default()
            },
            ..Default::default()
        })
        .expect("a page");
    (started.elapsed(), page.messages.len())
}

fn main() {
    let started = Instant::now();
    let storage = seeded();
    let app = storage.app_storage();
    println!(
        "seeded {} messages in {:?}",
        CHATS * PER_CHAT,
        started.elapsed()
    );

    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../.factory/search-pages.jsonl"
    );
    let mut file = std::fs::File::create(path).ok();
    for run in 0..3 {
        let (storage, answer, bytes, rows) =
            read_everything(&app, if run == 0 { file.as_mut() } else { None });
        println!(
            "read everything, run {run}: {rows} rows, {:.1} MB of JSON; storage {storage:?}, record and JSON {answer:?}",
            bytes as f64 / 1e6
        );
    }
    for words in [&["zebra"][..], &["running", "late"]] {
        let (took, found) = match_in_rust(&app, words);
        println!("words {words:?} matched in Rust over all pages: {found} found in {took:?}");
    }
    for needle in ["zebra", "running late"] {
        let (took, found) = mdk_account_search(&app, needle);
        println!("MDK's account-wide search for {needle:?}: {found} rows in {took:?}");
    }

    // What the commands of #957 do (src/search/): the same pages, read and matched here, only the matches answered.
    let turns = search::Searches::default();
    let groups: Vec<String> = (0..CHATS).map(|chat| hex(chat, 0xc0)).collect();
    let read = |query| app.message_timeline(query);
    for query in [&["zebra"][..], &["running", "late"], &["ünïcode"]] {
        let words: Vec<String> = query.iter().map(|word| (*word).to_owned()).collect();
        for run in 0..3 {
            let started = Instant::now();
            let found = search::search_messages(
                read,
                &turns.begin(),
                &groups,
                &words,
                &Withheld::default(),
            );
            let found = found.expect("found");
            let all = started.elapsed();
            let started = Instant::now();
            let one = search::conversation_matches(
                read,
                &turns.begin(),
                &groups[0],
                &words,
                &Withheld::default(),
            );
            let one = one.expect("found");
            // What the page is sent of the matches is about as large as their text.
            let bytes = found.iter().map(|hit| hit.plaintext.len()).sum::<usize>()
                + serde_json::to_string(&one).expect("JSON").len();
            println!(
                "search_messages {query:?}, run {run}: {} found in {all:?}; conversation_search_matches: {} in {:?}; {bytes} bytes of text and JSON",
                found.len(),
                one.len(),
                started.elapsed()
            );
        }
    }
}
