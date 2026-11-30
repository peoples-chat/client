//! Issue #195: the core gives each contact's key as an npub next to the hex key, the same npub
//! the other person's own Profile shows, wherever a contact appears.

mod support;

use std::collections::BTreeMap;

use nostr_sdk::prelude::{PublicKey, ToBech32};
use peoples_chat_core::interface::Contact;
use serde_json::Value;
use support::{Phone, TestRelay, WAIT, next_invitation};

const FIXTURE: &str = include_str!("fixtures/interface.json");
const CORE_INTERFACE: &str = include_str!("../../docs/core-interface.md");

/// Every object in `json` under a key that holds a contact.
fn contacts_in<'a>(json: &'a Value, found: &mut Vec<&'a Value>) {
    match json {
        Value::Object(fields) => {
            for (name, value) in fields {
                match name.as_str() {
                    "contact" | "from" => found.push(value),
                    "contacts" => found.extend(value.as_array().unwrap()),
                    _ => contacts_in(value, found),
                }
            }
        }
        Value::Array(items) => items.iter().for_each(|item| contacts_in(item, found)),
        _ => {}
    }
}

#[test]
fn issue_195_the_shared_fixture_gives_each_contact_its_npub() {
    let fixture: Value = serde_json::from_str(FIXTURE).unwrap();
    let mut contacts = Vec::new();
    contacts_in(&fixture, &mut contacts);
    assert_eq!(contacts.len(), 8);

    let npubs = |of: fn(&Value) -> String| -> BTreeMap<String, String> {
        contacts
            .iter()
            .map(|contact| {
                let key = contact["publicKey"].as_str().unwrap().to_owned();
                (key, of(contact))
            })
            .collect()
    };
    let given = npubs(|contact| contact["npub"].as_str().unwrap_or_default().to_owned());
    let expected = npubs(|contact| {
        PublicKey::from_hex(contact["publicKey"].as_str().unwrap())
            .unwrap()
            .to_bech32()
            .unwrap()
    });
    assert_eq!(given, expected);
    // The map above keeps one npub per key: each contact has that one.
    for contact in contacts {
        let contact: Contact = serde_json::from_value(contact.clone()).unwrap();
        assert_eq!(contact.npub, expected[&contact.public_key]);
    }
}

#[test]
fn issue_195_the_docs_list_the_npub_of_a_contact() {
    assert!(CORE_INTERFACE.contains("| `Contact` | `publicKey` (hex), `npub`, `name`,"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_195_a_contacts_npub_is_the_one_on_their_own_profile() {
    let _turn = support::take_turn().await;
    let relay = TestRelay::start().await;
    let url = relay.url();
    let ada_phone = Phone::new("ada-195", &url);
    let bea_phone = Phone::new("bea-195", &url);
    let ada = ada_phone.start().await;
    let bea = bea_phone.start().await;
    let ada_account = ada.create_account("Ada Lund").await.unwrap();
    let bea_account = bea.create_account("Bea Holm").await.unwrap();
    ada.wait_until_published(WAIT).await.unwrap();
    bea.wait_until_published(WAIT).await.unwrap();
    let mut bea_events = bea.subscribe();

    // The profile a link, code or key opens, whichever form the key came in.
    for link in [
        &bea_account.share_link,
        &bea_account.invite_link,
        &bea_account.public_key,
    ] {
        let found = ada.preview_invite(link).await.unwrap();
        assert_eq!(found.npub, bea_account.npub, "{link}");
        assert_eq!(found.public_key, bea_account.public_key, "{link}");
    }

    // A saved contact, a chat, and the invitation the other person gets.
    let saved = ada.save_contact(&bea_account.share_link).await.unwrap();
    assert_eq!(saved.npub, bea_account.npub);
    let chat = ada.add_contact(&bea_account.share_link).await.unwrap();
    assert_eq!(chat.contact.npub, bea_account.npub);
    let invitation = next_invitation(&mut bea_events).await;
    assert_eq!(invitation.from.npub, ada_account.npub);
    let accepted = bea.accept_invitation(&invitation.id).await.unwrap();
    assert_eq!(accepted.contact.npub, ada_account.npub);

    // Contacts and chats have it after a restart too.
    ada.close().await.unwrap();
    drop(ada);
    let ada = ada_phone.start().await;
    let snapshot = ada.snapshot();
    assert_eq!(snapshot.contacts[0].npub, bea_account.npub);
    assert_eq!(snapshot.chats[0].contact.npub, bea_account.npub);
    ada.close().await.unwrap();
    bea.close().await.unwrap();
}
