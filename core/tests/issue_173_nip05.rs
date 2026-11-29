//! Issue #173: `addContact` and `previewInvite` take a Nostr address, `name@domain`, of any
//! domain, and find the key through NIP-05. Here the domain is a server on this machine, as
//! `allow_loopback` permits in tests; the app asks `https://` everywhere else. The ways a
//! lookup fails (redirect, too large, timeout) are tested in `src/nip05.rs`.

mod support;

use support::{Phone, TestNip05, TestRelay};

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_173_adds_a_contact_by_name_at_domain() {
    let _turn = support::take_turn().await;
    let relay = TestRelay::start().await;
    let url = relay.url();
    let ada_phone = Phone::new("issue-173-ada", &url);
    let bea_phone = Phone::new("issue-173-bea", &url);
    let ada = ada_phone.start().await;
    let bea = bea_phone.start().await;
    ada.create_account("Ada Lund").await.unwrap();
    let bea_account = bea.create_account("Bea Holm").await.unwrap();
    ada.wait_until_published(support::WAIT).await.unwrap();
    bea.wait_until_published(support::WAIT).await.unwrap();

    let domain = TestNip05::start().await;
    domain.add("bea", &bea_account.public_key, std::slice::from_ref(&url));
    let address = format!("Bea@{}", domain.domain());

    // Who it is, before starting a chat.
    let found = ada.preview_invite(&address).await.unwrap();
    assert_eq!(found.public_key, bea_account.public_key);
    assert_eq!(found.name, "Bea Holm");

    // The chat starts with the key the domain gave.
    let chat = ada.add_contact(&format!("  {address} ")).await.unwrap();
    assert_eq!(chat.contact.public_key, bea_account.public_key);
    assert_eq!(ada.add_contact(&address).await.unwrap().id, chat.id);

    // A name the domain doesn't have.
    let nobody = format!("nobody@{}", domain.domain());
    let error = ada.add_contact(&nobody).await.unwrap_err();
    assert_eq!(
        error.message,
        format!("Nobody is called {nobody}. Check the address.")
    );
    let error = ada.preview_invite(&nobody).await.unwrap_err();
    assert_eq!(
        error.message,
        format!("Nobody is called {nobody}. Check the address.")
    );

    // The user's own address.
    let ada_key = ada.snapshot().account.unwrap().public_key;
    domain.add("ada", &ada_key, &[]);
    let error = ada
        .add_contact(&format!("ada@{}", domain.domain()))
        .await
        .unwrap_err();
    assert_eq!(error.message, "That is your own invite link.");

    // A name without a domain says how to write one; the old "not possible yet" is gone.
    for text in ["Bea Holm", "astrid"] {
        let error = ada.add_contact(text).await.unwrap_err();
        assert_eq!(
            error.message,
            "To find someone by name, enter their address as name@domain, or paste an invite link."
        );
        assert!(!error.message.contains("not possible yet"));
    }
}
