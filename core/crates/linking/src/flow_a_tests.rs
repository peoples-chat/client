// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: tests of docs/device-linking-protocol.md sections 6.2 (flow A), 6.5, 6.7 and 6.8, and of the
// failure cases of section 7 that flow A has.
//! Flow A over a fake relay that hands every event to everybody, as a hostile relay may: the whole handover, and each
//! check and failure case of the sections.

use std::time::Duration;

use base64::{Engine, engine::general_purpose::STANDARD};
use nostr::prelude::{Event, Keys, Timestamp};
use zeroize::Zeroizing;

use super::{
    Purpose, Role,
    flow_a::{self, Channel, FlowError, Showing, ShownCode, a1_body},
    frame::{AbortReason, Frame, Go, Greeting, Hello, Join},
    limits,
    qr::QrCode,
    schedule::{EphemeralKey, SessionKeys, Transcript},
    session::SessionError,
    testing::{Bus, FakeRelays},
    tests::identity,
    wire::{self, Address, MessageType},
};

const SECRET: [u8; 16] = [0x5a; 16];

fn hello() -> Hello {
    Hello {
        app_version: "1.0.0".into(),
        platform: "iOS".into(),
        device_name: "Anna's phone".into(),
    }
}

/// A code with a known secret, as the Target shows it, and as the Source reads it from the camera.
fn a_code() -> (ShownCode, QrCode) {
    let shown = ShownCode::from_parts(EphemeralKey::generate(), SECRET);
    let scanned = QrCode::parse_for(Role::Source, &shown.text()).expect("a flow A code");
    (shown, scanned)
}

fn later() -> Timestamp {
    Timestamp::from(Timestamp::now().as_secs() + 600)
}

/// An A1 from `keys` that somebody who saw the code can make: a right tag.
fn valid_a1(code: &QrCode, keys: &Keys) -> Event {
    let ephemeral = EphemeralKey::generate();
    let nonce = [7u8; 16];
    let transcript = Transcript::scan(
        Purpose::Link,
        code.rid(),
        &code.shower_pub,
        &ephemeral.public(),
        &nonce,
        &keys.public_key().to_bytes(),
    );
    let session = SessionKeys::derive(&ephemeral, &code.shower_pub, code.qr_secret(), transcript)
        .expect("keys");
    let body = a1_body(&ephemeral.public(), &nonce, &session.tag_s());
    wire::build_event(
        keys,
        Address::Rid(code.rid()),
        MessageType::A1,
        &body,
        later(),
    )
}

/// An A1 whose tag is wrong: made without the code's secret, as a relay would.
fn junk_a1(code: &QrCode, se_pub: [u8; 32]) -> Event {
    let keys = Keys::generate();
    let nonce = [9u8; 16];
    let transcript = Transcript::scan(
        Purpose::Link,
        code.rid(),
        &code.shower_pub,
        &se_pub,
        &nonce,
        &keys.public_key().to_bytes(),
    );
    let tag = SessionKeys::derive(
        &EphemeralKey::generate(),
        &code.shower_pub,
        &[0x11; 16],
        transcript,
    )
    .map(|keys| keys.tag_s())
    .unwrap_or([0; 32]);
    let body = a1_body(&se_pub, &nonce, &tag);
    wire::build_event(
        &keys,
        Address::Rid(code.rid()),
        MessageType::A1,
        &body,
        later(),
    )
}

/// Both sides through the handshake: the Target's channel, the Source's channel and the Hello it got.
async fn handshake(bus: &Bus) -> (Channel<FakeRelays>, Channel<FakeRelays>, Hello) {
    let (target, source, got) = greeted(bus, Greeting::Key(hello())).await;
    (target, source, got.hello().clone())
}

/// Both sides through the handshake and the Target's `greeting`: as `handshake`, with the greeting the Source read.
async fn greeted(
    bus: &Bus,
    greeting: Greeting,
) -> (Channel<FakeRelays>, Channel<FakeRelays>, Greeting) {
    let (shown, scanned) = a_code();
    let showing = Showing::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    let (target, source) = tokio::join!(
        showing.answered(&greeting),
        flow_a::scan(bus.relays(), &scanned, Purpose::Link)
    );
    let (source, got) = source.expect("the Source's handshake");
    (target.expect("the Target's handshake"), source, got)
}

#[tokio::test]
async fn the_key_is_handed_over_and_mdks_emoji_compared_by_the_devices() {
    let bus = Bus::new();
    let (mut target, mut source, got) = handshake(&bus).await;
    // S1: what the approval screen names.
    assert_eq!(got.device_name, "Anna's phone");
    assert_eq!(got.platform, "iOS");
    assert_eq!(target.role(), Role::Target);
    assert_eq!(source.role(), Role::Source);

    // S2 after the approval, S3 after the key installed.
    let key = identity();
    let sent = key.clone();
    let (received, released) = tokio::join!(
        async {
            let received = target.identity().await;
            target.send(&Frame::Installed).await.expect("S3");
            received
        },
        source.release(sent)
    );
    released.expect("S3 arrives");
    let received = received.expect("S2 arrives");
    assert_eq!(received.account_pubkey, key.account_pubkey);
    assert_eq!(received.secret, key.secret);
    assert_eq!(received.display_name, "Anna");

    // 6.7 step 4: the same seven emoji for the same slot, both sides agree; anything else, neither does.
    let emoji = [1, 2, 3, 4, 5, 6, 7];
    let (t, s) = tokio::join!(
        target.compare(&emoji, b"slot"),
        source.compare(&emoji, b"slot")
    );
    assert_eq!((t.expect("S4"), s.expect("S4")), (true, true));
    let (t, s) = tokio::join!(
        target.compare(&emoji, b"slot"),
        source.compare(&[1, 2, 3, 4, 5, 6, 8], b"slot")
    );
    assert_eq!((t.expect("S4"), s.expect("S4")), (false, false));
    let (t, s) = tokio::join!(
        target.compare(&emoji, b"slot"),
        source.compare(&emoji, b"another slot")
    );
    assert_eq!((t.expect("S4"), s.expect("S4")), (false, false));

    // 6.9: what the relay saw holds no secret: not the key, not the code's secret, not the Target's X25519 key, no names.
    let published = bus.published.lock().expect("published").clone();
    assert!(published.len() >= 8);
    for event in published {
        let bytes = STANDARD.decode(&event.content).expect("base64");
        for secret in [
            &key.secret[..],
            &key.account_pubkey[..],
            &SECRET[..],
            b"Anna".as_slice(),
        ] {
            assert!(!bytes.windows(secret.len()).any(|w| w == secret));
        }
    }
    target.close().await;
    source.close().await;
}

#[tokio::test]
async fn a_wrong_a1_tag_is_ignored_until_the_eighth() {
    // Seven pieces of junk, one of them with a low-order key: the real answer still gets through.
    let bus = Bus::new();
    let (shown, scanned) = a_code();
    let showing = Showing::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    bus.inject(junk_a1(&scanned, [0; 32]));
    for _ in 0..6 {
        bus.inject(junk_a1(&scanned, EphemeralKey::generate().public()));
    }
    let hello = hello();
    let (target, source) = tokio::join!(
        showing.answered(&hello),
        flow_a::scan(bus.relays(), &scanned, Purpose::Link)
    );
    assert!(target.is_ok() && source.is_ok());

    // The eighth ends the session.
    let bus = Bus::new();
    let (shown, scanned) = a_code();
    let showing = Showing::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    for _ in 0..limits::WRONG_TAGS {
        bus.inject(junk_a1(&scanned, EphemeralKey::generate().public()));
    }
    assert_eq!(
        showing.answered(&hello).await.unwrap_err(),
        FlowError::WrongTags
    );
}

#[tokio::test]
async fn a_relay_without_the_codes_secret_cannot_answer() {
    // It sees the rid and could photograph the public key, but not the secret: its A1 is junk, and nothing answers it.
    let bus = Bus::new();
    let (shown, scanned) = a_code();
    let showing = Showing::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    bus.inject(junk_a1(&scanned, EphemeralKey::generate().public()));
    let waited = tokio::time::timeout(Duration::from_millis(300), showing.answered(&hello())).await;
    assert!(waited.is_err(), "still waiting for a real answer");
    let published = bus.published.lock().expect("published").clone();
    assert!(published.is_empty(), "no A2 to the relay");
}

#[tokio::test]
async fn two_different_valid_answers_end_the_session() {
    // Someone photographed the code and answered first: the Target takes that answer, then sees the user's own and
    // ends the session (section 7). Nothing was released to anybody.
    let bus = Bus::new();
    let (shown, scanned) = a_code();
    let showing = Showing::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    let thief = Keys::generate();
    bus.inject(valid_a1(&scanned, &thief));
    let mut target = showing
        .answered(&hello())
        .await
        .expect("the thief's answer");
    bus.inject(valid_a1(&scanned, &Keys::generate()));
    assert_eq!(target.identity().await.unwrap_err(), FlowError::TwoAnswers);
}

#[tokio::test]
async fn the_same_answer_again_changes_nothing() {
    // A repeat of the A1 (another relay, a later copy with another id) is the same answer: the session goes on.
    let bus = Bus::new();
    let (shown, scanned) = a_code();
    let showing = Showing::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    let answerer = Keys::generate();
    let a1 = valid_a1(&scanned, &answerer);
    bus.inject(a1.clone());
    let mut target = showing.answered(&hello()).await.expect("the answer");
    let message = wire::decode_content(&a1.content).expect("an A1");
    let copy = wire::build_event(
        &answerer,
        Address::Rid(scanned.rid()),
        MessageType::A1,
        &message.body,
        Timestamp::from(later().as_secs() + 1),
    );
    assert_ne!(copy.id, a1.id);
    bus.inject(copy);
    bus.inject(a1);
    let waited = tokio::time::timeout(Duration::from_millis(300), target.identity()).await;
    assert!(waited.is_err(), "the session goes on");
}

#[tokio::test(start_paused = true)]
async fn a_code_lives_two_minutes() {
    let bus = Bus::new();
    let (shown, _) = a_code();
    let showing = Showing::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    let started = tokio::time::Instant::now();
    assert_eq!(
        showing.answered(&hello()).await.unwrap_err(),
        FlowError::Session(SessionError::Timeout)
    );
    assert_eq!(started.elapsed(), limits::QR_LIFETIME);
}

#[tokio::test]
async fn every_code_is_new() {
    let one = ShownCode::new(vec![]);
    let two = ShownCode::new(vec![]);
    assert_ne!(*one.text(), *two.text());
    assert_ne!(one.rid(), two.rid());
    assert_eq!(format!("{one:?}"), "ShownCode { .. }");
}

#[tokio::test(start_paused = true)]
async fn a_scan_without_an_answer_in_ten_seconds_scans_again() {
    // The code changed while the device was scanning, or nobody is there (section 7).
    let bus = Bus::new();
    let (_, scanned) = a_code();
    let started = tokio::time::Instant::now();
    let scanned = flow_a::scan(bus.relays(), &scanned, Purpose::Link).await;
    assert_eq!(scanned.unwrap_err(), FlowError::NoAnswer);
    assert_eq!(started.elapsed(), limits::ANSWER_WAIT);
}

#[tokio::test(start_paused = true)]
async fn a_wrong_a2_is_ignored() {
    // Anybody can send an A2 to the Source's key; one with a wrong tag is not an answer.
    let bus = Bus::new();
    let (_, scanned) = a_code();
    let injector = bus.clone();
    let inject = async move {
        let a1 = loop {
            let found = injector
                .published
                .lock()
                .expect("published")
                .first()
                .cloned();
            match found {
                Some(a1) => break a1,
                None => tokio::time::sleep(Duration::from_millis(10)).await,
            }
        };
        let forged = wire::build_event(
            &Keys::generate(),
            Address::Peer(a1.pubkey),
            MessageType::A2,
            &[3; 32],
            later(),
        );
        injector.inject(forged);
    };
    let (scanned, ()) = tokio::join!(flow_a::scan(bus.relays(), &scanned, Purpose::Link), inject);
    assert_eq!(scanned.unwrap_err(), FlowError::NoAnswer);
}

#[tokio::test]
async fn a_key_that_is_not_the_named_accounts_is_refused() {
    let bus = Bus::new();
    let (mut target, mut source, _) = handshake(&bus).await;
    let mut wrong = identity();
    wrong.account_pubkey = Keys::generate().public_key().to_bytes();
    let (received, released) = tokio::join!(
        async {
            let received = target.identity().await;
            target.abort(AbortReason::Failed).await;
            received
        },
        source.release(wrong)
    );
    assert_eq!(received.unwrap_err(), FlowError::BadIdentity);
    // The Source hears that it failed: no S3.
    assert_eq!(
        released.unwrap_err(),
        FlowError::Aborted(AbortReason::Failed)
    );

    // Not a key at all.
    let bus = Bus::new();
    let (mut target, mut source, _) = handshake(&bus).await;
    let mut broken = identity();
    broken.secret = Zeroizing::new([0; 32]);
    let frame = Frame::Identity(broken);
    let (received, sent) = tokio::join!(target.identity(), source.send(&frame));
    sent.expect("S2");
    assert_eq!(received.unwrap_err(), FlowError::BadIdentity);
}

#[tokio::test]
async fn an_abort_ends_the_other_side_with_its_reason() {
    for reason in [
        AbortReason::Cancelled,
        AbortReason::Declined,
        AbortReason::RemoteSigner,
        AbortReason::Other(99),
    ] {
        let bus = Bus::new();
        let (target, mut source, _) = handshake(&bus).await;
        target.abort(reason).await;
        assert_eq!(source.next().await.unwrap_err(), FlowError::Aborted(reason));
    }
}

#[tokio::test]
async fn frames_out_of_turn_end_a_step() {
    // The Target waits for S2; a Hello instead is not an identity.
    let bus = Bus::new();
    let (mut target, mut source, _) = handshake(&bus).await;
    source.send(&Frame::Hello(hello())).await.expect("sent");
    assert_eq!(target.identity().await.unwrap_err(), FlowError::Unexpected);
}

#[tokio::test(start_paused = true)]
async fn the_approval_has_ten_minutes() {
    let bus = Bus::new();
    let (mut target, mut source, _) = handshake(&bus).await;
    let started = tokio::time::Instant::now();
    assert_eq!(
        target.identity().await.unwrap_err(),
        FlowError::Session(SessionError::Timeout)
    );
    assert_eq!(started.elapsed(), limits::APPROVAL);
    assert_eq!(
        source.next().await.unwrap_err(),
        FlowError::Session(SessionError::Timeout)
    );
}

#[tokio::test]
async fn a_scan_of_a_code_with_a_low_order_key_stops_before_sending() {
    let code = QrCode::with_secret(Role::Target, [0; 32], SECRET, vec![]);
    let bus = Bus::new();
    let scanned = flow_a::scan(bus.relays(), &code, Purpose::Link).await;
    assert_eq!(scanned.unwrap_err(), FlowError::BadCode);
    assert!(bus.published.lock().expect("published").is_empty());
}

#[tokio::test]
async fn an_a1_of_another_purpose_is_junk() {
    // A recovery session (#1009) can never be completed as a link: its tag is wrong here.
    let bus = Bus::new();
    let (shown, scanned) = a_code();
    let showing = Showing::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    for _ in 0..limits::WRONG_TAGS {
        let ephemeral = EphemeralKey::generate();
        let keys = Keys::generate();
        let transcript = Transcript::scan(
            Purpose::Recover,
            scanned.rid(),
            &scanned.shower_pub,
            &ephemeral.public(),
            &[1; 16],
            &keys.public_key().to_bytes(),
        );
        let session = SessionKeys::derive(
            &ephemeral,
            &scanned.shower_pub,
            scanned.qr_secret(),
            transcript,
        )
        .expect("keys");
        let body = a1_body(&ephemeral.public(), &[1; 16], &session.tag_s());
        bus.inject(wire::build_event(
            &keys,
            Address::Rid(scanned.rid()),
            MessageType::A1,
            &body,
            later(),
        ));
    }
    assert_eq!(
        showing.answered(&hello()).await.unwrap_err(),
        FlowError::WrongTags
    );
}

#[test]
fn a1_is_the_documents_concatenation() {
    let body = a1_body(&[1; 32], &[2; 16], &[3; 32]);
    assert_eq!(body.len(), MessageType::A1.body_len());
    assert_eq!(&body[..32], &[1; 32]);
    assert_eq!(&body[32..48], &[2; 16]);
    assert_eq!(&body[48..], &[3; 32]);
}

// ----- A join (spike #474): the new device already signed in with the key -----

/// The profile both devices are signed in to, in a join.
const PROFILE: [u8; 32] = [0x77; 32];

fn join_of(profile: [u8; 32]) -> Greeting {
    Greeting::Join(Join {
        hello: hello(),
        account_pubkey: profile,
    })
}

fn go_of(profile: [u8; 32]) -> Go {
    Go {
        account_pubkey: profile,
        source_slot: "cd".repeat(16),
    }
}

fn published(bus: &Bus, kind: MessageType) -> usize {
    bus.published
        .lock()
        .expect("published")
        .iter()
        .filter(|event| wire::decode_content(&event.content).is_ok_and(|m| m.kind == kind))
        .count()
}

#[tokio::test]
async fn a_join_sends_no_key_and_the_devices_compare_mdks_emoji_over_the_channel() {
    let bus = Bus::new();
    let (mut target, mut source, got) = greeted(&bus, join_of(PROFILE)).await;
    // S6: the Source reads a join, with what the approval screen names and the profile to check.
    let Greeting::Join(join) = got else {
        panic!("a join, not {got:?}");
    };
    assert_eq!(join.hello.device_name, "Anna's phone");
    assert_eq!(join.account_pubkey, PROFILE);

    // S8 at once, S7 after the approval: the go names the profile and the Source's slot, and nothing else.
    let (went, sent) = tokio::join!(target.go_ahead(&PROFILE), async {
        source.heard().await?;
        source.send_go(go_of(PROFILE)).await
    });
    sent.expect("S8 and S7 sent");
    assert!(went.expect("the go") == go_of(PROFILE));

    // 6.7 step 4 as after a key: the same seven emoji for the same slot.
    let emoji = [1, 2, 3, 4, 5, 6, 7];
    let (t, s) = tokio::join!(
        target.compare(&emoji, b"slot"),
        source.compare(&emoji, b"slot")
    );
    assert_eq!((t.expect("S4"), s.expect("S4")), (true, true));

    // Neither S1, S2 nor S3 went: no key asked for, none sent. The relays saw no profile and no name.
    for kind in [MessageType::S1, MessageType::S2, MessageType::S3] {
        assert_eq!(published(&bus, kind), 0, "{kind:?}");
    }
    for kind in [MessageType::S6, MessageType::S8, MessageType::S7] {
        assert_eq!(published(&bus, kind), 1, "{kind:?}");
    }
    for event in bus.published.lock().expect("published").iter() {
        let bytes = STANDARD.decode(&event.content).expect("base64");
        for secret in [&PROFILE[..], &SECRET[..], b"Anna".as_slice()] {
            assert!(!bytes.windows(secret.len()).any(|w| w == secret));
        }
    }
    target.close().await;
    source.close().await;
}

#[tokio::test]
async fn a_join_for_another_profile_ends_on_both_devices() {
    // The Source finds another profile than its own in S6 and says so; the Target hears why.
    let bus = Bus::new();
    let (mut target, source, _) = greeted(&bus, join_of(PROFILE)).await;
    source.abort(AbortReason::OtherProfile).await;
    assert_eq!(
        target.go_ahead(&PROFILE).await.unwrap_err(),
        FlowError::Aborted(AbortReason::OtherProfile)
    );

    // A go that names another profile than the Target's is refused.
    let bus = Bus::new();
    let (mut target, mut source, _) = greeted(&bus, join_of(PROFILE)).await;
    let (went, ()) = tokio::join!(target.go_ahead(&PROFILE), async {
        source.heard().await.expect("S8");
        source.send_go(go_of([0x78; 32])).await.expect("S7");
    });
    assert_eq!(went.unwrap_err(), FlowError::BadIdentity);
}

#[tokio::test(start_paused = true)]
async fn an_old_source_drops_the_join_and_both_devices_end_within_thirty_seconds() {
    // An older Source does not know S6: its wire refuses the type, so it never reads it and waits for an S1. S8 never
    // comes.
    let bus = Bus::new();
    bus.unknown_to_the_peer(MessageType::S6);
    let (shown, scanned) = a_code();
    let showing = Showing::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    let started = tokio::time::Instant::now();
    let (target, source) = tokio::join!(
        async {
            let mut target = showing.answered(join_of(PROFILE)).await?;
            target.go_ahead(&PROFILE).await
        },
        flow_a::scan(bus.relays(), &scanned, Purpose::Link)
    );
    // The old Source: no S1 in its thirty seconds, so it times out ("took too long"), as it does today.
    assert_eq!(
        source.unwrap_err(),
        FlowError::Session(SessionError::Timeout)
    );
    // The new Target: no S8 in thirty seconds, so the other device is of an older version.
    assert_eq!(target.unwrap_err(), FlowError::OldPeer);
    assert!(started.elapsed() <= limits::HANDSHAKE + Duration::from_secs(1));
}

#[tokio::test]
async fn someone_with_the_key_who_answers_first_is_not_vouched_for() {
    // Someone with the profile key answered MDK's request before the Source: the Target holds the attacker's seven
    // emoji, the Source its own. The tags differ, so neither side vouches for the other, and the Target does not confirm.
    let bus = Bus::new();
    let (mut target, mut source, _) = greeted(&bus, join_of(PROFILE)).await;
    let (went, ()) = tokio::join!(target.go_ahead(&PROFILE), async {
        source.heard().await.expect("S8");
        source.send_go(go_of(PROFILE)).await.expect("S7");
    });
    went.expect("the go");
    let attackers = [11, 12, 13, 14, 15, 16, 17];
    let sources = [1, 2, 3, 4, 5, 6, 7];
    let (t, s) = tokio::join!(
        target.compare(&attackers, b"slot"),
        source.compare(&sources, b"slot")
    );
    assert_eq!((t.expect("S4"), s.expect("S4")), (false, false));

    // The Source that saw its prompt end "answered elsewhere" says so after the Target's tag, and the Target hears why.
    let bus = Bus::new();
    let (mut target, mut source, _) = greeted(&bus, join_of(PROFILE)).await;
    let (went, ()) = tokio::join!(target.go_ahead(&PROFILE), async {
        source.heard().await.expect("S8");
        source.send_go(go_of(PROFILE)).await.expect("S7");
    });
    went.expect("the go");
    let (t, ()) = tokio::join!(target.compare(&attackers, b"slot"), async {
        assert!(matches!(source.next().await, Ok(Frame::LinkCheck(_))));
        source.abort(AbortReason::AnsweredElsewhere).await;
    });
    assert_eq!(
        t.unwrap_err(),
        FlowError::Aborted(AbortReason::AnsweredElsewhere)
    );

    // Whoever holds the key but not this channel cannot say go: a go sealed on another channel does not open here.
    let bus = Bus::new();
    let (mut target, _source, _) = greeted(&bus, join_of(PROFILE)).await;
    let (_other_target, mut other_source, _) = greeted(&bus, join_of(PROFILE)).await;
    other_source.heard().await.expect("S8 on another channel");
    other_source
        .send_go(go_of(PROFILE))
        .await
        .expect("S7 on another channel");
    let waited = tokio::time::timeout(Duration::from_millis(300), target.go_ahead(&PROFILE)).await;
    assert!(waited.is_err(), "no go from another channel");
}
