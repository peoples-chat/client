// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: tests of docs/device-linking-protocol.md sections 6.3 (flow B), 6.4 (the rows), 6.8, and the
// failure and abuse cases of sections 7 and 8 that flow B has.
//! Flow B over a fake relay that hands every event to everybody, as a hostile relay may: the whole handover, each check
//! of 6.3, and the races, captured codes and forged messages of sections 7 and 8, played by a scripted attacker.

use std::time::Duration;

use base64::{Engine, engine::general_purpose::STANDARD};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use nostr::prelude::{Event, Keys, PublicKey, Timestamp};
use sha2::{Digest, Sha256};

use super::{
    Purpose, Role,
    flow_a::{Channel, FlowError, ShownCode},
    flow_b::{self, ShowingSource, b1_body, rows},
    frame::{AbortReason, Frame, Go, Greeting, Hello, Join},
    label, limits,
    qr::{QrCode, QrError, Rid},
    schedule::{self, EphemeralKey, SessionKeys, Transcript},
    session::{Relays, SessionError},
    testing::{Bus, FakeRelays},
    tests::identity,
    wire::{self, Address, MessageType},
};

const SECRET: [u8; 16] = [0x6b; 16];

fn hello() -> Hello {
    Hello {
        app_version: "1.0.0".into(),
        platform: "iOS".into(),
        device_name: "Anna's phone".into(),
    }
}

/// The Hello, for as long as a test runs.
fn hi() -> &'static Hello {
    static HELLO: std::sync::OnceLock<Hello> = std::sync::OnceLock::new();
    HELLO.get_or_init(hello)
}

/// A Source's code with a known secret, as the Source shows it, and as the Target reads it from the camera.
fn a_code() -> (ShownCode, QrCode) {
    let shown = ShownCode::from_parts_as(Role::Source, EphemeralKey::generate(), SECRET);
    let scanned = QrCode::parse_for(Role::Target, &shown.text()).expect("a flow B code");
    (shown, scanned)
}

fn later() -> Timestamp {
    Timestamp::from(Timestamp::now().as_secs() + 600)
}

/// What a device that saw the code can send as B1, from `keys`, committing to `te_pub`.
fn valid_b1(code: &QrCode, keys: &Keys, te_pub: &[u8; 32]) -> Event {
    let own = keys.public_key().to_bytes();
    let commitment = schedule::commitment(te_pub, code.rid(), &own);
    let tag = schedule::knock_tag(&schedule::knock_key(code.qr_secret()), &commitment, &own);
    wire::build_event(
        keys,
        Address::Rid(code.rid()),
        MessageType::B1,
        &b1_body(&commitment, &tag),
        later(),
    )
}

/// A B1 made without the code's secret, as a relay would.
fn junk_b1(code: &QrCode) -> Event {
    let keys = Keys::generate();
    let own = keys.public_key().to_bytes();
    let commitment = schedule::commitment(&EphemeralKey::generate().public(), code.rid(), &own);
    let tag = schedule::knock_tag(&schedule::knock_key(&[0x01; 16]), &commitment, &own);
    wire::build_event(
        &keys,
        Address::Rid(code.rid()),
        MessageType::B1,
        &b1_body(&commitment, &tag),
        later(),
    )
}

fn to(keys: &Keys, peer: PublicKey, kind: MessageType, body: &[u8]) -> Event {
    wire::build_event(keys, Address::Peer(peer), kind, body, later())
}

/// The next event of `kind` on the bus, from anyone but `not_from`.
async fn next_of(
    watcher: &mut FakeRelays,
    kind: MessageType,
    not_from: Option<PublicKey>,
) -> Event {
    loop {
        let event = watcher.next().await.expect("the bus is open");
        if Some(event.pubkey) == not_from {
            continue;
        }
        if wire::decode_content(&event.content).is_ok_and(|message| message.kind == kind) {
            return event;
        }
    }
}

fn body(event: &Event) -> Vec<u8> {
    wire::decode_content(&event.content)
        .expect("a message")
        .body
}

fn published(bus: &Bus, kind: MessageType) -> usize {
    bus.published
        .lock()
        .expect("published")
        .iter()
        .filter(|event| wire::decode_content(&event.content).is_ok_and(|m| m.kind == kind))
        .count()
}

/// Both sides through B1 to B5 and S1: the Target's channel and emoji, the Source's channel, Hello and emoji.
async fn handshake(
    bus: &Bus,
) -> (
    (Channel<FakeRelays>, [u8; 3]),
    (Channel<FakeRelays>, Hello, [u8; 3]),
) {
    let (target, (source, greeting, check)) = greeted(bus, Greeting::Key(hello())).await;
    (target, (source, greeting.hello().clone(), check))
}

/// Both sides through B1 to B5 and the Target's `greeting`: as `handshake`, with the greeting the Source read.
async fn greeted(
    bus: &Bus,
    greeting: Greeting,
) -> (
    (Channel<FakeRelays>, [u8; 3]),
    (Channel<FakeRelays>, Greeting, [u8; 3]),
) {
    let (shown, scanned) = a_code();
    let showing = ShowingSource::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    let (target, source) = tokio::join!(
        flow_b::scan(bus.relays(), &scanned, Purpose::Link, &greeting),
        async { showing.knocked().await?.handshake().await }
    );
    (
        target.expect("the Target's handshake"),
        source.expect("the Source's handshake"),
    )
}

// ----- The whole flow -----

#[tokio::test]
async fn the_key_is_handed_over_after_both_devices_derive_the_same_three_emoji() {
    let bus = Bus::new();
    let ((mut target, shown), (mut source, got, check)) = handshake(&bus).await;
    // 6.4: the Target shows these, the Source finds them among its rows.
    assert_eq!(shown, check);
    assert!(shown.iter().all(|n| *n < 64));
    assert_eq!(got.device_name, "Anna's phone");
    assert_eq!((target.role(), source.role()), (Role::Target, Role::Source));
    // Each step was sent once.
    for kind in [
        MessageType::B1,
        MessageType::B2,
        MessageType::B3,
        MessageType::B4,
        MessageType::B5,
        MessageType::S1,
    ] {
        assert_eq!(published(&bus, kind), 1, "{kind:?}");
    }

    // S2 after the right row, S3 after the key installed, then 6.7 step 4 as in flow A.
    let key = identity();
    let (received, released) = tokio::join!(
        async {
            let received = target.identity().await;
            target.send(&Frame::Installed).await.expect("S3");
            received
        },
        source.release(key.clone())
    );
    released.expect("S3 arrives");
    assert_eq!(received.expect("S2").secret, key.secret);
    let emoji = [9, 8, 7, 6, 5, 4, 3];
    let (t, s) = tokio::join!(
        target.compare(&emoji, b"slot"),
        source.compare(&emoji, b"slot")
    );
    assert_eq!((t.expect("S4"), s.expect("S4")), (true, true));

    // 6.9: the relays saw neither the code's secret, nor the key, nor the account, nor a name.
    for event in bus.published.lock().expect("published").iter() {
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
async fn the_relays_never_see_the_sources_key() {
    let bus = Bus::new();
    let shown = ShownCode::from_parts_as(Role::Source, EphemeralKey::generate(), SECRET);
    let se_pub = shown.code.shower_pub;
    let scanned = QrCode::parse_for(Role::Target, &shown.text()).expect("a code");
    let showing = ShowingSource::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    let (target, source) = tokio::join!(
        flow_b::scan(bus.relays(), &scanned, Purpose::Link, hi()),
        async { showing.knocked().await?.handshake().await }
    );
    assert!(target.is_ok() && source.is_ok());
    for event in bus.published.lock().expect("published").iter() {
        let bytes = STANDARD.decode(&event.content).expect("base64");
        assert!(!bytes.windows(32).any(|w| w == se_pub));
        assert!(!event.content.contains(&hex::encode(se_pub)));
    }
}

#[tokio::test]
async fn the_wrong_row_or_none_of_these_tells_the_new_device() {
    let bus = Bus::new();
    let ((mut target, _), (source, _, _)) = handshake(&bus).await;
    source.abort(AbortReason::NotMatched).await;
    assert_eq!(
        target.identity().await.unwrap_err(),
        FlowError::Aborted(AbortReason::NotMatched)
    );
}

// ----- B1: the knock -----

#[tokio::test]
async fn a_wrong_knock_tag_is_ignored_until_the_eighth() {
    // Seven pieces of junk: the real B1 still gets through.
    let bus = Bus::new();
    let (shown, scanned) = a_code();
    let showing = ShowingSource::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    for _ in 0..limits::WRONG_TAGS - 1 {
        bus.inject(junk_b1(&scanned));
    }
    let (target, source) = tokio::join!(
        flow_b::scan(bus.relays(), &scanned, Purpose::Link, hi()),
        async { showing.knocked().await?.handshake().await }
    );
    assert!(target.is_ok() && source.is_ok());

    // The eighth ends the session.
    let bus = Bus::new();
    let (shown, scanned) = a_code();
    let showing = ShowingSource::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    for _ in 0..limits::WRONG_TAGS {
        bus.inject(junk_b1(&scanned));
    }
    assert_eq!(showing.knocked().await.unwrap_err(), FlowError::WrongTags);
}

#[tokio::test]
async fn a_relay_without_the_codes_secret_cannot_use_the_code_up() {
    // It sees the rid but not the secret: its B1 is junk, nothing answers it, and the code stays on the screen.
    let bus = Bus::new();
    let (shown, scanned) = a_code();
    let showing = ShowingSource::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    bus.inject(junk_b1(&scanned));
    let waited = tokio::time::timeout(Duration::from_millis(300), showing.knocked()).await;
    assert!(waited.is_err(), "still waiting for a real B1");
    assert!(bus.published.lock().expect("published").is_empty());
}

#[tokio::test]
async fn wrong_knock_tags_during_the_handshake_count_too() {
    let bus = Bus::new();
    let (shown, scanned) = a_code();
    let showing = ShowingSource::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    let thief = Keys::generate();
    bus.inject(valid_b1(
        &scanned,
        &thief,
        &EphemeralKey::generate().public(),
    ));
    let knocked = showing.knocked().await.expect("the thief's B1");
    for _ in 0..limits::WRONG_TAGS {
        bus.inject(junk_b1(&scanned));
    }
    assert_eq!(knocked.handshake().await.unwrap_err(), FlowError::WrongTags);
}

// ----- Two answers (sections 7 and 8) -----

#[tokio::test(start_paused = true)]
async fn someone_else_scans_first_and_the_users_scan_ends_the_session() {
    // Section 7: a thief scanned the code from a screen share and answered first. The user's own device scans too; the
    // Source sees a second valid B1 and ends the session. The user's device heard nothing and opens the camera again.
    let bus = Bus::new();
    let (shown, scanned) = a_code();
    let showing = ShowingSource::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    let thief = Keys::generate();
    bus.inject(valid_b1(
        &scanned,
        &thief,
        &EphemeralKey::generate().public(),
    ));
    let knocked = showing.knocked().await.expect("the thief's B1");
    let (source, target) = tokio::join!(
        knocked.handshake(),
        flow_b::scan(bus.relays(), &scanned, Purpose::Link, hi())
    );
    assert_eq!(source.unwrap_err(), FlowError::TwoAnswers);
    assert_eq!(target.unwrap_err(), FlowError::NoAnswer);
    // Only the thief was ever answered, with a nonce; no B4 went out.
    assert_eq!(published(&bus, MessageType::B4), 0);
}

#[tokio::test]
async fn a_second_valid_b1_before_s2_ends_the_session_and_after_s2_does_not() {
    // During the rows and the approval.
    let bus = Bus::new();
    let ((_target, _), (mut source, _, _)) = handshake(&bus).await;
    let (_, scanned) = a_code();
    bus.inject(valid_b1(&scanned, &Keys::generate(), &[5; 32]));
    assert_eq!(source.next().await.unwrap_err(), FlowError::TwoAnswers);

    // Once S2 went, the key has moved: a late B1 changes nothing, and the link step goes on.
    let bus = Bus::new();
    let ((mut target, _), (mut source, _, _)) = handshake(&bus).await;
    let (received, released) = tokio::join!(
        async {
            let received = target.identity().await;
            target.send(&Frame::Installed).await.expect("S3");
            received
        },
        source.release(identity())
    );
    received.expect("S2");
    released.expect("S3");
    bus.inject(valid_b1(&scanned, &Keys::generate(), &[5; 32]));
    let (t, s) = tokio::join!(
        target.compare(&[1; 7], b"slot"),
        source.compare(&[1; 7], b"slot")
    );
    assert_eq!((t.expect("S4"), s.expect("S4")), (true, true));
}

#[tokio::test(start_paused = true)]
async fn the_same_b1_again_changes_nothing() {
    // A repeat from the same one-time key (another relay, a later copy) is the same answer.
    let bus = Bus::new();
    let (shown, scanned) = a_code();
    let showing = ShowingSource::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    let answerer = Keys::generate();
    let te_pub = EphemeralKey::generate().public();
    bus.inject(valid_b1(&scanned, &answerer, &te_pub));
    let knocked = showing.knocked().await.expect("the B1");
    let copy = valid_b1(&scanned, &answerer, &te_pub);
    bus.inject(copy);
    // No B3 follows: the session ends by its thirty seconds, not by "two answers".
    let started = tokio::time::Instant::now();
    assert_eq!(
        knocked.handshake().await.unwrap_err(),
        FlowError::Session(SessionError::Timeout)
    );
    assert!(started.elapsed() <= limits::HANDSHAKE);
}

// ----- B3: the reveal -----

#[tokio::test]
async fn a_b3_that_does_not_match_the_commitment_ends_the_session() {
    let bus = Bus::new();
    let (shown, scanned) = a_code();
    let showing = ShowingSource::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    let mut watcher = bus.relays();
    let thief = Keys::generate();
    let committed = EphemeralKey::generate().public();
    bus.inject(valid_b1(&scanned, &thief, &committed));
    let knocked = showing.knocked().await.expect("the B1");
    let attack = async {
        let b2 = next_of(&mut watcher, MessageType::B2, None).await;
        // A key chosen after the nonce: not the one committed to.
        let other = EphemeralKey::generate().public();
        bus.inject(to(&thief, b2.pubkey, MessageType::B3, &other));
    };
    let (source, ()) = tokio::join!(knocked.handshake(), attack);
    assert_eq!(source.unwrap_err(), FlowError::BadReveal);
    assert_eq!(published(&bus, MessageType::B4), 0, "no tag_s");
}

#[tokio::test]
async fn a_b3_with_a_low_order_key_ends_the_session() {
    let bus = Bus::new();
    let (shown, scanned) = a_code();
    let showing = ShowingSource::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    let mut watcher = bus.relays();
    let thief = Keys::generate();
    bus.inject(valid_b1(&scanned, &thief, &[0; 32]));
    let knocked = showing.knocked().await.expect("the B1");
    let attack = async {
        let b2 = next_of(&mut watcher, MessageType::B2, None).await;
        bus.inject(to(&thief, b2.pubkey, MessageType::B3, &[0; 32]));
    };
    let (source, ()) = tokio::join!(knocked.handshake(), attack);
    assert_eq!(source.unwrap_err(), FlowError::BadReveal);
    assert_eq!(published(&bus, MessageType::B4), 0);
}

// ----- B4 and B5: the confirmations -----

#[tokio::test]
async fn a_forged_b2_does_not_stop_the_real_source() {
    // Anybody who saw B1 on a relay can send the Target a B2. The Target answers it too, and waits for the B4 that only
    // the holder of the scanned key can make (a gap of 6.3, filled in 6.12).
    let bus = Bus::new();
    let (shown, scanned) = a_code();
    let mut watcher = bus.relays();
    let forger = Keys::generate();
    let forge = async {
        let b1 = next_of(&mut watcher, MessageType::B1, None).await;
        bus.inject(to(&forger, b1.pubkey, MessageType::B2, &[3; 16]));
        // And a B4 that is not the Source's.
        next_of(&mut watcher, MessageType::B3, None).await;
        bus.inject(to(&forger, b1.pubkey, MessageType::B4, &[4; 32]));
    };
    let showing = ShowingSource::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    let (target, source, ()) = tokio::join!(
        flow_b::scan(bus.relays(), &scanned, Purpose::Link, hi()),
        async { showing.knocked().await?.handshake().await },
        forge
    );
    let (_, shown) = target.expect("the real Source got through");
    let (_, _, check) = source.expect("the Source's handshake");
    assert_eq!(shown, check);
}

#[tokio::test(start_paused = true)]
async fn without_the_sources_b4_the_new_device_shows_no_emoji() {
    // Section 7: someone scanned the code, and the user's device does not get through. Or a relay answers the user's
    // device itself. Either way it hears no B4 it can verify, shows nothing, and the handshake's thirty seconds end it.
    let bus = Bus::new();
    let (_, scanned) = a_code();
    let mut watcher = bus.relays();
    let forger = Keys::generate();
    let forge = async {
        let b1 = next_of(&mut watcher, MessageType::B1, None).await;
        bus.inject(to(&forger, b1.pubkey, MessageType::B2, &[3; 16]));
        let b3 = next_of(&mut watcher, MessageType::B3, None).await;
        // It knows the code's secret and now Te_pub, but not se: any tag_s it makes is wrong.
        let te_pub: [u8; 32] = body(&b3).try_into().expect("32");
        let transcript = Transcript::shown(
            Purpose::Link,
            scanned.rid(),
            &scanned.shower_pub,
            &[0; 32],
            &[3; 16],
            &te_pub,
            &b1.pubkey.to_bytes(),
            &forger.public_key().to_bytes(),
        );
        let guess = SessionKeys::derive(
            &EphemeralKey::generate(),
            &te_pub,
            scanned.qr_secret(),
            transcript,
        )
        .expect("keys");
        bus.inject(to(&forger, b1.pubkey, MessageType::B4, &guess.tag_s()));
    };
    let started = tokio::time::Instant::now();
    let (target, ()) = tokio::join!(
        flow_b::scan(bus.relays(), &scanned, Purpose::Link, hi()),
        forge
    );
    assert_eq!(
        target.unwrap_err(),
        FlowError::Session(SessionError::Timeout)
    );
    assert_eq!(started.elapsed(), limits::HANDSHAKE);
    assert_eq!(published(&bus, MessageType::B5), 0, "no tag_t");
    assert_eq!(published(&bus, MessageType::S1), 0, "no Hello");
}

#[tokio::test]
async fn a_b5_that_does_not_verify_ends_the_session_before_the_rows() {
    // A thief who saw the code plays the Target but answers B4 with a wrong tag_t.
    let bus = Bus::new();
    let (shown, scanned) = a_code();
    let showing = ShowingSource::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    let mut watcher = bus.relays();
    let thief = Keys::generate();
    let te = EphemeralKey::generate();
    bus.inject(valid_b1(&scanned, &thief, &te.public()));
    let knocked = showing.knocked().await.expect("the B1");
    let attack = async {
        let b2 = next_of(&mut watcher, MessageType::B2, None).await;
        bus.inject(to(&thief, b2.pubkey, MessageType::B3, &te.public()));
        next_of(&mut watcher, MessageType::B4, None).await;
        bus.inject(to(&thief, b2.pubkey, MessageType::B5, &[7; 32]));
    };
    let (source, ()) = tokio::join!(knocked.handshake(), attack);
    assert_eq!(source.unwrap_err(), FlowError::BadConfirmation);
}

#[tokio::test(start_paused = true)]
async fn a_session_of_another_purpose_never_shows_emoji() {
    // A recovery Target (#1009) and a linking Source: tag_s and tag_t are wrong both ways.
    let bus = Bus::new();
    let (shown, scanned) = a_code();
    let showing = ShowingSource::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    let (target, source) = tokio::join!(
        flow_b::scan(bus.relays(), &scanned, Purpose::Recover, hi()),
        async { showing.knocked().await?.handshake().await }
    );
    assert_eq!(
        target.unwrap_err(),
        FlowError::Session(SessionError::Timeout)
    );
    // The Target never confirms a session it could not verify: no B5, and the Source's thirty seconds end it.
    assert_eq!(
        source.unwrap_err(),
        FlowError::Session(SessionError::Timeout)
    );
    assert_eq!(published(&bus, MessageType::B5), 0);
}

// ----- Timeouts (6.8) -----

#[tokio::test(start_paused = true)]
async fn a_code_lives_two_minutes() {
    let bus = Bus::new();
    let (shown, _) = a_code();
    let showing = ShowingSource::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    let started = tokio::time::Instant::now();
    assert_eq!(
        showing.knocked().await.unwrap_err(),
        FlowError::Session(SessionError::Timeout)
    );
    assert_eq!(started.elapsed(), limits::QR_LIFETIME);
}

#[tokio::test(start_paused = true)]
async fn b1_to_b5_has_thirty_seconds() {
    let bus = Bus::new();
    let (shown, scanned) = a_code();
    let showing = ShowingSource::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    bus.inject(valid_b1(&scanned, &Keys::generate(), &[9; 32]));
    let knocked = showing.knocked().await.expect("the B1");
    let started = tokio::time::Instant::now();
    assert_eq!(
        knocked.handshake().await.unwrap_err(),
        FlowError::Session(SessionError::Timeout)
    );
    assert_eq!(started.elapsed(), limits::HANDSHAKE);
}

#[tokio::test(start_paused = true)]
async fn a_scan_without_an_answer_in_ten_seconds_scans_again() {
    // Section 7: the code changed while the new device was scanning.
    let bus = Bus::new();
    let (_, scanned) = a_code();
    let started = tokio::time::Instant::now();
    let scanned = flow_b::scan(bus.relays(), &scanned, Purpose::Link, hi()).await;
    assert_eq!(scanned.unwrap_err(), FlowError::NoAnswer);
    assert_eq!(started.elapsed(), limits::ANSWER_WAIT);
}

#[tokio::test(start_paused = true)]
async fn the_rows_and_the_approval_have_ten_minutes() {
    let bus = Bus::new();
    let ((mut target, _), (mut source, _, _)) = handshake(&bus).await;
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
    let code = QrCode::with_secret(Role::Source, [0; 32], SECRET, vec![]);
    let bus = Bus::new();
    let scanned = flow_b::scan(bus.relays(), &code, Purpose::Link, hi()).await;
    assert_eq!(scanned.unwrap_err(), FlowError::BadCode);
    assert!(bus.published.lock().expect("published").is_empty());
}

#[test]
fn each_device_reads_only_the_other_roles_code() {
    // 6.1: a new device that scans another new device's code, and an old one another old one's, stop.
    let source = ShownCode::source(vec![]);
    let target = ShownCode::new(vec![]);
    assert!(QrCode::parse_for(Role::Target, &source.text()).is_ok());
    assert_eq!(
        QrCode::parse_for(Role::Target, &target.text()).unwrap_err(),
        QrError::SameRole
    );
    assert_eq!(
        QrCode::parse_for(Role::Source, &source.text()).unwrap_err(),
        QrError::SameRole
    );
    assert_ne!(*source.text(), *ShownCode::source(vec![]).text());
}

// ----- The rows (6.4) -----

#[test]
fn the_rows_are_the_real_one_and_two_decoys_that_share_no_emoji_with_it() {
    let mut positions = [0usize; 3];
    for round in 0..600u32 {
        let real = [(round % 64) as u8, ((round / 2) % 64) as u8, 63];
        let (rows, right) = rows(real);
        assert_eq!(rows[right], real);
        assert_eq!(rows.iter().filter(|row| **row == real).count(), 1);
        for (index, row) in rows.iter().enumerate() {
            assert!(row.iter().all(|n| *n < 64));
            if index != right {
                assert!(row.iter().all(|n| !real.contains(n)), "a decoy repeats");
            }
        }
        let decoys: Vec<_> = (0..3).filter(|i| *i != right).map(|i| rows[i]).collect();
        assert_ne!(decoys[0], decoys[1]);
        positions[right] += 1;
    }
    // In random order: each place is used, about a third of the time.
    assert!(positions.iter().all(|count| *count > 120), "{positions:?}");
}

// ----- The document's formulas -----

#[test]
fn the_knock_commitment_and_emoji_are_the_documents() {
    let qr_secret = [0x11; 16];
    let rid = Rid::of(&qr_secret);
    let te_pub = [0xaa; 32];
    let target_nostr = [0x33; 32];

    // knock_key = HKDF-SHA256(salt none, ikm = qr_secret, info = label "knock", 32)
    let mut knock_key = [0u8; 32];
    Hkdf::<Sha256>::new(None, &qr_secret)
        .expand(&label("knock"), &mut knock_key)
        .expect("expand");
    assert_eq!(*schedule::knock_key(&qr_secret), knock_key);

    // commitment = SHA-256(label "commit" ‖ Te_pub ‖ rid ‖ target_nostr_pk)
    let mut hash = Sha256::new();
    hash.update(label("commit"));
    hash.update(te_pub);
    hash.update(rid.0);
    hash.update(target_nostr);
    let commitment: [u8; 32] = hash.finalize().into();
    assert_eq!(
        schedule::commitment(&te_pub, rid, &target_nostr),
        commitment
    );

    // knock_tag = HMAC-SHA256(knock_key, commitment ‖ target_nostr_pk)
    let mut mac = Hmac::<Sha256>::new_from_slice(&knock_key).expect("key");
    mac.update(&commitment);
    mac.update(&target_nostr);
    let tag: [u8; 32] = mac.finalize().into_bytes().into();
    assert_eq!(
        schedule::knock_tag(&knock_key, &commitment, &target_nostr),
        tag
    );
    assert!(schedule::verify_knock_tag(
        &knock_key,
        &commitment,
        &target_nostr,
        &tag
    ));
    // Bound to the sender's one-time key and the commitment, and only right with the code's secret.
    assert!(!schedule::verify_knock_tag(
        &knock_key,
        &commitment,
        &[0x34; 32],
        &tag
    ));
    assert!(!schedule::verify_knock_tag(
        &knock_key,
        &[0; 32],
        &target_nostr,
        &tag
    ));
    let other_key = schedule::knock_key(&[0x12; 16]);
    assert!(!schedule::verify_knock_tag(
        &other_key,
        &commitment,
        &target_nostr,
        &tag
    ));
    // The commitment binds each of its parts.
    assert_ne!(
        schedule::commitment(&[0xab; 32], rid, &target_nostr),
        commitment
    );
    assert_ne!(
        schedule::commitment(&te_pub, Rid([0; 16]), &target_nostr),
        commitment
    );
    assert_ne!(schedule::commitment(&te_pub, rid, &[0x34; 32]), commitment);

    // Pinned, for other implementations.
    assert_eq!(
        [
            hex::encode(knock_key),
            hex::encode(commitment),
            hex::encode(tag)
        ],
        [
            "8121bb3188c196759862605450f11f44bfea821d41c7cf79c00ac9b3d94056bc",
            "62f53b040696c6f5817ed4e5b19afbe7f6a731c67ec0baf8635b418b9227a9b2",
            "23e8c23649bd3d4185988bbd61ed0c32279409cd6a2f97e38cd16fb6f962f188"
        ]
    );

    // The emoji: the first 18 bits as three 6-bit numbers, most significant first (as MDK's code.rs reads 42).
    assert_eq!(schedule::check_emoji(&[0, 0, 0]), [0, 0, 0]);
    assert_eq!(schedule::check_emoji(&[0xff, 0xff, 0xff]), [63, 63, 63]);
    assert_eq!(
        schedule::check_emoji(&[0b0000_0100, 0b0000_0000, 0b1100_0000]),
        [1, 0, 3]
    );
    // The last six bits change nothing; the 18th does.
    assert_eq!(
        schedule::check_emoji(&[0x5a, 0x3c, 0x80]),
        schedule::check_emoji(&[0x5a, 0x3c, 0xbf])
    );
    assert_ne!(
        schedule::check_emoji(&[0x5a, 0x3c, 0x80]),
        schedule::check_emoji(&[0x5a, 0x3c, 0x40])
    );
    assert_eq!(
        marmot_pairing::SAS_EMOJI[usize::from(schedule::check_emoji(&[0, 0, 0])[0])].description,
        "Dog"
    );
}

#[test]
fn every_field_of_flow_bs_transcript_changes_the_emoji() {
    // Section 8, man in the middle with two codes: two sessions differ in at least one of these, so their emoji are
    // unrelated (2^-18 to match). And someone who watched the relay cannot compute them: they come from the X25519 secret.
    let se = EphemeralKey::from_bytes([0x41; 32]);
    let te = EphemeralKey::from_bytes([0x42; 32]);
    let fields = |change: usize| {
        let byte = |index: usize, base: u8| if index == change { base ^ 1 } else { base };
        Transcript::shown(
            Purpose::Link,
            Rid([byte(0, 1); 16]),
            &se.public(),
            &[byte(1, 2); 32],
            &[byte(2, 3); 16],
            &te.public(),
            &[byte(3, 4); 32],
            &[byte(4, 5); 32],
        )
    };
    let check = |transcript| {
        SessionKeys::derive(&se, &te.public(), &SECRET, transcript)
            .expect("keys")
            .check()
    };
    let base = check(fields(usize::MAX));
    // Both sides agree.
    let other_side = SessionKeys::derive(&te, &se.public(), &SECRET, fields(usize::MAX))
        .expect("keys")
        .check();
    assert_eq!(base, other_side);
    for change in 0..5 {
        assert_ne!(check(fields(change)), base, "field {change}");
    }
    // Another purpose, another secret.
    let recover = Transcript::shown(
        Purpose::Recover,
        Rid([1; 16]),
        &se.public(),
        &[2; 32],
        &[3; 16],
        &te.public(),
        &[4; 32],
        &[5; 32],
    );
    assert_ne!(check(recover), base);
    let other_secret = SessionKeys::derive(&se, &te.public(), &[0; 16], fields(usize::MAX))
        .expect("keys")
        .check();
    assert_ne!(other_secret, base);
}

#[test]
fn b1_is_the_documents_concatenation() {
    let body = b1_body(&[1; 32], &[2; 32]);
    assert_eq!(body.len(), MessageType::B1.body_len());
    assert_eq!(&body[..32], &[1; 32]);
    assert_eq!(&body[32..], &[2; 32]);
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

#[tokio::test]
async fn a_join_after_the_right_row_sends_no_key_and_the_devices_compare_mdks_emoji() {
    let bus = Bus::new();
    let ((mut target, shown), (mut source, got, check)) = greeted(&bus, join_of(PROFILE)).await;
    // The rows are the same check as for a key: the Target shows its three emoji, the Source finds them.
    assert_eq!(shown, check);
    let Greeting::Join(join) = got else {
        panic!("a join, not {got:?}");
    };
    assert_eq!(join.hello.device_name, "Anna's phone");
    assert_eq!(join.account_pubkey, PROFILE);

    // S8 at once; S7 once the user tapped the right row and approved.
    let (went, ()) = tokio::join!(target.go_ahead(&PROFILE), async {
        source.heard().await.expect("S8");
        source.send_go(go_of(PROFILE)).await.expect("S7");
    });
    assert!(went.expect("the go") == go_of(PROFILE));

    // From the go a late B1 no longer ends the session, as after S2, and the link step goes on.
    let (_, scanned) = a_code();
    bus.inject(valid_b1(&scanned, &Keys::generate(), &[5; 32]));
    let (t, s) = tokio::join!(
        target.compare(&[1; 7], b"slot"),
        source.compare(&[1; 7], b"slot")
    );
    assert_eq!((t.expect("S4"), s.expect("S4")), (true, true));

    // No key was asked for or sent; the relays saw no profile.
    for kind in [MessageType::S1, MessageType::S2, MessageType::S3] {
        assert_eq!(published(&bus, kind), 0, "{kind:?}");
    }
    for event in bus.published.lock().expect("published").iter() {
        let bytes = STANDARD.decode(&event.content).expect("base64");
        assert!(!bytes.windows(32).any(|w| w == PROFILE));
    }
}

#[tokio::test]
async fn a_join_ends_on_the_wrong_row_a_second_scan_or_another_profile() {
    // The wrong row or "None of these", as for a key.
    let bus = Bus::new();
    let ((mut target, _), (mut source, _, _)) = greeted(&bus, join_of(PROFILE)).await;
    source.heard().await.expect("S8");
    source.abort(AbortReason::NotMatched).await;
    assert_eq!(
        target.go_ahead(&PROFILE).await.unwrap_err(),
        FlowError::Aborted(AbortReason::NotMatched)
    );

    // A second valid B1 before the go ends it.
    let bus = Bus::new();
    let ((_target, _), (mut source, _, _)) = greeted(&bus, join_of(PROFILE)).await;
    let (_, scanned) = a_code();
    bus.inject(valid_b1(&scanned, &Keys::generate(), &[5; 32]));
    assert_eq!(source.next().await.unwrap_err(), FlowError::TwoAnswers);

    // Another profile: the Source says so before any row.
    let bus = Bus::new();
    let ((mut target, _), (source, _, _)) = greeted(&bus, join_of(PROFILE)).await;
    source.abort(AbortReason::OtherProfile).await;
    assert_eq!(
        target.go_ahead(&PROFILE).await.unwrap_err(),
        FlowError::Aborted(AbortReason::OtherProfile)
    );
}

#[tokio::test(start_paused = true)]
async fn an_old_source_drops_the_join_and_both_devices_end_within_thirty_seconds() {
    // An older Source does not know S6: it never reads it, waits for S1 until B1's thirty seconds run out, and shows no
    // rows. The new Target hears no S8 and ends: the other device must be updated.
    let bus = Bus::new();
    bus.unknown_to_the_peer(MessageType::S6);
    let (shown, scanned) = a_code();
    let showing = ShowingSource::open(bus.relays(), shown, Purpose::Link)
        .await
        .expect("show");
    let started = tokio::time::Instant::now();
    let (target, source) = tokio::join!(
        async {
            let (mut target, _) =
                flow_b::scan(bus.relays(), &scanned, Purpose::Link, join_of(PROFILE)).await?;
            target.go_ahead(&PROFILE).await
        },
        async { showing.knocked().await?.handshake().await }
    );
    assert_eq!(
        source.unwrap_err(),
        FlowError::Session(SessionError::Timeout)
    );
    assert_eq!(target.unwrap_err(), FlowError::OldPeer);
    assert!(started.elapsed() <= 2 * limits::HANDSHAKE);
}

#[tokio::test]
async fn someone_with_the_key_who_answers_first_is_not_vouched_for() {
    // The Target holds the seven emoji of whoever answered MDK's request first; the Source holds its own. Neither tag
    // verifies on the other side, so the Target never confirms the attacker's group.
    let bus = Bus::new();
    let ((mut target, _), (mut source, _, _)) = greeted(&bus, join_of(PROFILE)).await;
    let (went, ()) = tokio::join!(target.go_ahead(&PROFILE), async {
        source.heard().await.expect("S8");
        source.send_go(go_of(PROFILE)).await.expect("S7");
    });
    went.expect("the go");
    let (t, s) = tokio::join!(
        target.compare(&[11, 12, 13, 14, 15, 16, 17], b"slot"),
        source.compare(&[1, 2, 3, 4, 5, 6, 7], b"slot")
    );
    assert_eq!((t.expect("S4"), s.expect("S4")), (false, false));
}
