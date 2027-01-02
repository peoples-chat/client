// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-mac/whitenoise-macTests (GlobalMessageSearchEngine and ConversationSearch tests), over MDK v0.19.0's
// storage in memory.
//! The search over a real store of MDK's: which rows match, in which order, and how many pages are read.

use std::cell::Cell;

use marmot_app::{TimelineMessageQuery, TimelinePage};
use storage_sqlite::{SqliteAccountStorage, StoredAppEvent};

use super::*;

const START: u64 = 1_700_000_000;

fn hex(value: usize, salt: u8) -> String {
    format!("{salt:02x}{value:062x}")
}

fn group(number: usize) -> String {
    hex(number, 0xc0)
}

struct Store {
    storage: SqliteAccountStorage,
    next: Cell<usize>,
}

impl Store {
    fn new() -> Self {
        Self {
            storage: SqliteAccountStorage::in_memory_for_test().expect("a store"),
            next: Cell::new(0),
        }
    }

    /// A message of `kind` in a chat, one second after the one before. Answers its id.
    fn add_kind(&self, chat: usize, text: &str, kind: u64) -> String {
        let number = self.next.get();
        self.next.set(number + 1);
        let at = START + number as u64;
        let id = hex(number, 0xa0);
        let event = StoredAppEvent {
            group_id_hex: group(chat),
            message_id_hex: id.clone(),
            source_message_id_hex: Some(hex(number, 0xb0)),
            source_epoch: Some(1),
            direction: "received".to_owned(),
            sender: hex(chat, 0xee),
            plaintext: text.to_owned(),
            kind,
            tags: Vec::new(),
            recorded_at: at,
            received_at: at,
            origin_commit_id: None,
            moderation_grant: false,
        };
        self.storage
            .app_storage()
            .record_app_event(&event)
            .expect("recorded");
        id
    }

    fn add(&self, chat: usize, text: &str) -> String {
        self.add_kind(chat, text, CHAT_MESSAGE_KIND)
    }

    /// Reads pages as the command does, counting them.
    fn reader<'a>(
        &'a self,
        reads: &'a Cell<usize>,
    ) -> impl FnMut(TimelineMessageQuery) -> Result<TimelinePage, String> + 'a {
        move |query| {
            reads.set(reads.get() + 1);
            self.storage
                .app_storage()
                .message_timeline(query)
                .map_err(|error| error.to_string())
        }
    }

    /// The same, without MDK's filter: every page of the chat.
    fn unfiltered(&self) -> impl FnMut(TimelineMessageQuery) -> Result<TimelinePage, String> + '_ {
        move |mut query| {
            query.search = None;
            self.storage
                .app_storage()
                .message_timeline(query)
                .map_err(|error| error.to_string())
        }
    }
}

fn words(query: &[&str]) -> Vec<String> {
    query.iter().map(|word| (*word).to_owned()).collect()
}

fn ids(found: &[ConversationSearchMatch]) -> Vec<&str> {
    found
        .iter()
        .map(|one| one.message_id_hex.as_str())
        .collect()
}

#[test]
fn a_message_has_every_word_in_order_without_case_and_composed() {
    assert!(matches("see you at lunch", &words(&["you", "lunch"])));
    assert!(!matches("see you at lunch", &words(&["lunch", "you"])));
    assert!(!matches("see you", &[]));
    // The same word twice needs it twice.
    assert!(!matches("lunch", &words(&["lunch", "lunch"])));
    assert_eq!(fold("Cafe\u{301} LAIT"), "café lait");
    assert_eq!(fold("ΣΑΣ"), "σας", "a final sigma, as JavaScript lowers it");
    assert_eq!(folded_words(&words(&["CAFÉ", ""])), ["café"]);
}

#[test]
fn only_an_ascii_word_narrows_the_pages() {
    assert_eq!(needle(&words(&["at", "lunch"])), Some("lunch".to_owned()));
    assert_eq!(needle(&words(&["café", "au"])), Some("au".to_owned()));
    assert_eq!(needle(&words(&["café"])), None);
    assert_eq!(needle(&words(&["日本"])), None);
}

#[test]
fn the_newest_50_of_the_chats_named_newest_first() {
    // Each test counts turns on its own: the tests run at once, and on a shared counter another test's search would
    // supersede this one's.
    let turns = Searches::default();
    let store = Store::new();
    for number in 0..60 {
        store.add(number % 3, &format!("Lunch at {number}"));
    }
    store.add(0, "dinner");
    let reads = Cell::new(0);
    let turn = turns.begin();
    let chats = [group(0), group(1), group(0)];
    let found = search_messages(
        store.reader(&reads),
        &turn,
        &chats,
        &words(&["lunch"]),
        &Withheld::default(),
    )
    .expect("found");
    // Chats 0 and 1 have 40 between them; chat 2 is not looked in.
    assert_eq!(found.len(), 40);
    assert!(found.iter().all(|hit| hit.group_id_hex != group(2)));
    assert!(
        found
            .windows(2)
            .all(|pair| pair[0].timeline_at > pair[1].timeline_at)
    );
    assert_eq!(found[0].plaintext, "Lunch at 58");
    assert_eq!(found[0].sender, hex(1, 0xee));
    assert_eq!(reads.get(), 2, "one page of each chat, once");

    let all = [group(0), group(1), group(2)];
    let turn = turns.begin();
    let found = search_messages(
        store.reader(&reads),
        &turn,
        &all,
        &words(&["lunch"]),
        &Withheld::default(),
    )
    .expect("found");
    assert_eq!(found.len(), RESULT_LIMIT);
    assert_eq!(
        found.last().map(|hit| hit.plaintext.as_str()),
        Some("Lunch at 10")
    );
}

#[test]
fn a_chat_is_read_back_only_until_its_pages_are_older_than_the_oldest_of_50() {
    let turns = Searches::default();
    let store = Store::new();
    for number in 0..450 {
        store.add(1, &format!("plan {number}"));
    }
    for number in 0..60 {
        store.add(0, &format!("plan {number}"));
    }
    let reads = Cell::new(0);
    let turn = turns.begin();
    // Chat 0 fills the 50 with newer messages: chat 1's first page is older than all of them.
    let found = search_messages(
        store.reader(&reads),
        &turn,
        &[group(0), group(1)],
        &words(&["plan"]),
        &Withheld::default(),
    );
    let found = found.expect("found");
    assert_eq!(found.len(), RESULT_LIMIT);
    assert!(found.iter().all(|hit| hit.group_id_hex == group(0)));
    assert_eq!(reads.get(), 2);

    let turn = turns.begin();
    reads.set(0);
    let found = search_messages(
        store.reader(&reads),
        &turn,
        &[group(1)],
        &words(&["plan"]),
        &Withheld::default(),
    );
    assert_eq!(found.expect("found").len(), RESULT_LIMIT);
    assert_eq!(reads.get(), 1, "the first page of 200 holds the newest 50");
}

#[test]
fn every_match_of_a_chat_past_one_page_oldest_first() {
    let turns = Searches::default();
    let store = Store::new();
    let mut expected = Vec::new();
    for number in 0..450 {
        let id = store.add(0, &format!("Thanks {number}"));
        if number % 2 == 0 {
            expected.push(id);
        }
        store.add(0, "other");
        store.add(1, "thanks elsewhere");
    }
    let reads = Cell::new(0);
    let turn = turns.begin();
    let found = conversation_matches(
        store.reader(&reads),
        &turn,
        &group(0),
        &words(&["thanks", "0"]),
        &Withheld::default(),
    );
    let found = found.expect("found");
    // "Thanks 0", "Thanks 10", "Thanks 20" … every number with a 0 after "thanks".
    let with_zero: Vec<_> = (0..450)
        .filter(|number: &usize| number.to_string().contains('0'))
        .collect();
    assert_eq!(found.len(), with_zero.len());
    let turn = turns.begin();
    let every = conversation_matches(
        store.reader(&reads),
        &turn,
        &group(0),
        &words(&["thanks"]),
        &Withheld::default(),
    );
    let every = every.expect("found");
    assert_eq!(every.len(), 450);
    assert_eq!(
        ids(&every).iter().step_by(2).copied().collect::<Vec<_>>(),
        expected
    );
    assert!(every.iter().all(|one| one.sender == hex(0, 0xee)));
    assert!(reads.get() >= 3, "450 matches are three pages");
}

/// What the account deleted for itself, and every message of somebody it blocked (`conversation/withheld.rs`).
#[test]
fn what_the_account_does_not_see_is_never_found() {
    let turns = Searches::default();
    let store = Store::new();
    let kept = store.add(0, "plan one");
    let hidden = store.add(0, "plan two");
    for _ in 0..250 {
        store.add(1, "plan of somebody blocked");
    }
    let withheld = Withheld::new(
        std::collections::BTreeMap::from([(group(0), std::collections::BTreeSet::from([hidden]))]),
        [hex(1, 0xee).to_uppercase()],
    );
    let reads = Cell::new(0);
    let all = search_messages(
        store.reader(&reads),
        &turns.begin(),
        &[group(1), group(0)],
        &words(&["plan"]),
        &withheld,
    );
    let all: Vec<_> = all
        .expect("found")
        .into_iter()
        .map(|hit| hit.message_id_hex)
        .collect();
    assert_eq!(all, std::slice::from_ref(&kept));
    let blocked = conversation_matches(
        store.reader(&reads),
        &turns.begin(),
        &group(1),
        &words(&["plan"]),
        &withheld,
    );
    assert!(blocked.expect("read").is_empty());
    let chat = conversation_matches(
        store.reader(&reads),
        &turns.begin(),
        &group(0),
        &words(&["plan"]),
        &withheld,
    );
    assert_eq!(ids(&chat.expect("found")), [kept.as_str()]);
}

#[test]
fn only_chat_messages_that_stand_are_found() {
    let turns = Searches::default();
    let store = Store::new();
    let chat = store.add(0, "plan the trip");
    store.add_kind(0, "plan as a poll", 1068);
    store.add_kind(0, "plan a reaction", 7);
    store.add(0, "   ");
    let turn = turns.begin();
    let found = conversation_matches(
        store.unfiltered(),
        &turn,
        &group(0),
        &words(&["plan"]),
        &Withheld::default(),
    );
    assert_eq!(ids(&found.expect("found")), [chat.as_str()]);

    let page = store
        .storage
        .app_storage()
        .message_timeline(page_query(&group(0), None, None))
        .expect("a page");
    let record = page
        .messages
        .iter()
        .find(|record| record.message_id_hex == chat)
        .expect("the message");
    let plan = words(&["plan"]);
    assert!(found_in(record, &plan));
    let mut deleted = record.clone();
    deleted.deleted = true;
    assert!(!found_in(&deleted, &plan));
    let mut lost = record.clone();
    lost.invalidation_status = Some("LosingBranch".to_owned());
    assert!(!found_in(&lost, &plan));
    let mut nameless = record.clone();
    nameless.message_id_hex = String::new();
    assert!(!found_in(&nameless, &plan));
}

fn found_in(record: &marmot_app::TimelineMessageRecord, words: &[String]) -> bool {
    super::found(record, words, &Withheld::default())
}

/// MDK's filter only makes it faster: with it and without it the same messages are found, also where composing, case
/// and other scripts meet.
#[test]
fn the_narrowed_pages_find_what_all_pages_find() {
    let turns = Searches::default();
    let store = Store::new();
    let texts = [
        "Cafe\u{301} au lait",
        "Café au lait",
        "CAFE\u{301} AU LAIT",
        "\u{212A}ELVIN degrees",
        "Kelvin degrees",
        "\u{130}stanbul in spring",
        "I\u{307}stanbul in spring",
        "istanbul in spring",
        "naïve plan",
        "nai\u{308}ve plan",
        "e\u{301}cole",
        "ecole",
        "ΣΑΣ ΚΑΛΗΜΕΡΑ",
        "日本語のテキスト",
        "straße and STRASSE",
        "ﬁle with a ligature",
        "Ⅻ roman twelve",
    ];
    for (number, text) in texts.iter().enumerate() {
        store.add(number % 2, text);
    }
    let queries: [&[&str]; 14] = [
        &["cafe"],
        &["café", "lait"],
        &["au", "lait"],
        &["kelvin"],
        &["elvin"],
        &["istanbul"],
        &["stanbul"],
        &["i"],
        &["naïve"],
        &["ve", "plan"],
        &["ecole"],
        &["σας"],
        &["strasse"],
        &["file"],
    ];
    let reads = Cell::new(0);
    for query in queries {
        for chat in 0..2 {
            let query = words(query);
            let narrowed = conversation_matches(
                store.reader(&reads),
                &turns.begin(),
                &group(chat),
                &query,
                &Withheld::default(),
            );
            let all = conversation_matches(
                store.unfiltered(),
                &turns.begin(),
                &group(chat),
                &query,
                &Withheld::default(),
            );
            assert_eq!(
                narrowed.expect("narrowed"),
                all.expect("all"),
                "{query:?} in chat {chat}"
            );
        }
    }
    let both = [group(0), group(1)];
    let narrowed = search_messages(
        store.reader(&reads),
        &turns.begin(),
        &both,
        &words(&["kelvin"]),
        &Withheld::default(),
    );
    let all = search_messages(
        store.unfiltered(),
        &turns.begin(),
        &both,
        &words(&["kelvin"]),
        &Withheld::default(),
    );
    let narrowed = narrowed.expect("narrowed");
    assert_eq!(narrowed.len(), 2, "the Kelvin sign is a K");
    assert_eq!(narrowed, all.expect("all"));
}

#[test]
fn a_query_without_words_reads_nothing() {
    let turns = Searches::default();
    let store = Store::new();
    store.add(0, "anything");
    let reads = Cell::new(0);
    let none = search_messages(
        store.reader(&reads),
        &turns.begin(),
        &[group(0)],
        &words(&["", ""]),
        &Withheld::default(),
    );
    assert_eq!(none.expect("none"), []);
    let none = conversation_matches(
        store.reader(&reads),
        &turns.begin(),
        &group(0),
        &[],
        &Withheld::default(),
    );
    assert_eq!(none.expect("none"), []);
    assert_eq!(reads.get(), 0);
}

#[test]
fn a_newer_search_stops_the_one_before_and_a_failed_read_fails_it() {
    let own = Searches::default();
    let store = Store::new();
    for number in 0..450 {
        store.add(0, &format!("plan {number}"));
    }
    let first = own.begin();
    let mut started_another = false;
    let reads = Cell::new(0);
    let mut read = store.reader(&reads);
    let read_then_replace = |query| {
        let page = read(query);
        if !started_another {
            started_another = true;
            let _newer = own.begin();
        }
        page
    };
    let stopped = conversation_matches(
        read_then_replace,
        &first,
        &group(0),
        &words(&["plan"]),
        &Withheld::default(),
    );
    assert!(matches!(stopped, Err(SearchError::Superseded)));

    let failing = |_| Err::<TimelinePage, _>("busy".to_owned());
    let failed = search_messages(
        failing,
        &own.begin(),
        &[group(0)],
        &words(&["plan"]),
        &Withheld::default(),
    );
    assert!(matches!(failed, Err(SearchError::Read(error)) if error == "busy"));
}

/// One app's searches are its own (docs/core-split/README.md, D7): a search in another app stops nothing here, and a
/// copy of the counter is the same counter.
#[test]
fn a_search_stops_only_those_counted_with_it() {
    let (here, there) = (Searches::default(), Searches::default());
    let turn = here.begin();
    let _elsewhere = there.begin();
    assert_eq!(turn.check(), Ok(()));
    let _newer = here.clone().begin();
    assert_eq!(turn.check(), Err(Superseded));
}

/// The links of the shared media library: newest first, of the messages the account sees, from the newest 2000.
#[test]
fn a_chat_s_links_are_read_newest_first_and_the_scan_says_where_it_stopped() {
    let turns = Searches::default();
    let store = Store::new();
    let older = store.add(0, "see https://one.example/a.");
    store.add_kind(0, "https://poll.example", 1068);
    let hidden = store.add(0, "https://hidden.example");
    let newer = store.add(0, "(https://two.example) and https://one.example/a");
    let withheld = Withheld::new(
        std::collections::BTreeMap::from([(group(0), std::collections::BTreeSet::from([hidden]))]),
        Vec::<String>::new(),
    );
    let reads = Cell::new(0);
    let found = shared_links(store.reader(&reads), &turns.begin(), &group(0), &withheld);
    let found = found.expect("read");
    let links: Vec<_> = found
        .links
        .iter()
        .map(|link| (link.message_id_hex.as_str(), link.url.as_str()))
        .collect();
    assert_eq!(
        links,
        [
            (newer.as_str(), "https://two.example"),
            (newer.as_str(), "https://one.example/a"),
            (older.as_str(), "https://one.example/a"),
        ]
    );
    assert_eq!(found.truncated_at, None);

    for index in 0..2100 {
        store.add(1, &format!("https://example.com/{index}"));
    }
    let many = shared_links(
        store.reader(&reads),
        &turns.begin(),
        &group(1),
        &Withheld::default(),
    );
    let many = many.expect("read");
    assert_eq!(
        many.truncated_at,
        Some(2000),
        "it stopped before the oldest"
    );
    assert_eq!(many.links.len(), 2000, "ten pages of 200");
    assert_eq!(many.links[0].url, "https://example.com/2099");
}
