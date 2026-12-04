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
    }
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
