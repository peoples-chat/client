// SPDX-License-Identifier: AGPL-3.0-only
// Tests translated from White Noise: whitenoise-ios/whitenoise-iosTests/NotificationServiceWakeCoordinatorTests.swift
// (policy snapshot, fail-safe reads, archived lookup, runtime closed after every wake), as behaviour.

use std::{cell::RefCell, collections::HashMap, fs};

use marmot_app::{
    BackgroundNotificationCollection, MarmotRootRuntimeLease, NotificationCollectionStatus,
    NotificationUpdate,
};

use super::*;
use crate::{
    notify::{
        ChatNotifyMode, NotificationPreviewMode, NotificationText,
        preferences::{FILE_NAME, StoredPreferences},
    },
    runtime::testing::{self, MemorySecretStore},
};

/// A message from Alice in group `group` of the account "me".
fn update(group: &str, message: &str, at: i64) -> NotificationUpdate {
    crate::notify::fixtures::update(group, message, at)
}

fn wake(notifications: Vec<NotificationUpdate>) -> BackgroundNotificationCollection {
    BackgroundNotificationCollection {
        status: NotificationCollectionStatus::NewData,
        notifications,
        error: None,
    }
}

#[derive(Default)]
struct FakeReads {
    disabled: Vec<&'static str>,
    muted: HashMap<&'static str, MdkMute>,
    unreadable_mutes: Vec<&'static str>,
    archived: Vec<&'static str>,
    chat_list_reads: RefCell<Vec<String>>,
    unreadable_lists: bool,
    /// What an account calls somebody: the account's id, the person's, the name.
    named: Vec<(&'static str, &'static str, &'static str)>,
}

impl WakeReads for FakeReads {
    fn nickname(&self, receiver_id_hex: &str, person_id_hex: &str) -> Option<String> {
        let named = self.named.iter();
        let mut given = named
            .filter(|(owner, person, _)| (*owner, *person) == (receiver_id_hex, person_id_hex));
        given.next().map(|(_, _, name)| (*name).to_owned())
    }

    fn local_notifications_enabled(&self, account_ref: &str) -> Option<bool> {
        Some(!self.disabled.contains(&account_ref))
    }

    fn chat_mute(&self, _account_ref: &str, group_id_hex: &str) -> Option<MdkMute> {
        if self.unreadable_mutes.contains(&group_id_hex) {
            return None;
        }
        Some(self.muted.get(group_id_hex).copied().unwrap_or_default())
    }

    fn chats(&self, account_ref: &str) -> Option<Vec<(String, bool)>> {
        self.chat_list_reads
            .borrow_mut()
            .push(account_ref.to_owned());
        if self.unreadable_lists {
            return None;
        }
        Some(
            ["g1", "g2", "g3"]
                .iter()
                .map(|group| (group.to_string(), self.archived.contains(group)))
                .collect(),
        )
    }
}

fn preferences(mode: NotificationPreviewMode, breaks_through: bool) -> PreferencesSnapshot {
    PreferencesSnapshot(Some(StoredPreferences {
        preview_mode: mode,
        mentions_break_through_mute: breaks_through,
        ..Default::default()
    }))
}

const FOREVER: MdkMute = MdkMute {
    muted: true,
    muted_until_ms: None,
};

#[test]
fn a_wake_shows_what_the_device_s_preview_mode_allows() {
    let reads = FakeReads::default();
    let collection = wake(vec![update("g1", "m1", 1)]);
    let ServiceDecision::Decorate { primary, .. } = decide(
        &collection,
        &preferences(NotificationPreviewMode::SenderAndMessage, true),
        &reads,
    ) else {
        panic!("decorate");
    };
    assert!(matches!(primary.body, NotificationText::SenderSaid { .. }));
    let ServiceDecision::Decorate { primary, .. } = decide(
        &collection,
        &PreferencesSnapshot(Some(StoredPreferences::default())),
        &reads,
    ) else {
        panic!("decorate");
    };
    assert_eq!(
        primary.body,
        NotificationText::NewEncryptedMessage,
        "generic by default"
    );
}

/// A wake has no page: the name the account gave the sender is read by the core (people/nicknames.rs).
#[test]
fn a_wake_names_the_sender_as_the_receiving_account_named_them() {
    use crate::notify::{
        fixtures::{ALICE, ME},
        text::NotificationName,
    };
    let sender_of = |reads: &FakeReads| {
        let collection = wake(vec![update("g1", "m1", 1)]);
        let ServiceDecision::Decorate { primary, .. } = decide(
            &collection,
            &preferences(NotificationPreviewMode::SenderAndMessage, true),
            reads,
        ) else {
            panic!("decorate");
        };
        match primary.body {
            NotificationText::SenderSaid { sender, .. } => sender,
            other => panic!("the sender said it: {other:?}"),
        }
    };
    assert_eq!(
        sender_of(&FakeReads::default()),
        NotificationName::Name("Alice".into())
    );
    let named = FakeReads {
        named: vec![(ME, ALICE, "Ali from work")],
        ..Default::default()
    };
    assert_eq!(
        sender_of(&named),
        NotificationName::Name("Ali from work".into())
    );
    // Another account's name for her is not this account's.
    let another = FakeReads {
        named: vec![
            (ALICE, ALICE, "Not mine"),
            ("someone else", ALICE, "Theirs"),
        ],
        ..Default::default()
    };
    assert_eq!(sender_of(&another), NotificationName::Name("Alice".into()));
}

#[test]
fn a_chat_muted_in_mdk_is_quiet_unless_a_mention_may_break_through() {
    let reads = FakeReads {
        muted: [("g1", FOREVER)].into(),
        ..Default::default()
    };
    let plain = wake(vec![update("g1", "m1", 1)]);
    assert_eq!(
        decide(
            &plain,
            &preferences(NotificationPreviewMode::Generic, true),
            &reads
        ),
        ServiceDecision::DeliverQuietly
    );
    let mut mention = update("g1", "m1", 1);
    mention.is_mention = true;
    let mention = wake(vec![mention]);
    assert!(matches!(
        decide(
            &mention,
            &preferences(NotificationPreviewMode::Generic, true),
            &reads
        ),
        ServiceDecision::Decorate { .. }
    ));
    assert_eq!(
        decide(
            &mention,
            &preferences(NotificationPreviewMode::Generic, false),
            &reads
        ),
        ServiceDecision::DeliverQuietly
    );
    // A mute that ran out is no mute.
    let expired = FakeReads {
        muted: [(
            "g1",
            MdkMute {
                muted: true,
                muted_until_ms: Some(1),
            },
        )]
        .into(),
        ..Default::default()
    };
    assert!(matches!(
        decide(
            &plain,
            &preferences(NotificationPreviewMode::Generic, true),
            &expired
        ),
        ServiceDecision::Decorate { .. }
    ));
}

#[test]
fn mentions_only_is_read_from_the_device_s_file() {
    let mut stored = StoredPreferences::default();
    stored.chat_modes.insert(
        crate::notify::preferences::chat_key(crate::notify::fixtures::ME, "g1").unwrap(),
        ChatNotifyMode::MentionsOnly,
    );
    let snapshot = PreferencesSnapshot(Some(stored));
    let reads = FakeReads::default();
    assert_eq!(
        decide(&wake(vec![update("g1", "m1", 1)]), &snapshot, &reads),
        ServiceDecision::DeliverQuietly
    );
    let mut mention = update("g1", "m1", 1);
    mention.is_mention = true;
    assert!(matches!(
        decide(&wake(vec![mention]), &snapshot, &reads),
        ServiceDecision::Decorate { .. }
    ));
}

#[test]
fn unreadable_preferences_or_mutes_fail_safe_to_quiet() {
    let reads = FakeReads::default();
    let collection = wake(vec![update("g1", "m1", 1)]);
    assert_eq!(
        decide(&collection, &PreferencesSnapshot(None), &reads),
        ServiceDecision::DeliverQuietly
    );
    let unreadable = FakeReads {
        unreadable_mutes: vec!["g1"],
        ..Default::default()
    };
    assert_eq!(
        decide(
            &collection,
            &preferences(NotificationPreviewMode::Generic, false),
            &unreadable
        ),
        ServiceDecision::DeliverQuietly
    );
}

#[test]
fn archived_chats_are_held_back_and_only_needed_lists_are_read() {
    let reads = FakeReads {
        archived: vec!["g1"],
        muted: [("g3", FOREVER)].into(),
        ..Default::default()
    };
    let collection = wake(vec![
        update("g1", "m1", 3),
        update("g2", "m2", 2),
        update("g3", "m3", 1),
    ]);
    let ServiceDecision::Decorate {
        primary,
        additional,
    } = decide(
        &collection,
        &preferences(NotificationPreviewMode::Generic, true),
        &reads,
    )
    else {
        panic!("decorate");
    };
    assert_eq!(primary.route.group_id_hex, "g2");
    assert!(additional.is_empty());
    assert_eq!(*reads.chat_list_reads.borrow(), ["me"]);

    // A list that cannot be read archives nothing: archiving is about attention, not privacy.
    let unreadable = FakeReads {
        archived: vec!["g1"],
        unreadable_lists: true,
        ..Default::default()
    };
    let ServiceDecision::Decorate { primary, .. } = decide(
        &collection,
        &preferences(NotificationPreviewMode::Generic, true),
        &unreadable,
    ) else {
        panic!("decorate");
    };
    assert_eq!(primary.route.group_id_hex, "g1");
}

#[test]
fn a_switched_off_account_is_quiet_and_its_chats_are_not_read() {
    let reads = FakeReads {
        disabled: vec!["me"],
        ..Default::default()
    };
    assert_eq!(
        decide(
            &wake(vec![update("g1", "m1", 1)]),
            &preferences(NotificationPreviewMode::Generic, true),
            &reads
        ),
        ServiceDecision::DeliverQuietly
    );
    assert!(reads.chat_list_reads.borrow().is_empty());
}

#[test]
fn the_report_carries_english_words_and_the_generic_fallback() {
    let primary = crate::notify::projection::make_presentation(
        &update("g1", "m1", 1),
        &|_, _| None,
        NotificationPreviewMode::SenderAndMessage,
    )
    .unwrap();
    let report = WakeReport::decided(
        ServiceDecision::Decorate {
            primary: Box::new(primary),
            additional: Vec::new(),
        },
        Some(4),
    );
    assert_eq!(report.outcome, WakeOutcome::Decorated);
    let shown = report.primary.unwrap();
    assert_eq!(shown.title, "Climbers");
    assert_eq!(shown.body, "Alice: see you at the wall");
    assert_eq!(report.application_badge_count, Some(4));
    assert_eq!(report.fallback_title, "peoples.chat");

    let quiet = WakeReport::decided(ServiceDecision::DeliverQuietly, None);
    assert!(quiet.quiet && quiet.primary.is_none());
    assert_eq!(quiet.outcome, WakeOutcome::Quiet);
}

#[test]
fn a_report_says_nothing_of_its_notifications_in_debug_output() {
    let primary = crate::notify::projection::make_presentation(
        &update("g1", "m1", 1),
        &|_, _| None,
        NotificationPreviewMode::SenderAndMessage,
    )
    .unwrap();
    let notification = WakeNotification::from(primary.clone());
    let report = WakeReport::decided(
        ServiceDecision::Decorate {
            primary: Box::new(primary),
            additional: Vec::new(),
        },
        None,
    );
    let shown = format!("{notification:?} {report:?}");
    for private in ["Climbers", "Alice", "see you at the wall", "g1", "m1", "me"] {
        assert!(!shown.contains(private), "{private} in {shown}");
    }
    assert_eq!(shown, "WakeNotification { .. } WakeReport { .. }");
}

fn options(app_data: &std::path::Path) -> WakeOptions {
    WakeOptions::new(
        app_data.to_owned(),
        testing::config(Vec::new(), MemorySecretStore::default()),
        WakeSource::ApnsNse,
    )
}

#[test]
fn a_wake_never_moves_the_durable_cursor() {
    let folder = tempfile::tempdir().expect("folder");
    assert_eq!(
        options(folder.path()).config.cursor,
        CursorPersistence::Frozen
    );
    assert_eq!(options(folder.path()).max_wait_ms, 8_000);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_wake_with_nothing_to_collect_falls_back_and_frees_the_folder() {
    let folder = tempfile::tempdir().expect("folder");
    let mut options = options(folder.path());
    options.max_wait_ms = 300;
    let report = collect(options).await;
    assert_eq!(report.outcome, WakeOutcome::Fallback);
    assert!(report.primary.is_none() && !report.quiet);
    assert_eq!(report.application_badge_count, Some(0));
    drop(
        MarmotRootRuntimeLease::try_acquire(folder.path().join("Marmot"))
            .expect("the root is free"),
    );
    // A wake writes no preferences of its own.
    assert!(!folder.path().join(FILE_NAME).exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_wake_while_the_app_holds_the_folder_answers_contention() {
    let folder = tempfile::tempdir().expect("folder");
    let root = folder.path().join("Marmot");
    fs::create_dir_all(&root).expect("root");
    let _app = MarmotRootRuntimeLease::try_acquire(&root).expect("the app holds it");
    let report = collect(options(folder.path())).await;
    assert_eq!(report.outcome, WakeOutcome::RuntimeOwnershipContention);
    assert!(report.primary.is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_wake_out_of_budget_expires_and_still_closes() {
    let folder = tempfile::tempdir().expect("folder");
    let mut options = options(folder.path());
    options.budget = Duration::ZERO;
    let report = collect(options).await;
    assert_eq!(report.outcome, WakeOutcome::Expired);
    drop(
        MarmotRootRuntimeLease::try_acquire(folder.path().join("Marmot"))
            .expect("the root is free"),
    );
}
