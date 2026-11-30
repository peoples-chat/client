//! Contacts without a chat (#176): "Add to contacts" saves a person on this device only, and
//! "Message" opens or starts the chat with them. Removing a contact leaves the chat. Two cores
//! with their own folders and keys share a relay, as two phones would.

mod support;

use std::time::Duration;

use image::codecs::jpeg::JpegEncoder;
use image::{Rgb, RgbImage};
use nostr_sdk::prelude::{Client, Filter, Kind, PublicKey, ReqTarget};
use peoples_chat_core::interface::{Contact, CoreEvent};
use support::{Phone, TestBlossom, TestNip05, TestRelay, WAIT, next_event, next_invitation};

/// What `author` published on the relay at `url` that names anyone: events that tag `named`, and
/// the people in `author`'s follow, mute and follow-set lists. Read with a client that isn't MDK.
/// MDK publishes an empty follow list with the account, which names nobody.
async fn published_about(url: &str, author: PublicKey, named: PublicKey) -> Vec<String> {
    let client = Client::builder().build();
    client.add_relay(url).await.unwrap();
    client.connect().await;
    let events = client
        .fetch_events(ReqTarget::single(
            url,
            [
                Filter::new().author(author).pubkey(named),
                Filter::new().author(author).kinds([
                    Kind::ContactList,
                    Kind::MuteList,
                    Kind::FollowSet,
                ]),
            ],
        ))
        .timeout(Duration::from_secs(5))
        .await
        .unwrap();
    events
        .iter()
        .flat_map(|event| event.tags.public_keys())
        .map(|key| key.to_hex())
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_176_a_saved_contact_stays_on_the_device_and_opens_a_chat() {
    let _turn = support::take_turn().await;
    let relay = TestRelay::start().await;
    let url = relay.url();
    let ada_phone = Phone::new("ada-176", &url);
    let bea_phone = Phone::new("bea-176", &url);
    let emil_phone = Phone::new("emil-176", &url);

    let ada = ada_phone.start().await;
    let bea = bea_phone.start().await;
    let emil = emil_phone.start().await;
    let ada_account = ada.create_account("Ada Lund").await.unwrap();
    let bea_account = bea.create_account("Bea Holm").await.unwrap();
    let emil_account = emil.create_account("Emil Dahl").await.unwrap();
    ada.wait_until_published(WAIT).await.unwrap();
    bea.wait_until_published(WAIT).await.unwrap();
    emil.wait_until_published(WAIT).await.unwrap();
    let mut ada_events = ada.subscribe();
    let mut bea_events = bea.subscribe();

    // Save: Ada adds Bea and Emil from their links, without a chat. Their names come from their
    // profiles.
    let bea_contact = ada.save_contact(&bea_account.share_link).await.unwrap();
    assert_eq!(
        bea_contact,
        Contact {
            public_key: bea_account.public_key.clone(),
            npub: bea_account.npub.clone(),
            name: "Bea Holm".to_owned(),
            photo: None,
            meshes: Vec::new(),
            last_heard: None,
        }
    );
    assert_eq!(
        next_event(&mut ada_events).await,
        CoreEvent::ContactSaved {
            contact: bea_contact.clone()
        }
    );
    let emil_contact = ada.save_contact(&emil_account.npub).await.unwrap();
    assert_eq!(emil_contact.name, "Emil Dahl");
    // Saving someone again, also by their address (#173), changes nothing about them, and adds
    // nobody.
    let domain = TestNip05::start().await;
    domain.add("bea", &bea_account.public_key, std::slice::from_ref(&url));
    for form in [
        bea_account.invite_link.clone(),
        format!("bea@{}", domain.domain()),
    ] {
        assert_eq!(ada.save_contact(&form).await.unwrap(), bea_contact);
    }
    // Not one's own link.
    assert_eq!(
        ada.save_contact(&ada_account.invite_link)
            .await
            .unwrap_err()
            .message,
        "That is your own invite link."
    );

    // List: both, in the order saved, and no chat with either.
    let snapshot = ada.snapshot();
    assert_eq!(
        snapshot.contacts,
        vec![bea_contact.clone(), emil_contact.clone()]
    );
    assert!(snapshot.chats.is_empty());

    // Never published: no event of Ada's names Bea, and Ada has no follow list. Bea got no
    // invitation either.
    tokio::time::sleep(Duration::from_secs(2)).await;
    let ada_key = PublicKey::from_hex(&ada_account.public_key).unwrap();
    let bea_key = PublicKey::from_hex(&bea_account.public_key).unwrap();
    assert_eq!(
        published_about(&url, ada_key, bea_key).await,
        Vec::<String>::new()
    );
    assert!(bea.snapshot().invitations.is_empty());

    // Survive a restart.
    ada.close().await.unwrap();
    drop(ada);
    let ada = ada_phone.start().await;
    assert_eq!(
        ada.snapshot().contacts,
        vec![bea_contact.clone(), emil_contact.clone()]
    );
    let mut ada_events = ada.subscribe();

    // Start a chat from a saved contact: "Message" starts it, and Bea gets the invitation.
    let chat = ada.message_contact(&bea_account.public_key).await.unwrap();
    assert_eq!(chat.contact.public_key, bea_account.public_key);
    assert_eq!(chat.contact.name, "Bea Holm");
    assert_eq!(
        next_event(&mut ada_events).await,
        CoreEvent::ChatAdded { chat: chat.clone() }
    );
    let invitation = next_invitation(&mut bea_events).await;
    assert_eq!(invitation.id, chat.id);
    assert_eq!(invitation.from.public_key, ada_account.public_key);
    // "Message" again opens the same chat.
    assert_eq!(
        ada.message_contact(&bea_account.public_key)
            .await
            .unwrap()
            .id,
        chat.id
    );

    // Remove: Bea leaves the contacts, and the chat stays, also after a restart.
    ada.remove_contact(&bea_account.public_key).await.unwrap();
    assert_eq!(
        next_event(&mut ada_events).await,
        CoreEvent::ContactRemoved {
            public_key: bea_account.public_key.clone()
        }
    );
    assert_eq!(ada.snapshot().contacts, vec![emil_contact.clone()]);
    assert_eq!(ada.snapshot().chats.len(), 1);
    // Removing her again changes nothing.
    ada.remove_contact(&bea_account.public_key).await.unwrap();
    // "Message" still opens the chat with her, though she isn't saved.
    assert_eq!(
        ada.message_contact(&bea_account.public_key)
            .await
            .unwrap()
            .id,
        chat.id
    );
    ada.close().await.unwrap();
    drop(ada);
    let ada = ada_phone.start().await;
    assert_eq!(ada.snapshot().contacts, vec![emil_contact.clone()]);
    support::until("the chat after the restart", || {
        ada.snapshot()
            .chats
            .iter()
            .find(|c| c.id == chat.id)
            .cloned()
    })
    .await;

    // Someone neither saved nor in a chat can't be messaged by key.
    let stranger = nostr_sdk::prelude::Keys::generate().public_key().to_hex();
    assert_eq!(
        ada.message_contact(&stranger).await.unwrap_err().message,
        "This person is not in your contacts."
    );

    // Deleting the account forgets the contacts.
    ada.delete_account().await.unwrap();
    assert!(ada.snapshot().contacts.is_empty());
    assert!(!ada_phone.data_dir().join("contacts.json").exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_176_a_saved_contact_keeps_their_photo() {
    let _turn = support::take_turn().await;
    let relay = TestRelay::start().await;
    let media = TestBlossom::start().await;
    let url = relay.url();
    let ada_phone = Phone::new("ada-176-photo", &url);
    let bea_phone = Phone::new("bea-176-photo", &url).with_media_server(&media.url());
    let ada = ada_phone.start().await;
    let bea = bea_phone.start().await;
    ada.create_account("Ada Lund").await.unwrap();
    let bea_account = bea.create_account("Bea Holm").await.unwrap();
    ada.wait_until_published(WAIT).await.unwrap();
    bea.wait_until_published(WAIT).await.unwrap();

    let mut photo = Vec::new();
    JpegEncoder::new(&mut photo)
        .encode_image(&RgbImage::from_pixel(600, 600, Rgb([40, 90, 160])))
        .unwrap();
    bea.set_profile_photo(&photo).await.unwrap();

    // The photo comes with the contact, without a chat.
    let saved = ada.save_contact(&bea_account.npub).await.unwrap();
    assert!(
        saved
            .photo
            .as_deref()
            .is_some_and(|photo| photo.starts_with("data:image/jpeg;base64,"))
    );
    assert!(ada.snapshot().chats.is_empty());

    // It is there after a restart, also when neither the relay nor the photo's server answers.
    ada.close().await.unwrap();
    drop(ada);
    drop(media);
    drop(relay);
    let ada = ada_phone.start().await;
    assert_eq!(ada.snapshot().contacts, vec![saved]);
    ada.close().await.unwrap();
    bea.close().await.unwrap();
}
