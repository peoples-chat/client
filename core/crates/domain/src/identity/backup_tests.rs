// SPDX-License-Identifier: AGPL-3.0-only

use serde_json::json;

use super::*;

const ME: &str = "AA11";
const DAY: i64 = 24 * 60 * 60 * 1000;
const NOW: i64 = 1_800_000_000_000;

fn record(real_chat_at: Option<i64>, offered: &[i64]) -> BackupRecord {
    BackupRecord {
        backed_up: None,
        real_chat_at,
        offered: offered.to_vec(),
    }
}

#[test]
fn the_card_is_offered_after_the_first_real_chat_once_more_a_week_later_then_not() {
    let due = |record: BackupRecord| record.card(true, NOW);
    assert!(
        !due(record(None, &[])).due,
        "not before the first real chat"
    );
    assert_eq!(
        due(record(Some(NOW), &[])),
        BackupCard {
            due: true,
            again_at_ms: None
        }
    );
    let waiting = due(record(Some(NOW), &[NOW - 6 * DAY]));
    assert!(!waiting.due);
    assert_eq!(
        waiting.again_at_ms,
        Some(EpochMs(NOW + DAY)),
        "when the week is over"
    );
    assert!(due(record(Some(NOW), &[NOW - 7 * DAY])).due);
    let twice = due(record(Some(NOW), &[NOW - 14 * DAY, NOW - 7 * DAY]));
    assert_eq!(
        twice,
        BackupCard {
            due: false,
            again_at_ms: None
        }
    );
}

#[test]
fn the_card_is_never_offered_once_backed_up_nor_for_a_key_the_device_does_not_hold() {
    let backed_up = BackupRecord {
        backed_up: Some(BackedUp {
            way: BackupWay::File,
            at_ms: EpochMs(NOW),
        }),
        ..record(Some(NOW), &[])
    };
    assert!(!backed_up.card(true, NOW).due);
    assert!(!record(Some(NOW), &[]).card(false, NOW).due);
}

#[test]
fn it_is_kept_per_profile_keeps_the_first_real_chat_and_goes_with_the_profile() {
    let folder = tempfile::tempdir().expect("a folder");
    let store = Backups::in_folder(folder.path());
    assert_eq!(store.of(ME), BackupRecord::default());
    assert!(store.real_chat(ME, NOW).expect("written"));
    assert!(
        !store.real_chat(ME, NOW + DAY).expect("kept"),
        "a later one changes nothing"
    );
    store.offered(ME, NOW).expect("written");
    store
        .backed_up(&ME.to_lowercase(), BackupWay::Code, NOW + 2 * DAY)
        .expect("written");
    let kept = store.of(ME);
    assert_eq!(kept.real_chat_at, Some(NOW));
    assert_eq!(kept.offered, [NOW]);
    assert_eq!(
        kept.backup(),
        ProfileBackup {
            backed_up: Some(BackedUp {
                way: BackupWay::Code,
                at_ms: EpochMs(NOW + 2 * DAY)
            })
        }
    );
    assert_eq!(store.of("bb22"), BackupRecord::default(), "another profile");
    store.forget(ME).expect("forgotten");
    assert_eq!(store.of(ME), BackupRecord::default());
    assert!(!folder.path().join(FILE_NAME).exists(), "nothing is left");
}

#[test]
fn a_file_that_cannot_be_read_knows_nothing_and_is_replaced() {
    let folder = tempfile::tempdir().expect("a folder");
    fs::write(folder.path().join(FILE_NAME), "not json").expect("written");
    let store = Backups::in_folder(folder.path());
    assert_eq!(store.of(ME), BackupRecord::default());
    store.offered(ME, NOW).expect("replaced");
    assert_eq!(store.of(ME).offered, [NOW]);
}

#[test]
fn what_the_web_view_kept_is_taken_once_without_what_does_not_read() {
    let folder = tempfile::tempdir().expect("a folder");
    let store = Backups::in_folder(folder.path());
    let kept = json!({
        "aa11": { "backedUp": { "way": "code", "at": NOW }, "realChatAt": NOW - DAY, "offered": [NOW - DAY, "x"] },
        "bb22": { "backedUp": { "way": "paper", "at": NOW }, "realChatAt": "yesterday", "offered": 3 },
        " ": { "offered": [1] },
    });
    store.import(&kept.to_string()).expect("taken");
    assert_eq!(
        store.of(ME),
        BackupRecord {
            backed_up: Some(BackedUp {
                way: BackupWay::Code,
                at_ms: EpochMs(NOW)
            }),
            real_chat_at: Some(NOW - DAY),
            offered: vec![NOW - DAY],
        }
    );
    assert_eq!(store.of("bb22"), BackupRecord::default());

    // Handed over again after a change here: the record here stays.
    store.offered(ME, NOW).expect("offered");
    store.import(&kept.to_string()).expect("taken again");
    assert_eq!(store.of(ME).offered, [NOW - DAY, NOW]);
    store.import("not json").expect("nothing to take");
}

#[test]
fn they_go_on_the_wire_as_the_page_reads_them() {
    let backup = record(Some(NOW), &[]).backup();
    assert_eq!(
        serde_json::to_value(backup).expect("json"),
        json!({ "backedUp": null })
    );
    let card = record(Some(NOW), &[NOW]).card(true, NOW);
    assert_eq!(
        serde_json::to_value(card).expect("json"),
        json!({ "due": false, "againAtMs": NOW + 7 * DAY })
    );
    let way: BackupWay = serde_json::from_value(json!("file")).expect("a way");
    assert_eq!(way, BackupWay::File);
}
