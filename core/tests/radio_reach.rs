//! Radio reach (#44): with the relay blocked, Ada's chat with Bea is reachable by radio while Ada's
//! radio is connected and Bea's is on the same preset, whether or not Bea's radio has been heard.
//! When it was last heard is recorded and kept, and Ada's app sends nothing to find out.

mod support;

use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use peoples_chat_core::Core;
use peoples_chat_core::interface::{CoreEvent, DeliveryState, Mesh, RadioIssue, Reach, Transport};
use peoples_chat_core::radio::{MOCK_SETTINGS, MockMesh, Radio, RadioEvent, RadioSettings};
use support::{Phone, TestRelay, WAIT, make_contacts, until};
use tokio::sync::broadcast;
use tokio::time::Instant;

fn reach(core: &Core, chat_id: &str) -> Option<(Reach, Option<RadioIssue>)> {
    core.snapshot()
        .chats
        .into_iter()
        .find(|chat| chat.id == chat_id)
        .map(|chat| (chat.reach, chat.radio_issue))
}

async fn reach_becomes(core: &Core, chat_id: &str, wanted: (Reach, Option<RadioIssue>)) {
    until(&format!("the chat to be {wanted:?}"), || {
        (reach(core, chat_id) == Some(wanted)).then_some(())
    })
    .await;
}

/// When the chat's contact's radio was last heard.
fn last_heard(core: &Core, chat_id: &str) -> Option<u64> {
    core.snapshot()
        .chats
        .into_iter()
        .find(|chat| chat.id == chat_id)
        .and_then(|chat| chat.contact.last_heard)
}

/// Waits until the contact's radio counts as heard after `before`.
async fn heard_after(core: &Core, chat_id: &str, before: u64) -> u64 {
    until("the contact's radio to be heard", || {
        last_heard(core, chat_id).filter(|at| *at > before)
    })
    .await
}

/// The `lastHeard` of the next `contactChanged` that has one.
async fn contact_changed_with_last_heard(events: &mut broadcast::Receiver<CoreEvent>) -> u64 {
    loop {
        let event = tokio::time::timeout(WAIT, events.recv())
            .await
            .expect("a contactChanged event")
            .unwrap();
        if let CoreEvent::ContactChanged { contact } = event
            && let Some(at) = contact.last_heard
        {
            return at;
        }
    }
}

fn now_ms() -> u64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    u64::try_from(since.as_millis()).unwrap()
}

/// A little later, so that the next time heard differs from the last.
async fn a_moment() {
    tokio::time::sleep(Duration::from_millis(20)).await;
}

async fn knows_radio(core: &Core, chat_id: &str) {
    until("the contact's radio", || {
        core.snapshot()
            .chats
            .iter()
            .any(|chat| chat.id == chat_id && chat.contact.meshes == vec![Mesh::MeshCore])
            .then_some(())
    })
    .await;
}

async fn settled(one: &Core, other: &Core, chat_id: &str) {
    let deadline = Instant::now() + WAIT;
    loop {
        if let (Ok(a), Ok(b)) = (
            one.chat_membership(chat_id).await,
            other.chat_membership(chat_id).await,
        ) && a.epoch == b.epoch
        {
            return;
        }
        assert!(Instant::now() < deadline, "the chat didn't settle");
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_44_reach_goes_by_the_radios_and_last_heard_is_only_recorded() {
    let _turn = support::take_turn().await;
    let relay = TestRelay::start().await;
    let url = relay.url();
    let ada_phone = Phone::new("reach-ada", &url);
    let bea_phone = Phone::new("reach-bea", &url);
    let ada = ada_phone.start().await;
    let bea = bea_phone.start().await;
    ada.create_account("Ada Lund").await.unwrap();
    bea.create_account("Bea Holm").await.unwrap();
    let chat_id = make_contacts(&ada, &bea).await;
    until("Bea's chat", || {
        bea.snapshot()
            .chats
            .iter()
            .any(|chat| chat.id == chat_id)
            .then_some(())
    })
    .await;
    settled(&ada, &bea, &chat_id).await;

    let mesh = MockMesh::new();
    let ada_radio = Arc::new(mesh.radio("Ada's radio"));
    let bea_radio = Arc::new(mesh.radio("Bea's radio"));
    ada.attach_radio(ada_radio.clone()).await.unwrap();
    bea.attach_radio(bea_radio.clone()).await.unwrap();
    knows_radio(&ada, &chat_id).await;
    knows_radio(&bea, &chat_id).await;
    // Everything Bea's radio hears from now on.
    let mut bea_air = bea_radio.events();

    // On the internet, radio doesn't matter.
    assert_eq!(reach(&ada, &chat_id), Some((Reach::Internet, None)));

    // The relay goes away. Bea's radio has never been heard, and the chat goes by radio.
    relay.block();
    reach_becomes(&ada, &chat_id, (Reach::Radio, None)).await;
    assert_eq!(last_heard(&ada, &chat_id), None);

    // Bea's radio advertises: Ada's app records when, and says so.
    let mut events = ada.subscribe();
    let before = now_ms();
    bea_radio.advertise();
    let advert = contact_changed_with_last_heard(&mut events).await;
    assert!((before..=now_ms()).contains(&advert), "{advert}");
    assert_eq!(last_heard(&ada, &chat_id), Some(advert));

    // A message from Bea's radio counts too.
    a_moment().await;
    bea.set_force_radio(true).unwrap();
    bea.send_message(&chat_id, "Still here").await.unwrap();
    let message = heard_after(&ada, &chat_id, advert).await;
    bea.set_force_radio(false).unwrap();

    // Ada's app sent nothing all this time: Bea's radio heard neither a message nor an advert,
    // and the transmission log is empty.
    let mut heard_from_ada = Vec::new();
    while let Ok(event) = bea_air.try_recv() {
        if matches!(
            event,
            RadioEvent::TextReceived { .. } | RadioEvent::ContactHeard { .. }
        ) {
            heard_from_ada.push(event);
        }
    }
    assert!(heard_from_ada.is_empty(), "{heard_from_ada:?}");
    assert!(ada.radio_transmissions().is_empty());

    // So does Bea's radio confirming a message of Ada's.
    a_moment().await;
    let sent = ada.send_message(&chat_id, "Good").await.unwrap();
    assert_eq!(sent.transport, Transport::Radio);
    until("Bea's radio confirms", || {
        ada.snapshot().chats.iter().find_map(|chat| {
            chat.messages
                .iter()
                .any(|m| m.id == sent.id && m.delivery == Some(DeliveryState::Confirmed))
                .then_some(())
        })
    })
    .await;
    let confirmed = heard_after(&ada, &chat_id, message).await;

    // Bea switches her radio off: Ada's app doesn't assume that Bea is out of reach, and keeps
    // when it was last heard.
    bea_radio.disconnect().await.unwrap();
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(reach(&ada, &chat_id), Some((Reach::Radio, None)));
    assert_eq!(last_heard(&ada, &chat_id), Some(confirmed));

    // Across a restart it is still there, also before there is a radio.
    ada.close().await.unwrap();
    let ada = ada_phone.start().await;
    until("the time Bea's radio was last heard", || {
        (last_heard(&ada, &chat_id) == Some(confirmed)).then_some(())
    })
    .await;
    reach_becomes(
        &ada,
        &chat_id,
        (Reach::Unreachable, Some(RadioIssue::NoRadio)),
    )
    .await;
    ada.attach_radio(ada_radio.clone()).await.unwrap();
    reach_becomes(&ada, &chat_id, (Reach::Radio, None)).await;

    // Bea switches to a radio on another preset. Its record reaches Ada over the relay. That
    // radio hasn't been heard.
    relay.unblock();
    reach_becomes(&ada, &chat_id, (Reach::Internet, None)).await;
    let other_preset = RadioSettings {
        spreading_factor: 7,
        ..MOCK_SETTINGS
    };
    let bea_other = Arc::new(mesh.radio_with("Bea's other radio", other_preset));
    bea.attach_radio(bea_other.clone()).await.unwrap();
    until("Bea's other radio at Ada's", || {
        last_heard(&ada, &chat_id).is_none().then_some(())
    })
    .await;

    // Without the relay again: heard or not, Bea's radio can't reach Ada's.
    relay.block();
    reach_becomes(
        &ada,
        &chat_id,
        (Reach::Unreachable, Some(RadioIssue::OtherPreset)),
    )
    .await;
    bea_other.advertise();
    heard_after(&ada, &chat_id, confirmed).await;
    assert_eq!(
        reach(&ada, &chat_id),
        Some((Reach::Unreachable, Some(RadioIssue::OtherPreset)))
    );

    // Without its link to its own radio, Ada's app can't reach anyone by radio.
    ada_radio.disconnect().await.unwrap();
    reach_becomes(
        &ada,
        &chat_id,
        (Reach::Unreachable, Some(RadioIssue::NoRadio)),
    )
    .await;

    // The internet back, radio doesn't matter again.
    relay.unblock();
    reach_becomes(&ada, &chat_id, (Reach::Internet, None)).await;

    ada.close().await.unwrap();
    bea.close().await.unwrap();
}
