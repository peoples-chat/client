// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): the tests of core/src/radio_store.rs, core/src/vault.rs and
// core/src/private_file.rs. Brian allowed taking the radio code from main (2026-12-03). White Noise has no radio.

use super::*;

const ACCOUNT: &str = "abababababababababababababababababababababababababababababababab";

fn account() -> AccountSummary {
    AccountSummary {
        label: ACCOUNT.to_owned(),
        account_id_hex: ACCOUNT.to_owned(),
        local_signing: true,
        external_signing: false,
        signed_out: false,
        unlinked: false,
    }
}

fn secret(byte: u8) -> AccountSecret {
    Zeroizing::new([byte; 32])
}

fn open(folder: &Path) -> RadioStore {
    RadioStore::open(folder, &account(), &secret(7))
}

/// The number, key and counter of the next packet in the chat `a`.
fn take(store: &RadioStore) -> (u64, [u8; 32], u64) {
    let sending = store.take_counter("a", Mesh::MeshCore).unwrap().unwrap();
    (sending.number, *sending.key, sending.counter)
}

fn received(id: &str, text: Option<&str>) -> RadioMessage {
    RadioMessage {
        chat_id: "chat".to_owned(),
        id: id.to_owned(),
        outgoing: false,
        sender: "aa".repeat(32),
        text: text.map(str::to_owned),
        sent_at: 1_795_300_000_000,
        key_number: Some(1),
        counter: Some(0),
        kept_at: 1_795_300_000_100,
        deleted: false,
        expires_at: None,
        expired: false,
        ack: None,
        retry_acks: Vec::new(),
        confirmed: false,
        confirm_by: None,
        timed_out: false,
        read: false,
        hops: None,
        snr_quarter_db: None,
        confirmed_at: None,
    }
}

/// A message sent by radio with the confirmation code `ack`.
fn sent(id: &str, ack: &str, confirm_by: u64) -> RadioMessage {
    RadioMessage::sent(
        "chat",
        id,
        ACCOUNT,
        1_795_300_000_000,
        (1, 0),
        ack.to_owned(),
        confirm_by,
        1_795_300_000_100,
    )
}

#[test]
fn a_retry_or_a_late_confirmation_still_confirms() {
    let folder = tempfile::tempdir().unwrap();
    let store = open(folder.path());
    let first = sent("m1", "0001", 1_000);
    assert!(first.awaits_confirmation() && first.text.is_none());
    store.add_message(first).unwrap();
    assert!(store.retried("m1", "0002".to_owned(), 2_000).unwrap());
    let retried = store.message("m1").unwrap();
    assert_eq!(retried.retry_acks, vec!["0002".to_owned()]);
    assert_eq!(retried.confirm_by, Some(2_000));
    // The retry's code confirms it, and when it came is kept (#1081).
    assert_eq!(store.message("m1").unwrap().confirmed_at, None);
    assert!(store.confirm("0002", 1_500).unwrap().unwrap().confirmed);
    assert_eq!(store.message("m1").unwrap().confirm_by, None);
    assert_eq!(store.message("m1").unwrap().confirmed_at, Some(1_500));
    // Nothing more happens to a confirmed message.
    assert!(!store.retried("m1", "0003".to_owned(), 3_000).unwrap());
    assert_eq!(store.time_out("m1").unwrap(), None);
    assert_eq!(store.confirm("0002", 1_600).unwrap(), None);
    assert_eq!(store.message("m1").unwrap().confirmed_at, Some(1_500));

    // A message that timed out stays so across a restart, and its confirmation still counts when it comes late.
    store.add_message(sent("m2", "0004", 1_000)).unwrap();
    let timed_out = store.time_out("m2").unwrap().unwrap();
    assert!(timed_out.timed_out && !timed_out.confirmed);
    assert_eq!(store.time_out("m2").unwrap(), None);
    assert!(!store.retried("m2", "0005".to_owned(), 3_000).unwrap());
    let reopened = open(folder.path());
    assert!(reopened.message("m2").unwrap().timed_out);
    let late = reopened.confirm("0004", 9_000).unwrap().unwrap();
    assert!(late.confirmed && late.timed_out);
    assert_eq!(
        open(folder.path()).message("m2").unwrap().confirmed_at,
        Some(9_000)
    );

    // A received message has no code, and unknown messages change nothing.
    reopened.add_message(received("m3", Some("hi"))).unwrap();
    assert_eq!(reopened.time_out("m3").unwrap(), None);
    assert!(!reopened.retried("m9", "0006".to_owned(), 3_000).unwrap());
    assert_eq!(reopened.time_out("m9").unwrap(), None);
    assert_eq!(reopened.confirm("ffff", 9_000).unwrap(), None);
}

#[test]
fn after_a_restart_overdue_confirmations_time_out() {
    let folder = tempfile::tempdir().unwrap();
    let store = open(folder.path());
    store.add_message(sent("overdue", "0001", 1_000)).unwrap();
    store.add_message(sent("awaited", "0002", 5_000)).unwrap();
    store.add_message(sent("confirmed", "0004", 1_000)).unwrap();
    store.confirm("0004", 1_500).unwrap();
    store.add_message(received("received", Some("hi"))).unwrap();

    let awaited = store.after_restart(2_000).unwrap();
    assert_eq!(
        awaited.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
        ["awaited"]
    );
    let reopened = open(folder.path());
    let timed_out = |id: &str| reopened.message(id).unwrap().timed_out;
    assert!(timed_out("overdue"));
    assert!(!timed_out("awaited") && !timed_out("confirmed") && !timed_out("received"));
}

#[test]
fn logs_transmissions_and_counts_the_last_hour_of_airtime() {
    const HOUR: u64 = AIRTIME_WINDOW_MS;
    let folder = tempfile::tempdir().unwrap();
    let store = open(folder.path());
    let sent = |at: u64, airtime_ms: u64, reason: TransmissionReason| Transmission {
        at,
        bytes: 70,
        airtime_ms,
        reason,
    };
    assert_eq!(store.airtime_used(HOUR), (0, None));
    store
        .log_transmission(sent(HOUR, 700, TransmissionReason::Message), HOUR)
        .unwrap();
    store
        .log_transmission(
            sent(HOUR + 1_000, 1_600, TransmissionReason::Retry),
            HOUR + 1_000,
        )
        .unwrap();
    assert_eq!(store.airtime_used(HOUR + 2_000), (2_300, Some(2 * HOUR)));
    // An hour on, the first drops out of the count, and frees its airtime.
    assert_eq!(
        store.airtime_used(2 * HOUR),
        (1_600, Some(2 * HOUR + 1_000))
    );
    assert_eq!(store.airtime_used(2 * HOUR + 1_000), (0, None));

    // The log stays across a restart, sealed with the rest, for two days.
    let bytes = std::fs::read(store.path()).unwrap();
    assert!(!bytes.windows(5).any(|window| window == b"retry"));
    let reopened = open(folder.path());
    assert_eq!(reopened.transmissions_since(0).len(), 2);
    assert_eq!(
        reopened.transmissions_since(HOUR + 1),
        vec![sent(HOUR + 1_000, 1_600, TransmissionReason::Retry)]
    );
    reopened
        .log_transmission(sent(50 * HOUR, 700, TransmissionReason::Message), 50 * HOUR)
        .unwrap();
    assert_eq!(
        reopened.transmissions_since(0),
        vec![sent(50 * HOUR, 700, TransmissionReason::Message)]
    );
}

#[test]
fn own_keys_and_their_counters_survive_restarts() {
    let folder = tempfile::tempdir().unwrap();
    let store = open(folder.path());
    let first = store.new_own_key("a", Mesh::MeshCore, 1_000).unwrap();
    assert_eq!(
        (first.number, first.made_at, first.published),
        (1, 1_000, false)
    );
    // Nothing is sealed with a key the chat's state doesn't have.
    assert!(store.take_counter("a", Mesh::MeshCore).unwrap().is_none());
    assert!(!store.set_published("a", Mesh::MeshCore, 2).unwrap());
    assert!(store.take_counter("a", Mesh::MeshCore).unwrap().is_none());
    assert!(store.set_published("a", Mesh::MeshCore, 1).unwrap());
    assert!(!store.set_published("a", Mesh::MeshCore, 1).unwrap());
    assert_eq!(take(&store), (1, *first.key, 0));
    assert_eq!(take(&store), (1, *first.key, 1));

    // The same key and the next counter after a restart: the counter was kept before it was handed out.
    let reopened = open(folder.path());
    let kept = reopened.own_key("a", Mesh::MeshCore).unwrap();
    assert_eq!(
        (*kept.key, kept.number, kept.published),
        (*first.key, 1, true)
    );
    assert_eq!(take(&reopened), (1, *first.key, 2));

    // Another mesh, or another chat, has a key of its own.
    let other = reopened.new_own_key("a", Mesh::Meshtastic, 2_000).unwrap();
    assert_ne!(*other.key, *first.key);
    assert_eq!(other.number, 1);
    assert!(reopened.own_key("b", Mesh::MeshCore).is_none());

    // A new key has the next number, starts at counter 0 once published, and is made later even with the clock gone
    // back.
    let second = reopened.new_own_key("a", Mesh::MeshCore, 500).unwrap();
    assert_eq!((second.number, second.made_at), (2, 1_001));
    assert_ne!(*second.key, *first.key);
    assert!(
        reopened
            .take_counter("a", Mesh::MeshCore)
            .unwrap()
            .is_none()
    );
    reopened.set_published("a", Mesh::MeshCore, 2).unwrap();
    assert_eq!(take(&reopened), (2, *second.key, 0));
}

#[test]
fn a_damaged_file_means_new_keys() {
    let folder = tempfile::tempdir().unwrap();
    let store = open(folder.path());
    let first = store.new_own_key("a", Mesh::MeshCore, 1_000).unwrap();
    let path = folder.path().join(STORE_FILE);
    let mut bytes = std::fs::read(&path).unwrap();
    let last = bytes.len() - 1;
    bytes[last] ^= 1;
    std::fs::write(&path, &bytes).unwrap();

    let reopened = open(folder.path());
    assert!(folder.path().join(DAMAGED_FILE).exists());
    assert!(!path.exists());
    // The counters are lost, and the key with them, so no nonce repeats.
    assert!(reopened.own_key("a", Mesh::MeshCore).is_none());
    let next = reopened.new_own_key("a", Mesh::MeshCore, 2_000).unwrap();
    assert_ne!(*next.key, *first.key);
    // Too short to be a store at all.
    std::fs::write(&path, b"PCRADIO").unwrap();
    assert!(open(folder.path()).own_key("a", Mesh::MeshCore).is_none());
}

#[test]
fn the_file_is_sealed_with_a_key_from_the_account_secret() {
    let folder = tempfile::tempdir().unwrap();
    let store = open(folder.path());
    let own = store
        .new_own_key("chat-with-bea", Mesh::MeshCore, 1_000)
        .unwrap();
    let contact = new_radio_key();
    store
        .set_contact_key(
            "chat-with-bea",
            &"bb".repeat(32),
            Mesh::MeshCore,
            Some(ContactKey {
                key: contact.clone(),
                number: 3,
                made_at: 900,
            }),
            1_000,
        )
        .unwrap();
    store
        .add_message(RadioMessage {
            chat_id: "chat-with-bea".to_owned(),
            ..received("m1", Some("Meet at the old mill"))
        })
        .unwrap();

    let bytes = std::fs::read(folder.path().join(STORE_FILE)).unwrap();
    assert_eq!(&bytes[..MAGIC.len()], MAGIC);
    let text = String::from_utf8_lossy(&bytes);
    for secret in [
        "old mill".to_owned(),
        "chat-with-bea".to_owned(),
        "bb".repeat(32),
        hex::encode(own.key.as_slice()),
        hex::encode(contact.as_slice()),
    ] {
        assert!(!text.contains(&secret), "{secret} is in the file");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(folder.path().join(STORE_FILE))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    // The same secret opens it again, with a fresh nonce on every write.
    let reopened = open(folder.path());
    assert_eq!(
        reopened.message("m1").unwrap().text.as_deref(),
        Some("Meet at the old mill")
    );
    assert_eq!(
        reopened
            .receiving_keys("chat-with-bea", Mesh::MeshCore, 1_000)
            .len(),
        1
    );
    reopened.drop_text("m1").unwrap();
    reopened.add_message(received("m2", None)).unwrap();
    let again = std::fs::read(folder.path().join(STORE_FILE)).unwrap();
    assert_eq!(
        again[..HEADER_BYTES],
        bytes[..HEADER_BYTES],
        "the salt stays"
    );
    assert_ne!(
        again[HEADER_BYTES..HEADER_BYTES + NONCE_BYTES],
        bytes[HEADER_BYTES..HEADER_BYTES + NONCE_BYTES]
    );

    // Another account's secret, or the same secret for another account, opens nothing.
    let other = RadioStore::open(folder.path(), &account(), &secret(8));
    assert!(other.message("m1").is_none());
    assert!(folder.path().join(DAMAGED_FILE).exists());
}

#[test]
fn another_account_cannot_open_it() {
    let folder = tempfile::tempdir().unwrap();
    open(folder.path())
        .add_message(received("m1", Some("Hello")))
        .unwrap();
    let mut someone_else = account();
    someone_else.label = "cd".repeat(32);
    let other = RadioStore::open(folder.path(), &someone_else, &secret(7));
    assert!(other.message("m1").is_none());
}

#[test]
fn a_leftover_temporary_file_is_removed() {
    let folder = tempfile::tempdir().unwrap();
    std::fs::write(folder.path().join(TEMPORARY_FILE), b"half written").unwrap();
    let store = open(folder.path());
    assert!(!folder.path().join(TEMPORARY_FILE).exists());
    store.add_message(received("m1", Some("Hello"))).unwrap();
    assert!(!folder.path().join(TEMPORARY_FILE).exists());
    store.clear().unwrap();
    assert!(!folder.path().join(STORE_FILE).exists());
    assert!(open(folder.path()).message("m1").is_none());
}

/// A contact's record on `mesh` with a new key, number `number`, made at `number` seconds.
fn contact_key(number: u64) -> ContactKey {
    ContactKey {
        key: new_radio_key(),
        number,
        made_at: number * 1_000,
    }
}

fn numbers(store: &RadioStore, mesh: Mesh, now_ms: u64) -> Vec<(u64, Option<u32>)> {
    store
        .receiving_keys("a", mesh, now_ms)
        .iter()
        .map(|key| (key.number, key.replaced_at))
        .collect()
}

const BEA: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

#[test]
fn a_contacts_old_keys_open_for_a_while_and_only_four_are_kept() {
    let folder = tempfile::tempdir().unwrap();
    let store = open(folder.path());
    // Nothing to forget for a chat without keys.
    assert!(
        !store
            .set_contact_key("a", BEA, Mesh::MeshCore, None, 0)
            .unwrap()
    );
    assert!(
        store
            .set_contact_key("a", BEA, Mesh::MeshCore, Some(contact_key(1)), 1_000)
            .unwrap()
    );
    // The same again changes nothing.
    let same = store
        .receiving_keys("a", Mesh::MeshCore, 1_000)
        .remove(0)
        .key;
    let again = ContactKey {
        key: same,
        number: 1,
        made_at: 1_000,
    };
    assert!(
        !store
            .set_contact_key("a", BEA, Mesh::MeshCore, Some(again), 1_500)
            .unwrap()
    );
    assert_eq!(numbers(&store, Mesh::MeshCore, 2_000), [(1, None)]);

    // A newer record: the old key opens what was sent before the newer one was made, for ten minutes from when this
    // device got it.
    store
        .set_contact_key("a", BEA, Mesh::MeshCore, Some(contact_key(2)), 5_000)
        .unwrap();
    assert_eq!(
        numbers(&store, Mesh::MeshCore, 5_000),
        [(1, Some(2)), (2, None)]
    );
    assert_eq!(
        numbers(&store, Mesh::MeshCore, 5_000 + OLD_KEY_GRACE_MS),
        [(2, None)]
    );
    // Another mesh is apart.
    assert!(numbers(&store, Mesh::Meshtastic, 5_000).is_empty());

    for number in 3..=6 {
        store
            .set_contact_key("a", BEA, Mesh::MeshCore, Some(contact_key(number)), 6_000)
            .unwrap();
    }
    // Four kept: the oldest replaced ones went. Across a restart too.
    let reopened = open(folder.path());
    let kept: Vec<u64> = numbers(&reopened, Mesh::MeshCore, 6_000)
        .iter()
        .map(|(number, _)| *number)
        .collect();
    assert_eq!(kept, [3, 4, 5, 6]);

    // No record any more: the current key is replaced too.
    reopened
        .set_contact_key("a", BEA, Mesh::MeshCore, None, 7_000)
        .unwrap();
    assert!(
        numbers(&reopened, Mesh::MeshCore, 7_000)
            .iter()
            .all(|(_, replaced)| replaced.is_some())
    );
    assert!(numbers(&reopened, Mesh::MeshCore, 7_000 + OLD_KEY_GRACE_MS).is_empty());
    assert!(
        reopened
            .chat_keys(Mesh::MeshCore, 7_000 + OLD_KEY_GRACE_MS)
            .is_empty()
    );
}

#[test]
fn a_key_of_its_own_is_never_a_contacts_and_another_contact_starts_afresh() {
    let folder = tempfile::tempdir().unwrap();
    let store = open(folder.path());
    let own = store.new_own_key("a", Mesh::MeshCore, 1_000).unwrap();
    let reflected = ContactKey {
        key: own.key.clone(),
        number: own.number,
        made_at: own.made_at,
    };
    assert!(
        !store
            .set_contact_key("a", BEA, Mesh::MeshCore, Some(reflected), 1_000)
            .unwrap()
    );
    assert!(store.chat_keys(Mesh::MeshCore, 1_000).is_empty());

    store
        .set_contact_key("a", BEA, Mesh::MeshCore, Some(contact_key(1)), 1_000)
        .unwrap();
    let chats = store.chat_keys(Mesh::MeshCore, 1_000);
    assert_eq!(
        (chats[0].chat_id.as_str(), chats[0].contact.as_str()),
        ("a", BEA)
    );
    let cai = "cc".repeat(32);
    store
        .set_contact_key("a", &cai, Mesh::MeshCore, Some(contact_key(9)), 2_000)
        .unwrap();
    let chats = store.chat_keys(Mesh::MeshCore, 2_000);
    assert_eq!(chats[0].contact, cai);
    assert_eq!(
        chats[0]
            .keys
            .iter()
            .map(|key| key.number)
            .collect::<Vec<_>>(),
        [9]
    );
}

#[test]
fn messages_are_kept_once_and_lose_their_text_but_not_their_id() {
    let folder = tempfile::tempdir().unwrap();
    let store = open(folder.path());
    assert!(
        store
            .add_message(RadioMessage {
                expires_at: Some(2_000),
                ..received("timed", Some("Hello"))
            })
            .unwrap()
    );
    assert!(
        store
            .add_message(received("pruned", Some("Hello")))
            .unwrap()
    );
    assert!(store.add_message(received("kept", Some("Hello"))).unwrap());
    assert!(
        store
            .add_message(received("deleted", Some("Meet at the old mill")))
            .unwrap()
    );
    // Once per id.
    assert!(!store.add_message(received("kept", Some("Again"))).unwrap());
    assert_eq!(store.messages_in("chat").len(), 4);
    assert!(store.messages_in("other").is_empty());
    assert_eq!(store.next_expiry(), Some(2_000));

    // Not yet.
    assert!(store.expire(1_999, &[]).unwrap().is_empty());
    let expired = store.expire(2_000, &["pruned".to_owned()]).unwrap();
    let ids: Vec<&str> = expired.iter().map(|m| m.id.as_str()).collect();
    assert_eq!(ids, ["timed", "pruned"]);
    assert!(
        store
            .expire(3_000, &["pruned".to_owned()])
            .unwrap()
            .is_empty()
    );
    assert_eq!(store.next_expiry(), None);

    // Deleted for everyone by its sender.
    assert!(store.forget_text("deleted").unwrap());
    assert!(!store.forget_text("deleted").unwrap());
    assert!(!store.forget_text("unknown").unwrap());
    // The relay copy came.
    assert!(store.drop_text("kept").unwrap());
    assert!(!store.drop_text("kept").unwrap());

    let reopened = open(folder.path());
    assert!(reopened.messages_with_text().is_empty());
    for id in ["timed", "pruned", "kept", "deleted"] {
        let message = reopened.message(id).unwrap();
        assert!(!message.holds_text(), "{id}");
        assert_eq!(
            (message.key_number, message.counter),
            (Some(1), Some(0)),
            "{id}"
        );
        // The id still catches a replay.
        assert!(
            !reopened.add_message(received(id, Some("Again"))).unwrap(),
            "{id}"
        );
    }
    assert!(reopened.message("deleted").unwrap().deleted);
    assert!(reopened.message("timed").unwrap().expired);
}

#[test]
fn the_store_lives_in_the_accounts_folder_and_goes_with_it() {
    let root = tempfile::tempdir().unwrap();
    let home = AccountHome::open(root.path());
    home.create_account("ada").unwrap();
    let store = RadioStore::open_for_account(&home, "ada").unwrap();
    assert_eq!(store.path(), home.account_dir("ada").join(STORE_FILE));
    store.add_message(received("m1", Some("Hello"))).unwrap();
    assert!(store.path().exists());
    // Opened again, as at the next start.
    let again = RadioStore::open_for_account(&home, "ada").unwrap();
    assert_eq!(again.message("m1").unwrap().text.as_deref(), Some("Hello"));

    // Another account of the same device has a store of its own, which can't read this one.
    home.create_account("bea").unwrap();
    let bea = home.account("bea").unwrap();
    let bea_secret = account_secret(&home, &bea).unwrap();
    assert!(
        RadioStore::open(&home.account_dir("ada"), &bea, &bea_secret)
            .message("m1")
            .is_none()
    );

    home.remove_account("ada").unwrap();
    assert!(!home.account_dir("ada").join(STORE_FILE).exists());
    assert!(matches!(
        RadioStore::open_for_account(&home, "ada"),
        Err(StoreError::Account(_))
    ));
}

#[test]
fn an_account_without_a_secret_has_no_store() {
    let root = tempfile::tempdir().unwrap();
    let home = AccountHome::open(root.path());
    let public = AccountSummary {
        local_signing: false,
        ..account()
    };
    assert!(matches!(
        account_secret(&home, &public),
        Err(StoreError::NoSecret)
    ));
}

// The records in the chats' state (#1028).

fn members(bea_devices: u32) -> Members {
    vec![(ACCOUNT.to_owned(), 1), (BEA.to_owned(), bea_devices)]
}

fn radio(mesh: Mesh, sf: u8) -> RecordedRadio {
    let info = crate::radio::RadioInfo {
        mesh,
        public_key: "a1".repeat(32),
        name: "Ada's radio".to_owned(),
        settings: crate::radio::RadioSettings {
            spreading_factor: sf,
            ..crate::radio::MOCK_SETTINGS
        },
        firmware: None,
        model: None,
        meshtastic: (mesh == Mesh::Meshtastic).then_some(crate::radio::MeshtasticInfo {
            node_num: 7,
            preset: None,
            region: None,
        }),
    };
    RecordedRadio::new(&info)
}

/// Brings the chat `a`'s records up to date and notes that its state has them.
fn publish(store: &RadioStore, radio: &RecordedRadio, devices: u32, now_ms: u64) -> OwnRecord {
    store
        .keep_own_records("a", BEA, Some(radio), Some(&members(devices)), now_ms)
        .unwrap();
    let component = store.own_component("a").unwrap();
    store.set_component_published("a", &component).unwrap();
    store
        .own_record("a", Mesh::from_name(&radio.mesh).unwrap())
        .unwrap()
}

fn contact_record(number: u64) -> Value {
    let record = RadioRecord::new(
        &radio(Mesh::MeshCore, 8),
        &new_radio_key(),
        number,
        number * 1_000_000,
    );
    serde_json::to_value(record).unwrap()
}

#[test]
fn the_members_a_device_last_read_survive_restarts() {
    let folder = tempfile::tempdir().unwrap();
    let store = open(folder.path());
    assert_eq!(store.seen_members("a"), None);
    store.note_members("a", &members(2)).unwrap();
    // Noted without any record of this device's: a device without a radio notes them too (#167).
    assert!(!store.has_own_records("a"));
    let reopened = open(folder.path());
    assert_eq!(reopened.seen_members("a"), Some(members(2)));
    reopened.note_members("a", &members(1)).unwrap();
    assert_eq!(open(folder.path()).seen_members("a"), Some(members(1)));
}

#[test]
fn own_records_survive_restarts_and_change_with_the_members_and_the_radio() {
    let folder = tempfile::tempdir().unwrap();
    let store = open(folder.path());
    let meshcore = radio(Mesh::MeshCore, 8);
    store
        .keep_own_records("a", BEA, Some(&meshcore), Some(&members(1)), 1_000)
        .unwrap();
    let first = store.own_record("a", Mesh::MeshCore).unwrap();
    assert_eq!(
        (first.record.rkn, first.record.at, first.published),
        (1, 1_000, false)
    );
    // Only what the component holds makes it published.
    assert!(!store.set_component_published("a", b"[]").unwrap());
    assert!(store.take_counter("a", Mesh::MeshCore).unwrap().is_none());
    publish(&store, &meshcore, 1, 1_000);
    assert_eq!(take(&store).2, 0);

    // The same record, key and next counter after a restart; the chat's contact is known.
    let reopened = open(folder.path());
    assert_eq!(publish(&reopened, &meshcore, 1, 2_000).record, first.record);
    assert_eq!(take(&reopened).2, 1);
    assert_eq!(
        reopened.known_chats().get("a").map(String::as_str),
        Some(BEA)
    );

    // Another mesh has a record of its own; both are in the component, one per mesh.
    let meshtastic = publish(&reopened, &radio(Mesh::Meshtastic, 11), 1, 2_000);
    assert_ne!(meshtastic.record.rk, first.record.rk);
    let component = crate::radio::decode_component(&reopened.own_component("a").unwrap());
    assert_eq!(component.len(), 2);

    // The members change: a new key on every mesh, made later even with the clock gone back.
    reopened
        .keep_own_records("a", BEA, None, Some(&members(2)), 500)
        .unwrap();
    for mesh in [Mesh::MeshCore, Mesh::Meshtastic] {
        let after = reopened.own_record("a", mesh).unwrap();
        assert_eq!(after.record.rkn, 2, "{mesh:?}");
        assert!(after.record.at > 1_000, "{mesh:?}");
        assert!(!after.published, "{mesh:?}");
    }
    // New settings, also while the members can't be read.
    reopened
        .keep_own_records("a", BEA, Some(&radio(Mesh::MeshCore, 7)), None, 4_000)
        .unwrap();
    let after = reopened.own_record("a", Mesh::MeshCore).unwrap();
    assert_eq!((after.record.rkn, after.record.sf), (3, 7));
    // A chat whose members can't be read gets no first record.
    reopened
        .keep_own_records("b", BEA, Some(&meshcore), None, 5_000)
        .unwrap();
    assert!(!reopened.has_own_records("b"));
}

#[test]
fn a_contacts_records_give_their_keys_and_their_radio() {
    let folder = tempfile::tempdir().unwrap();
    let store = open(folder.path());
    let first = contact_record(1);
    assert!(
        store
            .set_contact_records("a", BEA, vec![first.clone()], 100)
            .unwrap()
    );
    assert!(
        !store
            .set_contact_records("a", BEA, vec![first.clone()], 100)
            .unwrap()
    );
    assert_eq!(numbers(&store, Mesh::MeshCore, 100), vec![(1, None)]);
    let radios = store.contact_radios(BEA);
    assert_eq!(radios.len(), 1);
    assert_eq!(radios[0].key(), "a1".repeat(32));
    assert_eq!(
        store.contact_with_radio(&"A1".repeat(32)).as_deref(),
        Some(BEA)
    );
    assert_eq!(store.contacts_with_records().len(), 1);

    // The record goes (an empty component): its key is replaced, and opens what is on the way for a while.
    assert!(
        store
            .set_contact_records("a", BEA, Vec::new(), 5_000)
            .unwrap()
    );
    assert_eq!(numbers(&store, Mesh::MeshCore, 5_000), vec![(1, Some(5))]);
    assert!(store.contact_radios(BEA).is_empty());
    // It comes back: current again.
    store
        .set_contact_records("a", BEA, vec![first], 6_000)
        .unwrap();
    let reopened = open(folder.path());
    assert_eq!(
        numbers(&reopened, Mesh::MeshCore, u64::MAX / 2),
        vec![(1, None)]
    );
    assert!(reopened.contact_record("a", Mesh::MeshCore).is_some());
}

#[test]
fn an_exposed_key_is_never_used_or_accepted_again() {
    let folder = tempfile::tempdir().unwrap();
    let store = open(folder.path());
    let meshcore = radio(Mesh::MeshCore, 8);
    for chat in ["a", "b"] {
        store
            .keep_own_records(chat, BEA, Some(&meshcore), Some(&members(1)), 1_000)
            .unwrap();
        let component = store.own_component(chat).unwrap();
        store.set_component_published(chat, &component).unwrap();
    }
    let own = |store: &RadioStore, chat: &str| store.own_record(chat, Mesh::MeshCore).unwrap();
    let (in_a, in_b) = (own(&store, "a"), own(&store, "b"));
    let contacts = contact_record(1);
    store
        .set_contact_records("a", BEA, vec![contacts.clone()], 100)
        .unwrap();
    let in_state = vec![contacts["rk"].as_str().unwrap().to_owned()];

    let others = ["b".to_owned()];
    assert!(store.expose("a", &in_state, &others, 2_000).unwrap());
    for (chat, before) in [("a", &in_a), ("b", &in_b)] {
        let after = own(&store, chat);
        assert_ne!(after.record.rk, before.record.rk, "{chat}");
        assert_eq!(after.record.rkn, before.record.rkn + 1, "{chat}");
        assert!(!after.published, "{chat}");
    }
    assert!(store.receiving_keys("a", Mesh::MeshCore, 2_000).is_empty());
    assert!(store.contact_records("a").is_empty());

    // Once only, also after a restart and with the old keys still in the chat's state.
    let reopened = open(folder.path());
    let rotated = own(&reopened, "b");
    assert!(!reopened.expose("a", &in_state, &others, 3_000).unwrap());
    assert_eq!(own(&reopened, "b"), rotated);
    // Refused wherever it comes back; a new one is taken.
    for chat in ["a", "b"] {
        reopened
            .set_contact_records(chat, BEA, vec![contacts.clone()], 4_000)
            .unwrap();
        assert!(
            reopened
                .receiving_keys(chat, Mesh::MeshCore, 4_000)
                .is_empty()
        );
        assert!(reopened.contact_record(chat, Mesh::MeshCore).is_none());
    }
    reopened
        .set_contact_records("a", BEA, vec![contact_record(2)], 4_000)
        .unwrap();
    assert_eq!(numbers(&reopened, Mesh::MeshCore, 4_000), vec![(2, None)]);
}

#[test]
fn the_share_switch_and_the_radios_contacts_survive_restarts() {
    let folder = tempfile::tempdir().unwrap();
    let store = open(folder.path());
    let meshcore = radio(Mesh::MeshCore, 8);
    let first = publish(&store, &meshcore, 1, 1_000);
    assert!(store.sharing());

    assert!(store.set_sharing(false, 2_000).unwrap());
    assert!(!store.set_sharing(false, 2_000).unwrap());
    assert_eq!(store.own_component("a"), Some(Vec::new()));
    assert!(store.take_counter("a", Mesh::MeshCore).unwrap().is_none());
    // Nothing is published while off, even what the state had.
    let records = crate::radio::encode_component([&first.record]);
    assert!(!store.set_component_published("a", &records).unwrap());

    let entry = LoadedContact {
        key: "b1".repeat(32),
        name: "Bea's radio".to_owned(),
        added: true,
    };
    store
        .set_loaded_contact(&"A1".repeat(32), BEA, Some(entry.clone()))
        .unwrap();
    let reopened = open(folder.path());
    assert!(!reopened.sharing());
    assert_eq!(
        reopened.loaded_contacts(&"a1".repeat(32)).get(BEA),
        Some(&entry)
    );
    reopened
        .set_loaded_contact(&"a1".repeat(32), BEA, None)
        .unwrap();
    assert!(reopened.loaded_contacts(&"a1".repeat(32)).is_empty());

    // On again: a new key, published once the state has it.
    assert!(reopened.set_sharing(true, 3_000).unwrap());
    let again = publish(&reopened, &meshcore, 1, 3_000);
    assert_eq!(again.record.rkn, first.record.rkn + 1);
    assert_ne!(again.record.rk, first.record.rk);
    assert!(again.published);
}

#[test]
fn the_in_range_switch_is_off_until_turned_on_and_survives_restarts() {
    let folder = tempfile::tempdir().unwrap();
    let store = open(folder.path());
    assert!(!store.in_range_notices(), "off unless turned on");
    assert!(store.set_in_range_notices(true).unwrap());
    assert!(!store.set_in_range_notices(true).unwrap());
    let reopened = open(folder.path());
    assert!(reopened.in_range_notices());
    assert!(reopened.set_in_range_notices(false).unwrap());
    assert!(!open(folder.path()).in_range_notices());
}
