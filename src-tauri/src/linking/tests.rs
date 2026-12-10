// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: tests of docs/device-linking-protocol.md sections 6.1, 6.5, 6.8 and 6.9.
//! The handover's base: known-answer vectors of the primitives (RFC 7748, RFC 5869), pinned vectors of this protocol
//! for other implementations, every check and failure case of the sections, and sessions over a fake relay that delivers
//! junk and over a relay in this process. Nothing public is contacted.

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use base64::{Engine, engine::general_purpose::STANDARD};
use chacha20poly1305::{
    ChaCha20Poly1305, Key, KeyInit,
    aead::{Aead, Payload},
};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use nostr::prelude::{
    Event, EventBuilder, Filter, FinalizeEvent, Keys, Kind, PublicKey, Tag, Timestamp,
};
use sha2::{Digest, Sha256};
use tokio::sync::broadcast;
use zeroize::Zeroizing;

use super::{
    KIND, LABEL_PREFIX, Purpose, Role, VERSION, device,
    frame::{
        self, AbortReason, FRAME_LEN, Frame, FrameError, Go, Hello, Identity, IdentityError, Join,
        MAX_RELAYS, PADDED_LEN,
    },
    label,
    limits::{self, Answers, HourlyLimit, LiveSessions, SESSIONS_PER_HOUR, Verdict, WrongTags},
    qr::{QrCode, QrError, Rid},
    schedule::{EphemeralKey, ScheduleError, SessionKeys, Transcript},
    session::{Relays, SdkRelays, Session, SessionError, not_sent, rendezvous_relays},
    wire::{self, Address, MessageType, WireError},
};

// Fixed inputs of the pinned vectors. The X25519 keys are RFC 7748's (section 6.1): Alice is the Source, Bob the Target.
const SE: &str = "77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a";
const SE_PUB: &str = "8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a";
const TE: &str = "5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb";
const TE_PUB: &str = "de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f";
const SHARED: &str = "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742";
const QR_SECRET: [u8; 16] = [0x11; 16];
const SOURCE_NONCE: [u8; 16] = [0x22; 16];
const TARGET_NOSTR: [u8; 32] = [0x33; 32];
const SOURCE_NOSTR: [u8; 32] = [0x44; 32];
const COMMITMENT: [u8; 32] = [0x55; 32];

fn bytes32(text: &str) -> [u8; 32] {
    hex::decode(text)
        .expect("hex")
        .try_into()
        .expect("32 bytes")
}

fn rid() -> Rid {
    Rid::of(&QR_SECRET)
}

fn scan_transcript() -> Transcript {
    Transcript::scan(
        Purpose::Link,
        rid(),
        &bytes32(TE_PUB),
        &bytes32(SE_PUB),
        &SOURCE_NONCE,
        &SOURCE_NOSTR,
    )
}

fn shown_transcript() -> Transcript {
    Transcript::shown(
        Purpose::Link,
        rid(),
        &bytes32(SE_PUB),
        &COMMITMENT,
        &SOURCE_NONCE,
        &bytes32(TE_PUB),
        &TARGET_NOSTR,
        &SOURCE_NOSTR,
    )
}

/// Both sides' keys for a transcript: the Source's and the Target's.
fn both(transcript: Transcript) -> (SessionKeys, SessionKeys) {
    let source = SessionKeys::derive(
        &EphemeralKey::from_bytes(bytes32(SE)),
        &bytes32(TE_PUB),
        &QR_SECRET,
        transcript.clone(),
    )
    .expect("source keys");
    let target = SessionKeys::derive(
        &EphemeralKey::from_bytes(bytes32(TE)),
        &bytes32(SE_PUB),
        &QR_SECRET,
        transcript,
    )
    .expect("target keys");
    (source, target)
}

// ----- Primitives: known answers -----

#[test]
fn x25519_gives_rfc_7748s_answer() {
    let alice = EphemeralKey::from_bytes(bytes32(SE));
    let bob = EphemeralKey::from_bytes(bytes32(TE));
    assert_eq!(hex::encode(alice.public()), SE_PUB);
    assert_eq!(hex::encode(bob.public()), TE_PUB);
    // The shared secret, through the schedule: prk is HKDF-Extract(qr_secret, RFC 7748's answer).
    let (keys, _) = both(scan_transcript());
    let (prk, _) = Hkdf::<Sha256>::extract(Some(&QR_SECRET), &bytes32(SHARED));
    let mut k_confirm_s = [0u8; 32];
    let mut info = label("confirm_s");
    info.extend_from_slice(&scan_transcript().hash());
    Hkdf::<Sha256>::from_prk(&prk)
        .expect("prk")
        .expand(&info, &mut k_confirm_s)
        .expect("expand");
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(&k_confirm_s).expect("key");
    mac.update(scan_transcript().as_bytes());
    assert_eq!(keys.tag_s(), <[u8; 32]>::from(mac.finalize().into_bytes()));
}

#[test]
fn hkdf_gives_rfc_5869s_answer() {
    // Test case 1.
    let ikm = [0x0b; 22];
    let salt: Vec<u8> = (0x00..=0x0c).collect();
    let info: Vec<u8> = (0xf0..=0xf9).collect();
    let (prk, hkdf) = Hkdf::<Sha256>::extract(Some(&salt), &ikm);
    assert_eq!(
        hex::encode(prk),
        "077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5"
    );
    let mut okm = [0u8; 42];
    hkdf.expand(&info, &mut okm).expect("expand");
    assert_eq!(
        hex::encode(okm),
        "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865"
    );
}

// ----- Labels, rid and QR code (6.1) -----

#[test]
fn labels_begin_with_the_protocols_prefix() {
    assert_eq!(LABEL_PREFIX, "peoples.chat/handover/v1/");
    assert_eq!(label("rid"), b"peoples.chat/handover/v1/rid");
    assert_eq!(KIND, 24910);
    assert!((20000..30000).contains(&KIND), "an ephemeral kind (NIP-01)");
    assert_eq!(Purpose::Link.as_bytes(), b"link");
    assert_eq!(Purpose::Recover.as_bytes(), b"recover");
}

#[test]
fn the_rid_is_the_first_half_of_a_labelled_hash_of_the_secret() {
    let mut hash = Sha256::new();
    hash.update(b"peoples.chat/handover/v1/rid");
    hash.update(QR_SECRET);
    assert_eq!(rid().0, hash.finalize()[..16]);
    assert_eq!(rid().to_hex(), "013e4ba967877dbf86e1fbe2f11df7e4");
}

#[test]
fn a_code_has_its_pinned_text() {
    let code = QrCode::with_secret(
        Role::Target,
        bytes32(TE_PUB),
        QR_SECRET,
        vec!["wss://relay.example.org".into()],
    );
    assert_eq!(
        code.encode().as_str(),
        "PCL1:ADPJ5W35PN64DNGTLNQ4F3HEGU3T7A2DZBNXQZ2NVX6H4FDPRAVU6EIRCEIRCEIRCEIRCEIRCEIRCEIXO5ZXGORPF5ZGK3DBPEXGK6DBNVYGYZJON5ZGO"
    );
}

#[test]
fn a_code_reads_back_in_both_roles_with_zero_one_or_two_hints() {
    let hints = [
        vec![],
        vec!["wss://one.example".to_owned()],
        vec![
            "wss://one.example".to_owned(),
            "wss://two.example/path".to_owned(),
        ],
    ];
    for role in [Role::Source, Role::Target] {
        for hint in &hints {
            let code = QrCode::new(role, [7; 32], hint.clone());
            let text = code.encode();
            assert!(text.starts_with("PCL1:"));
            // QR alphanumeric mode: upper-case letters, digits and the colon only.
            assert!(
                text.chars()
                    .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == ':')
            );
            let read = QrCode::parse(&text).expect("a code");
            assert_eq!(read.shower, role);
            assert_eq!(read.shower_pub, [7; 32]);
            assert_eq!(read.qr_secret(), code.qr_secret());
            assert_eq!(read.relay_hints, *hint);
            assert_eq!(read.rid(), code.rid());
            // White space around it, as a scanner may add, is fine.
            assert!(QrCode::parse(&format!(" {}\n", text.as_str())).is_ok());
        }
    }
}

#[test]
fn fresh_codes_have_fresh_secrets() {
    let one = QrCode::new(Role::Target, [7; 32], vec![]);
    let two = QrCode::new(Role::Target, [7; 32], vec![]);
    assert_ne!(one.qr_secret(), two.qr_secret());
    assert_ne!(one.rid(), two.rid());
    assert_ne!(
        EphemeralKey::generate().public(),
        EphemeralKey::generate().public()
    );
}

#[test]
fn a_scanner_refuses_a_code_of_its_own_role() {
    let target_code = QrCode::new(Role::Target, [7; 32], vec![]).encode();
    let source_code = QrCode::new(Role::Source, [7; 32], vec![]).encode();
    assert_eq!(
        QrCode::parse_for(Role::Target, &target_code).unwrap_err(),
        QrError::SameRole
    );
    assert_eq!(
        QrCode::parse_for(Role::Source, &source_code).unwrap_err(),
        QrError::SameRole
    );
    assert_eq!(
        QrCode::parse_for(Role::Source, &target_code)
            .expect("flow A")
            .shower,
        Role::Target
    );
    assert_eq!(
        QrCode::parse_for(Role::Target, &source_code)
            .expect("flow B")
            .shower,
        Role::Source
    );
}

#[test]
fn other_texts_are_not_codes() {
    for text in [
        "",
        "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5",
        "ncryptsec1qgg9947rlpvqu76pj5ecreduf9jxhselq2nae2kghhvd5g7dgjtcxfqtd67p9m0w57lspw8gsq6yphnm8623nsl8xn9j4jdzz84zm3frztj3z7s35vpzmqf6ksu8r89qk5z2zxfmu5gv8th8wclt0h4p",
        "https://peoples.chat/link",
        "pcl1:AAAA",
        "PCL2:AAAA",
    ] {
        assert_eq!(
            QrCode::parse(text).unwrap_err(),
            QrError::NotACode,
            "{text}"
        );
    }
}

fn code_text(bytes: &[u8]) -> String {
    format!("PCL1:{}", data_encoding::BASE32_NOPAD.encode(bytes))
}

fn fixed(flags: u8) -> Vec<u8> {
    let mut bytes = vec![flags];
    bytes.extend_from_slice(&[7; 32]);
    bytes.extend_from_slice(&[9; 16]);
    bytes
}

fn with_hints(flags: u8, hints: &[&[u8]]) -> String {
    let mut bytes = fixed(flags);
    for hint in hints {
        bytes.push(hint.len() as u8);
        bytes.extend_from_slice(hint);
    }
    code_text(&bytes)
}

#[test]
fn damaged_codes_are_refused() {
    let malformed = [
        // Not base32, lower case, padding.
        "PCL1:!!!!".to_owned(),
        code_text(&fixed(0))
            .to_lowercase()
            .replace("pcl1:", "PCL1:"),
        format!("{}====", code_text(&fixed(0))),
        // Too short.
        code_text(&fixed(0)[..48]),
        // Flag bits of a later version.
        code_text(&fixed(0b10)),
        code_text(&fixed(0b11)),
        // Three hints.
        with_hints(
            0,
            &[b"wss://a.example", b"wss://b.example", b"wss://c.example"],
        ),
        // A hint of no length, one cut short, one that is not UTF-8.
        with_hints(0, &[b""]),
        {
            let mut bytes = fixed(0);
            bytes.push(40);
            bytes.extend_from_slice(b"wss://short.example");
            code_text(&bytes)
        },
        with_hints(0, &[&[0x77, 0x73, 0x73, 0x3a, 0x2f, 0x2f, 0xff]]),
        // Hints that are not wss addresses.
        with_hints(0, &[b"ws://plain.example"]),
        with_hints(0, &[b"https://web.example"]),
        with_hints(0, &[b"wss://"]),
        with_hints(1, &[b"not a url"]),
    ];
    for text in malformed {
        assert_eq!(
            QrCode::parse(&text).unwrap_err(),
            QrError::Malformed,
            "{text}"
        );
    }
    // The same bytes with good hints read.
    assert!(
        QrCode::parse(&with_hints(
            1,
            &[b"wss://a.example", b"wss://b.example:4443"]
        ))
        .is_ok()
    );
}

// ----- Key schedule (6.1, 6.2, 6.3, 6.7) -----

#[test]
fn both_sides_derive_the_same_keys_in_both_flows() {
    for transcript in [scan_transcript(), shown_transcript()] {
        let (source, target) = both(transcript);
        assert_eq!(source.tag_s(), target.tag_s());
        assert_eq!(source.tag_t(), target.tag_t());
        assert_ne!(source.tag_s(), source.tag_t());
        assert!(target.verify_tag(Role::Source, &source.tag_s()));
        assert!(source.verify_tag(Role::Target, &target.tag_t()));
        assert_eq!(source.check(), target.check());
    }
}

#[test]
fn the_schedule_has_its_pinned_values() {
    let (scan, _) = both(scan_transcript());
    assert_eq!(
        hex::encode(scan.tag_s()),
        "d0b414ead1fe29094fa1bd21fffedff34d2e31cb47d87d29901734927a661a31"
    );
    let (shown, _) = both(shown_transcript());
    assert_eq!(
        [
            hex::encode(scan.tag_t()),
            hex::encode(shown.tag_s()),
            hex::encode(shown.tag_t()),
            hex::encode(shown.check()),
            hex::encode(shown.bind_tag(Role::Source, &[1, 2, 3, 4, 5, 6, 7], b"kp")),
        ],
        [
            "0a85b17d8161804cead54d9903bc58202c0cad4681ee86a6856de3ce1136c156",
            "79ab3422388daceba616d36fb9e2e4bd667c2a5a8fa6b13ee060d75828bb8c0c",
            "56c12af9c249516700295a9a844565d411f03e9b9370392cebf4729a2408abf7",
            "68bcdc",
            "1fbfffceba9efdf061a6e580712862207746a0548111a5e1fb3dffe938798460",
        ]
    );
}

#[test]
fn the_transcripts_are_the_documents_concatenations() {
    let mut scan = b"linkscan".to_vec();
    scan.extend_from_slice(&rid().0);
    scan.extend_from_slice(&bytes32(TE_PUB));
    scan.extend_from_slice(&bytes32(SE_PUB));
    // Flow A's has no Target Nostr key: the Source cannot know it when it sends A1 (6.10).
    scan.extend_from_slice(&SOURCE_NONCE);
    scan.extend_from_slice(&SOURCE_NOSTR);
    assert_eq!(scan_transcript().as_bytes(), scan);

    let mut shown = b"linkshown".to_vec();
    shown.extend_from_slice(&rid().0);
    shown.extend_from_slice(&bytes32(SE_PUB));
    shown.extend_from_slice(&COMMITMENT);
    shown.extend_from_slice(&SOURCE_NONCE);
    shown.extend_from_slice(&bytes32(TE_PUB));
    shown.extend_from_slice(&TARGET_NOSTR);
    shown.extend_from_slice(&SOURCE_NOSTR);
    assert_eq!(shown_transcript().as_bytes(), shown);
}

#[test]
fn a_low_order_peer_key_is_refused() {
    // All zeros, and one of the other points of small order: the shared secret would be all zeros.
    let one = {
        let mut point = [0u8; 32];
        point[0] = 1;
        point
    };
    for point in [[0u8; 32], one] {
        let result = SessionKeys::derive(
            &EphemeralKey::from_bytes(bytes32(SE)),
            &point,
            &QR_SECRET,
            scan_transcript(),
        );
        assert_eq!(result.unwrap_err(), ScheduleError::LowOrderKey);
    }
}

#[test]
fn a_wrong_tag_is_refused() {
    let (source, target) = both(scan_transcript());
    let good = source.tag_s();
    for bit in [0, 7, 100, 255] {
        let mut bad = good;
        bad[bit / 8] ^= 1 << (bit % 8);
        assert!(!target.verify_tag(Role::Source, &bad));
    }
    // The other role's tag, a short one, an empty one.
    assert!(!target.verify_tag(Role::Target, &good));
    assert!(!target.verify_tag(Role::Source, &good[..31]));
    assert!(!target.verify_tag(Role::Source, &[]));
}

#[test]
fn without_the_qr_secret_no_tag_can_be_made() {
    // A relay that sees both public keys but not the code's secret: its tag does not verify.
    let (_, target) = both(scan_transcript());
    let relay = SessionKeys::derive(
        &EphemeralKey::from_bytes(bytes32(SE)),
        &bytes32(TE_PUB),
        &[0x12; 16],
        scan_transcript(),
    )
    .expect("keys");
    assert!(!target.verify_tag(Role::Source, &relay.tag_s()));
}

#[test]
fn every_field_of_a_transcript_changes_the_tags() {
    let (_, reference) = both(scan_transcript());
    let other = [0xee; 32];
    let nonce = [0xee; 16];
    let variants = [
        Transcript::scan(
            Purpose::Recover,
            rid(),
            &bytes32(TE_PUB),
            &bytes32(SE_PUB),
            &SOURCE_NONCE,
            &SOURCE_NOSTR,
        ),
        Transcript::scan(
            Purpose::Link,
            Rid([0xee; 16]),
            &bytes32(TE_PUB),
            &bytes32(SE_PUB),
            &SOURCE_NONCE,
            &SOURCE_NOSTR,
        ),
        Transcript::scan(
            Purpose::Link,
            rid(),
            &other,
            &bytes32(SE_PUB),
            &SOURCE_NONCE,
            &SOURCE_NOSTR,
        ),
        Transcript::scan(
            Purpose::Link,
            rid(),
            &bytes32(TE_PUB),
            &other,
            &SOURCE_NONCE,
            &SOURCE_NOSTR,
        ),
        Transcript::scan(
            Purpose::Link,
            rid(),
            &bytes32(TE_PUB),
            &bytes32(SE_PUB),
            &nonce,
            &SOURCE_NOSTR,
        ),
        Transcript::scan(
            Purpose::Link,
            rid(),
            &bytes32(TE_PUB),
            &bytes32(SE_PUB),
            &SOURCE_NONCE,
            &other,
        ),
    ];
    for transcript in variants {
        let (source, _) = both(transcript);
        assert!(!reference.verify_tag(Role::Source, &source.tag_s()));
        assert!(!reference.verify_tag(Role::Target, &source.tag_t()));
    }
    // A flow B session can never be completed as a flow A one.
    let (shown, _) = both(shown_transcript());
    assert!(!reference.verify_tag(Role::Source, &shown.tag_s()));
}

#[test]
fn bind_tags_name_their_role_and_what_they_bind() {
    let (source, target) = both(scan_transcript());
    let emoji = [1, 2, 3, 4, 5, 6, 7];
    let tag = source.bind_tag(Role::Source, &emoji, b"kp-ref");
    assert!(target.verify_bind_tag(Role::Source, &emoji, b"kp-ref", &tag));
    assert!(!target.verify_bind_tag(Role::Target, &emoji, b"kp-ref", &tag));
    assert!(!target.verify_bind_tag(Role::Source, &[1, 2, 3, 4, 5, 6, 8], b"kp-ref", &tag));
    assert!(!target.verify_bind_tag(Role::Source, &emoji, b"kp-other", &tag));
    assert_ne!(tag, target.bind_tag(Role::Target, &emoji, b"kp-ref"));
}

// ----- Sealed frames (6.5) -----

pub(super) fn identity() -> Identity {
    let keys = Keys::generate();
    Identity {
        account_pubkey: keys.public_key().to_bytes(),
        secret: Zeroizing::new(keys.secret_key().to_secret_bytes()),
        relays: vec!["wss://relay.one".into(), "wss://relay.two".into()],
        display_name: "Anna".into(),
        picture: "https://pictures.example/anna.png".into(),
        source_slot: "ab".repeat(16),
    }
}

fn every_frame() -> Vec<Frame> {
    vec![
        Frame::Hello(Hello {
            app_version: "1.2.3".into(),
            platform: "iOS".into(),
            device_name: "Anna's phone".into(),
        }),
        Frame::Identity(identity()),
        Frame::Installed,
        Frame::LinkCheck([9; 32]),
        Frame::Abort(AbortReason::NotMatched),
        Frame::Join(Join {
            hello: Hello {
                app_version: "1.2.3".into(),
                platform: "iOS".into(),
                device_name: "Anna's phone".into(),
            },
            account_pubkey: [0x77; 32],
        }),
        Frame::Go(Go {
            account_pubkey: [0x77; 32],
            source_slot: "ab".repeat(16),
        }),
        Frame::JoinHeard,
        Frame::Abort(AbortReason::OtherProfile),
        Frame::Abort(AbortReason::AnsweredElsewhere),
    ]
}

/// Spike #474's frames of a join, byte by byte, for other implementations: S6 is S1's fields and the profile's public
/// key, S7 the profile's public key and the Source's slot, S8 empty; the two new S5 reasons are 8 and 9.
#[test]
fn a_joins_frames_have_their_pinned_contents() {
    let join = Frame::Join(Join {
        hello: Hello {
            app_version: "1.0".into(),
            platform: "iOS".into(),
            device_name: "Bo".into(),
        },
        account_pubkey: [0x77; 32],
    });
    let mut s6 = hex::decode("03312e3003694f5302426f").expect("hex");
    s6.extend_from_slice(&[0x77; 32]);
    assert_eq!(&join.encode().expect("S6")[..], &s6[..]);
    assert_eq!(Frame::decode(MessageType::S6, &s6).expect("S6"), join);

    let go = Frame::Go(Go {
        account_pubkey: [0x77; 32],
        source_slot: "beef".into(),
    });
    let mut s7 = vec![0x77; 32];
    s7.extend_from_slice(&hex::decode("0462656566").expect("hex"));
    assert_eq!(&go.encode().expect("S7")[..], &s7[..]);
    assert_eq!(Frame::decode(MessageType::S7, &s7).expect("S7"), go);

    assert!(Frame::JoinHeard.encode().expect("S8").is_empty());
    assert_eq!(
        Frame::decode(MessageType::S8, &[]).expect("S8"),
        Frame::JoinHeard
    );
    for (reason, code) in [
        (AbortReason::OtherProfile, 8),
        (AbortReason::AnsweredElsewhere, 9),
    ] {
        assert_eq!(&Frame::Abort(reason).encode().expect("S5")[..], &[code]);
        assert_eq!(
            Frame::decode(MessageType::S5, &[code]).expect("S5"),
            Frame::Abort(reason)
        );
    }
    // The types and their place in the associated data: an S6 is never read as an S1, nor an S7 as an S2.
    assert_eq!(
        [MessageType::S6, MessageType::S7, MessageType::S8].map(|kind| kind as u8),
        [0x26, 0x27, 0x28]
    );
    for kind in [MessageType::S6, MessageType::S7, MessageType::S8] {
        assert!(kind.is_sealed());
        assert_eq!(kind.body_len(), FRAME_LEN);
    }
    let (source_keys, target_keys) = both(scan_transcript());
    let (mut target_seal, _) = frame::channel(&target_keys, Role::Target);
    let (_, mut source_open) = frame::channel(&source_keys, Role::Source);
    let sealed = target_seal.seal_frame(&join).expect("seal");
    assert_eq!(
        source_open.open(MessageType::S1, &sealed).unwrap_err(),
        FrameError::Open
    );
    assert_eq!(
        source_open
            .open_frame(MessageType::S6, &sealed)
            .expect("S6"),
        join
    );
    // Cut short, or with something after the last field.
    assert_eq!(
        Frame::decode(MessageType::S6, &s6[..s6.len() - 1]).unwrap_err(),
        FrameError::Content
    );
    assert_eq!(
        Frame::decode(MessageType::S8, &[0]).unwrap_err(),
        FrameError::Content
    );
    let mut long = s7.clone();
    long.push(0);
    assert_eq!(
        Frame::decode(MessageType::S7, &long).unwrap_err(),
        FrameError::Content
    );
}

#[test]
fn every_frame_crosses_and_has_the_same_size() {
    let (source_keys, target_keys) = both(scan_transcript());
    let (mut source_seal, mut source_open) = frame::channel(&source_keys, Role::Source);
    let (mut target_seal, mut target_open) = frame::channel(&target_keys, Role::Target);
    for frame in every_frame() {
        let sealed = source_seal.seal_frame(&frame).expect("seal");
        assert_eq!(sealed.len(), FRAME_LEN);
        assert_eq!(
            target_open.open_frame(frame.kind(), &sealed).expect("open"),
            frame
        );
        let sealed = target_seal.seal_frame(&frame).expect("seal");
        assert_eq!(sealed.len(), FRAME_LEN);
        assert_eq!(
            source_open.open_frame(frame.kind(), &sealed).expect("open"),
            frame
        );
    }
    assert_eq!(MessageType::S2.body_len(), MessageType::S3.body_len());
}

#[test]
fn a_frame_is_the_documents_aead_with_a_counter_nonce() {
    // Recomputed by hand: key seal_s2t, nonce = the counter as 96 bits, AD = version ‖ type ‖ SHA-256(transcript),
    // plaintext = length ‖ content ‖ zeros to 1024.
    let (source_keys, _) = both(scan_transcript());
    let (mut seal, _) = frame::channel(&source_keys, Role::Source);
    let mut k_seal_s2t = [0u8; 32];
    let (prk, _) = Hkdf::<Sha256>::extract(Some(&QR_SECRET), &bytes32(SHARED));
    let mut info = label("seal_s2t");
    info.extend_from_slice(&scan_transcript().hash());
    Hkdf::<Sha256>::from_prk(&prk)
        .expect("prk")
        .expand(&info, &mut k_seal_s2t)
        .expect("expand");
    let cipher = ChaCha20Poly1305::new(Key::from_slice(&k_seal_s2t));
    let mut aad = vec![VERSION, MessageType::S3 as u8];
    aad.extend_from_slice(&scan_transcript().hash());
    for counter in 0u64..3 {
        let sealed = seal.seal(MessageType::S3, b"").expect("seal");
        let mut nonce = [0u8; 12];
        nonce[4..].copy_from_slice(&counter.to_be_bytes());
        let plain = cipher
            .decrypt(
                &nonce.into(),
                Payload {
                    msg: &sealed,
                    aad: &aad,
                },
            )
            .expect("opens with the counter");
        assert_eq!(plain, vec![0u8; PADDED_LEN]);
    }
}

#[test]
fn a_frame_opens_only_with_its_direction_type_transcript_and_turn() {
    let (source_keys, target_keys) = both(scan_transcript());
    let (mut source_seal, mut source_open) = frame::channel(&source_keys, Role::Source);
    let (_, mut target_open) = frame::channel(&target_keys, Role::Target);
    let first = source_seal.seal_frame(&Frame::Installed).expect("seal");
    let second = source_seal.seal_frame(&Frame::Installed).expect("seal");
    // Its own direction: the Source cannot open what it sealed.
    assert_eq!(
        source_open.open(MessageType::S3, &first).unwrap_err(),
        FrameError::Open
    );
    // Another type in the associated data.
    assert_eq!(
        target_open.open(MessageType::S2, &first).unwrap_err(),
        FrameError::Open
    );
    // Out of order: the second before the first.
    assert_eq!(
        target_open.open(MessageType::S3, &second).unwrap_err(),
        FrameError::Open
    );
    // Tampered, cut short.
    let mut tampered = first.clone();
    tampered[10] ^= 1;
    assert_eq!(
        target_open.open(MessageType::S3, &tampered).unwrap_err(),
        FrameError::Open
    );
    assert_eq!(
        target_open
            .open(MessageType::S3, &first[..100])
            .unwrap_err(),
        FrameError::Open
    );
    // Failures left the counter alone: the first opens, then the second; a replay of either does not.
    assert!(target_open.open(MessageType::S3, &first).is_ok());
    assert_eq!(
        target_open.open(MessageType::S3, &first).unwrap_err(),
        FrameError::Open
    );
    assert!(target_open.open(MessageType::S3, &second).is_ok());
    assert_eq!(
        target_open.open(MessageType::S3, &second).unwrap_err(),
        FrameError::Open
    );
    // Another transcript's keys.
    let (other_source, _) = both(shown_transcript());
    let (mut other_seal, _) = frame::channel(&other_source, Role::Source);
    let (_, mut fresh_open) = frame::channel(&target_keys, Role::Target);
    let foreign = other_seal.seal_frame(&Frame::Installed).expect("seal");
    assert_eq!(
        fresh_open.open(MessageType::S3, &foreign).unwrap_err(),
        FrameError::Open
    );
    // Not a sealed type.
    assert_eq!(
        fresh_open.open(MessageType::A1, &first).unwrap_err(),
        FrameError::NotSealed
    );
    assert_eq!(
        source_seal.seal(MessageType::B2, b"").unwrap_err(),
        FrameError::NotSealed
    );
}

/// Seals a padded plaintext as it is, bypassing the sealer's own padding.
fn seal_raw(keys: &SessionKeys, kind: MessageType, padded: &[u8]) -> Vec<u8> {
    let mut k = [0u8; 32];
    let (prk, _) = Hkdf::<Sha256>::extract(Some(&QR_SECRET), &bytes32(SHARED));
    let mut info = label("seal_s2t");
    info.extend_from_slice(&keys.transcript().hash());
    Hkdf::<Sha256>::from_prk(&prk)
        .expect("prk")
        .expand(&info, &mut k)
        .expect("expand");
    let mut aad = vec![VERSION, kind as u8];
    aad.extend_from_slice(&keys.transcript().hash());
    ChaCha20Poly1305::new(Key::from_slice(&k))
        .encrypt(
            &[0u8; 12].into(),
            Payload {
                msg: padded,
                aad: &aad,
            },
        )
        .expect("seal")
}

#[test]
fn padding_that_is_not_zeros_or_a_length_past_the_end_is_refused() {
    let (source_keys, target_keys) = both(scan_transcript());
    let mut padded = vec![0u8; PADDED_LEN];
    padded[PADDED_LEN - 1] = 1;
    let sealed = seal_raw(&source_keys, MessageType::S3, &padded);
    let (_, mut open) = frame::channel(&target_keys, Role::Target);
    assert_eq!(
        open.open(MessageType::S3, &sealed).unwrap_err(),
        FrameError::Content
    );

    let mut padded = vec![0u8; PADDED_LEN];
    padded[..2].copy_from_slice(&1023u16.to_be_bytes());
    let sealed = seal_raw(&source_keys, MessageType::S3, &padded);
    let (_, mut open) = frame::channel(&target_keys, Role::Target);
    assert_eq!(
        open.open(MessageType::S3, &sealed).unwrap_err(),
        FrameError::Content
    );
}

#[test]
fn content_that_is_not_its_types_is_refused() {
    // Something after the last field; a field cut short; a string that is not UTF-8; too many relays; a long name.
    assert_eq!(
        Frame::decode(MessageType::S3, &[0]).unwrap_err(),
        FrameError::Content
    );
    assert_eq!(
        Frame::decode(MessageType::S4, &[0; 31]).unwrap_err(),
        FrameError::Content
    );
    assert_eq!(
        Frame::decode(MessageType::S5, &[]).unwrap_err(),
        FrameError::Content
    );
    assert_eq!(
        Frame::decode(MessageType::S1, &[1, 0xff, 0, 0]).unwrap_err(),
        FrameError::Content
    );
    let mut identity = vec![0u8; 64];
    identity.push(MAX_RELAYS as u8 + 1);
    assert_eq!(
        Frame::decode(MessageType::S2, &identity).unwrap_err(),
        FrameError::Content
    );
    let mut hello = vec![0, 0, 65];
    hello.extend_from_slice(&[b'a'; 65]);
    assert_eq!(
        Frame::decode(MessageType::S1, &hello).unwrap_err(),
        FrameError::Content
    );
    assert_eq!(
        Frame::decode(MessageType::A2, &[]).unwrap_err(),
        FrameError::NotSealed
    );
    // Unknown abort codes are still an abort.
    assert_eq!(
        Frame::decode(MessageType::S5, &[200]).expect("abort"),
        Frame::Abort(AbortReason::Other(200))
    );
}

#[test]
fn a_frame_too_large_for_the_padding_is_not_sent() {
    let mut big = identity();
    big.relays = vec![format!("wss://{}.example", "r".repeat(200)); MAX_RELAYS];
    assert_eq!(
        Frame::Identity(big).encode().unwrap_err(),
        FrameError::TooLarge
    );
    let mut many = identity();
    many.relays = vec!["wss://r.example".into(); MAX_RELAYS + 1];
    assert_eq!(
        Frame::Identity(many).encode().unwrap_err(),
        FrameError::TooLarge
    );
    let long_name = Hello {
        app_version: "1".into(),
        platform: "iOS".into(),
        device_name: "n".repeat(65),
    };
    assert_eq!(
        Frame::Hello(long_name).encode().unwrap_err(),
        FrameError::TooLarge
    );
}

#[test]
fn the_key_installs_only_when_it_is_the_named_accounts() {
    let good = identity();
    assert_eq!(good.verify(), Ok(()));
    let mut other = identity();
    other.account_pubkey = Keys::generate().public_key().to_bytes();
    assert_eq!(other.verify(), Err(IdentityError::Mismatch));
    let mut zero = identity();
    zero.secret = Zeroizing::new([0; 32]);
    assert_eq!(zero.verify(), Err(IdentityError::NotAKey));
    let mut too_big = identity();
    too_big.secret = Zeroizing::new([0xff; 32]);
    assert_eq!(too_big.verify(), Err(IdentityError::NotAKey));
}

#[test]
fn no_secret_shows_in_debug_output() {
    let identity = identity();
    let secret_hex = hex::encode(*identity.secret);
    let code = QrCode::with_secret(Role::Target, [7; 32], QR_SECRET, vec![]);
    let (keys, _) = both(scan_transcript());
    let (seal, open) = frame::channel(&keys, Role::Source);
    let printed = [
        format!("{:?}", Frame::Identity(identity)),
        format!("{code:?}"),
        format!("{keys:?}"),
        format!("{:?}", EphemeralKey::from_bytes(bytes32(SE))),
        format!("{seal:?} {open:?}"),
        format!("{:?}", scan_transcript()),
        format!(
            "{:?}",
            wire::decode_content(&wire::encode_content(MessageType::S3, &[7; FRAME_LEN]))
                .expect("a message")
        ),
    ]
    .join(" ");
    for secret in [
        secret_hex,
        hex::encode(QR_SECRET),
        SE.to_owned(),
        code.encode().to_string(),
    ] {
        assert!(!printed.contains(&secret));
    }
    assert!(!printed.contains("07, 07") && !printed.contains("7, 7, 7"));
}

// ----- Transport and what the relays see (6.1, 6.9) -----

fn now() -> Timestamp {
    Timestamp::now()
}

fn later() -> Timestamp {
    Timestamp::from(now().as_secs() + 60)
}

#[test]
fn every_type_has_one_length_and_the_documents_body() {
    assert_eq!(MessageType::A1.body_len(), 80);
    assert_eq!(MessageType::A2.body_len(), 32);
    assert_eq!(MessageType::B1.body_len(), 64);
    assert_eq!(MessageType::B2.body_len(), 16);
    for kind in [MessageType::B3, MessageType::B4, MessageType::B5] {
        assert_eq!(kind.body_len(), 32);
    }
    for kind in MessageType::ALL {
        assert_eq!(MessageType::from_byte(kind as u8), Some(kind));
        assert_eq!(kind.is_sealed(), kind.body_len() == FRAME_LEN);
    }
    // Until the join (spike #474) this read `0x26`: a release before it drops S6 to S8 as an unknown type, unread, which
    // is why a join with such a Source ends `OldPeer` on the new device.
    assert_eq!(MessageType::from_byte(0x29), None);
    assert_eq!(
        wire::decode_content(&STANDARD.encode([VERSION, 0x29])).unwrap_err(),
        WireError::Type
    );
}

#[test]
fn an_event_carries_only_the_protocols_tags_and_content() {
    let keys = Keys::generate();
    let peer = Keys::generate().public_key();
    let expires = later();
    let first = wire::build_event(
        &keys,
        Address::Rid(rid()),
        MessageType::A1,
        &[1; 80],
        expires,
    );
    assert_eq!(first.kind, Kind::Custom(24910));
    assert_eq!(first.pubkey, keys.public_key());
    let tags: Vec<Vec<String>> = first
        .tags
        .iter()
        .map(|tag| tag.as_slice().to_vec())
        .collect();
    assert_eq!(
        tags,
        vec![
            vec!["x".to_owned(), rid().to_hex()],
            vec!["expiration".to_owned(), expires.as_secs().to_string()],
        ]
    );
    let mut content = vec![VERSION, MessageType::A1 as u8];
    content.extend_from_slice(&[1; 80]);
    assert_eq!(STANDARD.decode(&first.content).expect("base64"), content);

    let later = wire::build_event(
        &keys,
        Address::Peer(peer),
        MessageType::A2,
        &[2; 32],
        expires,
    );
    let tags: Vec<Vec<String>> = later
        .tags
        .iter()
        .map(|tag| tag.as_slice().to_vec())
        .collect();
    assert_eq!(
        tags,
        vec![
            vec!["p".to_owned(), peer.to_hex()],
            vec!["expiration".to_owned(), expires.as_secs().to_string()],
        ]
    );
    // The receiving side takes both.
    let own = peer;
    assert!(matches!(
        wire::accept(&first, Some(rid()), &own, now()),
        Ok((Address::Rid(_), _))
    ));
    assert!(matches!(
        wire::accept(&later, None, &own, now()),
        Ok((Address::Peer(_), _))
    ));
}

fn raw(keys: &Keys, kind: u16, content: &str, tags: Vec<Vec<String>>) -> Event {
    EventBuilder::new(Kind::Custom(kind), content)
        .tags(tags.into_iter().map(|tag| Tag::parse(tag).expect("tag")))
        .finalize(keys)
        .expect("sign")
}

fn tag(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| (*value).to_owned()).collect()
}

#[test]
fn events_that_are_not_this_sessions_messages_are_refused() {
    let keys = Keys::generate();
    let own = Keys::generate().public_key();
    let good_content = wire::encode_content(MessageType::A2, &[2; 32]);
    let p = own.to_hex();
    let expiration = later().as_secs().to_string();
    let past = (now().as_secs() - 1).to_string();
    let x = rid().to_hex();
    let accept = |event: &Event| wire::accept(event, Some(rid()), &own, now()).map(|_| ());

    let base = raw(
        &keys,
        KIND,
        &good_content,
        vec![tag(&["p", &p]), tag(&["expiration", &expiration])],
    );
    assert_eq!(accept(&base), Ok(()));

    let cases: Vec<(Event, WireError)> = vec![
        (
            raw(
                &keys,
                24911,
                &good_content,
                vec![tag(&["p", &p]), tag(&["expiration", &expiration])],
            ),
            WireError::Kind,
        ),
        (
            raw(&keys, KIND, &good_content, vec![tag(&["p", &p])]),
            WireError::Tags,
        ),
        (
            raw(
                &keys,
                KIND,
                &good_content,
                vec![tag(&["expiration", &expiration])],
            ),
            WireError::Tags,
        ),
        (
            raw(
                &keys,
                KIND,
                &good_content,
                vec![
                    tag(&["p", &p]),
                    tag(&["expiration", &expiration]),
                    tag(&["client", "x"]),
                ],
            ),
            WireError::Tags,
        ),
        (
            raw(
                &keys,
                KIND,
                &good_content,
                vec![
                    tag(&["p", &p]),
                    tag(&["x", &x]),
                    tag(&["expiration", &expiration]),
                ],
            ),
            WireError::Tags,
        ),
        (
            raw(
                &keys,
                KIND,
                &good_content,
                vec![
                    tag(&["p", &p]),
                    tag(&["expiration", &expiration]),
                    tag(&["expiration", &expiration]),
                ],
            ),
            WireError::Tags,
        ),
        (
            raw(
                &keys,
                KIND,
                &good_content,
                vec![tag(&["p", &p]), tag(&["expiration", "soon"])],
            ),
            WireError::Tags,
        ),
        (
            raw(
                &keys,
                KIND,
                &good_content,
                vec![
                    tag(&["p", &p, "wss://relay"]),
                    tag(&["expiration", &expiration]),
                ],
            ),
            WireError::Tags,
        ),
        (
            raw(
                &keys,
                KIND,
                &good_content,
                vec![
                    tag(&["p", &Keys::generate().public_key().to_hex()]),
                    tag(&["expiration", &expiration]),
                ],
            ),
            WireError::Address,
        ),
        (
            raw(
                &keys,
                KIND,
                &good_content,
                vec![
                    tag(&["x", &"00".repeat(16)]),
                    tag(&["expiration", &expiration]),
                ],
            ),
            WireError::Address,
        ),
        (
            raw(
                &keys,
                KIND,
                &good_content,
                vec![tag(&["p", &p]), tag(&["expiration", &past])],
            ),
            WireError::Expired,
        ),
        (
            raw(
                &keys,
                KIND,
                "not base64!",
                vec![tag(&["p", &p]), tag(&["expiration", &expiration])],
            ),
            WireError::Content,
        ),
        (
            raw(
                &keys,
                KIND,
                &STANDARD.encode([2u8, 0x02, 0, 0]),
                vec![tag(&["p", &p]), tag(&["expiration", &expiration])],
            ),
            WireError::Version,
        ),
        (
            raw(
                &keys,
                KIND,
                &STANDARD.encode([VERSION, 0x7f]),
                vec![tag(&["p", &p]), tag(&["expiration", &expiration])],
            ),
            WireError::Type,
        ),
        (
            raw(
                &keys,
                KIND,
                &STANDARD.encode([VERSION, 0x02, 1, 2]),
                vec![tag(&["p", &p]), tag(&["expiration", &expiration])],
            ),
            WireError::Length,
        ),
        (
            raw(
                &keys,
                KIND,
                &STANDARD.encode([VERSION]),
                vec![tag(&["p", &p]), tag(&["expiration", &expiration])],
            ),
            WireError::Content,
        ),
        (
            raw(
                &keys,
                KIND,
                &"A".repeat(4000),
                vec![tag(&["p", &p]), tag(&["expiration", &expiration])],
            ),
            WireError::Content,
        ),
    ];
    for (event, error) in cases {
        assert_eq!(accept(&event), Err(error), "{:?}", event.tags);
    }
    // A forged signature: the content changed after signing.
    let mut forged = base.clone();
    forged.content = wire::encode_content(MessageType::A2, &[3; 32]);
    assert_eq!(accept(&forged), Err(WireError::Signature));
    // The rid only counts where this device showed the code.
    let opening = raw(
        &keys,
        KIND,
        &good_content,
        vec![tag(&["x", &x]), tag(&["expiration", &expiration])],
    );
    assert_eq!(
        wire::accept(&opening, None, &own, now()).map(|_| ()),
        Err(WireError::Address)
    );
}

// ----- Limits (6.8) -----

#[test]
fn the_limits_are_the_documents() {
    assert_eq!(limits::QR_LIFETIME, Duration::from_secs(120));
    assert_eq!(limits::FLOW_B_CODE_USES, 1);
    assert_eq!(limits::HANDSHAKE, Duration::from_secs(30));
    assert_eq!(limits::APPROVAL, Duration::from_secs(600));
    assert_eq!(limits::ANSWER_WAIT, Duration::from_secs(10));
    assert_eq!(limits::LIVE_SESSIONS, 1);
    assert_eq!(SESSIONS_PER_HOUR, 10);
    assert_eq!(limits::WRONG_TAGS, 8);
}

#[test]
fn wrong_tags_are_ignored_until_the_eighth() {
    let mut wrong = WrongTags::default();
    for _ in 0..7 {
        assert_eq!(wrong.wrong(), Verdict::Continue);
    }
    assert_eq!(wrong.wrong(), Verdict::End);
    assert_eq!(wrong.count(), 8);
}

#[test]
fn a_second_different_answer_ends_the_session() {
    let mut answers = Answers::default();
    assert!(!answers.answered());
    assert_eq!(answers.valid("first key"), Verdict::Continue);
    assert!(answers.answered());
    // The same again (a relay's duplicate under another id) is not a second answer.
    assert_eq!(answers.valid("first key"), Verdict::Continue);
    assert_eq!(answers.valid("second key"), Verdict::End);
}

#[test]
fn ten_sessions_an_hour() {
    let limit = HourlyLimit::default();
    let start = tokio::time::Instant::now();
    for minute in 0..10 {
        assert!(limit.try_start(start + Duration::from_secs(minute * 60)));
    }
    assert!(!limit.try_start(start + Duration::from_secs(30 * 60)));
    // An hour after the first, one place is free again, and only one.
    assert!(limit.try_start(start + Duration::from_secs(60 * 60)));
    assert!(!limit.try_start(start + Duration::from_secs(60 * 60 + 1)));
}

#[tokio::test]
async fn a_second_start_ends_the_first() {
    let sessions = LiveSessions::default();
    let mut first = sessions.begin();
    assert!(first.is_live());
    let second = sessions.begin();
    assert!(!first.is_live());
    assert!(second.is_live());
    tokio::time::timeout(Duration::from_secs(1), first.superseded())
        .await
        .expect("the first learns it was ended");
}

// ----- Sessions over a fake relay that delivers everything -----

/// Every event to every listener, whatever the filters, as a hostile relay may.
#[derive(Clone)]
pub(super) struct Bus {
    events: broadcast::Sender<Event>,
    pub(super) published: Arc<Mutex<Vec<Event>>>,
    /// Types published but never delivered: what a device of an older version drops unread.
    unknown: Arc<Mutex<Vec<MessageType>>>,
}

impl Bus {
    pub(super) fn new() -> Self {
        Self {
            events: broadcast::channel(256).0,
            published: Arc::default(),
            unknown: Arc::default(),
        }
    }

    /// From now on, messages of `kind` reach nobody, as a peer of an older version that does not know the type drops
    /// them (`wire::decode_content` refuses an unknown type).
    pub(super) fn unknown_to_the_peer(&self, kind: MessageType) {
        self.unknown.lock().expect("unknown").push(kind);
    }

    pub(super) fn relays(&self) -> FakeRelays {
        FakeRelays {
            bus: self.clone(),
            inbox: self.events.subscribe(),
            filters: Arc::default(),
            unreachable: false,
        }
    }

    pub(super) fn inject(&self, event: Event) {
        let _ = self.events.send(event);
    }
}

pub(super) struct FakeRelays {
    bus: Bus,
    inbox: broadcast::Receiver<Event>,
    filters: Arc<Mutex<Vec<Filter>>>,
    unreachable: bool,
}

impl Relays for FakeRelays {
    async fn listen(&mut self, filters: Vec<Filter>) -> Result<(), SessionError> {
        if self.unreachable {
            return Err(SessionError::Unreachable);
        }
        self.filters.lock().expect("filters").extend(filters);
        Ok(())
    }

    async fn publish(&self, event: &Event) -> Result<(), SessionError> {
        self.bus
            .published
            .lock()
            .expect("published")
            .push(event.clone());
        let unknown = wire::decode_content(&event.content).is_ok_and(|message| {
            self.bus
                .unknown
                .lock()
                .expect("unknown")
                .contains(&message.kind)
        });
        if !unknown {
            self.bus.inject(event.clone());
        }
        Ok(())
    }

    async fn next(&mut self) -> Option<Event> {
        self.inbox.recv().await.ok()
    }

    async fn close(&mut self) {}
}

async fn pair(bus: &Bus) -> (Session<FakeRelays>, Session<FakeRelays>) {
    let shower = Session::show(bus.relays(), Role::Target, rid(), Duration::from_secs(60))
        .await
        .expect("show");
    let scanner = Session::scan(bus.relays(), Role::Source, rid(), Duration::from_secs(60))
        .await
        .expect("scan");
    (shower, scanner)
}

#[tokio::test]
async fn the_shower_listens_on_the_rid_and_its_key_before_it_returns() {
    let bus = Bus::new();
    let relays = bus.relays();
    let filters = relays.filters.clone();
    let shower = Session::show(relays, Role::Target, rid(), Duration::from_secs(60))
        .await
        .expect("show");
    let filters = filters.lock().expect("filters").clone();
    assert_eq!(
        filters,
        vec![
            Filter::new()
                .kind(Kind::Custom(KIND))
                .pubkey(shower.nostr_public_key()),
            Filter::new().kind(Kind::Custom(KIND)).custom_tag(
                nostr::prelude::SingleLetterTag::from_char('x').expect("x"),
                rid().to_hex()
            ),
        ]
    );
    let relays = bus.relays();
    let filters = relays.filters.clone();
    let scanner = Session::scan(relays, Role::Source, rid(), Duration::from_secs(60))
        .await
        .expect("scan");
    assert_eq!(
        *filters.lock().expect("filters"),
        vec![
            Filter::new()
                .kind(Kind::Custom(KIND))
                .pubkey(scanner.nostr_public_key())
        ]
    );
    // Fresh throwaway keys per session.
    assert_ne!(shower.nostr_public_key(), scanner.nostr_public_key());
}

#[tokio::test]
async fn no_relay_no_session() {
    let bus = Bus::new();
    let mut relays = bus.relays();
    relays.unreachable = true;
    let result = Session::show(relays, Role::Target, rid(), Duration::from_secs(60)).await;
    assert_eq!(result.unwrap_err(), SessionError::Unreachable);
}

#[tokio::test]
async fn the_scanner_speaks_first_to_the_rid_and_then_to_the_peer() {
    let bus = Bus::new();
    let (mut shower, mut scanner) = pair(&bus).await;
    // The shower has nobody to speak to yet.
    assert_eq!(
        shower.send(MessageType::A2, &[0; 32]).await.unwrap_err(),
        SessionError::NoPeer
    );

    scanner.send(MessageType::A1, &[1; 80]).await.expect("A1");
    let a1 = shower.recv().await.expect("A1 arrives");
    assert_eq!(a1.from, scanner.nostr_public_key());
    assert_eq!(a1.address, Address::Rid(rid()));
    assert_eq!(a1.message.kind, MessageType::A1);
    shower.set_peer(a1.from);
    shower.send(MessageType::A2, &[2; 32]).await.expect("A2");
    let a2 = scanner.recv().await.expect("A2 arrives");
    assert_eq!(a2.address, Address::Peer(scanner.nostr_public_key()));
    scanner.set_peer(a2.from);
    // A second message of the scanner goes to the peer.
    scanner.send(MessageType::B5, &[5; 32]).await.expect("more");
    let published = bus.published.lock().expect("published").clone();
    let tag_names: Vec<String> = published
        .iter()
        .map(|event| event.tags.first().expect("a tag").as_slice()[0].clone())
        .collect();
    assert_eq!(tag_names, ["x", "p", "p"]);
    // A scanner with no peer and its first message sent has nobody to speak to either.
    let (_, mut lone) = pair(&bus).await;
    lone.send(MessageType::A1, &[1; 80]).await.expect("A1");
    assert_eq!(
        lone.send(MessageType::A1, &[1; 80]).await.unwrap_err(),
        SessionError::NoPeer
    );
}

#[tokio::test]
async fn junk_duplicates_and_strangers_are_dropped() {
    let bus = Bus::new();
    let (mut shower, mut scanner) = pair(&bus).await;
    let stranger = Keys::generate();
    let to_shower = shower.nostr_public_key();
    let expiration = later();
    // Junk the relay delivers: another kind, another rid, to another key, a sealed frame as a first message.
    bus.inject(raw(&stranger, 1, "hello", vec![]));
    bus.inject(wire::build_event(
        &stranger,
        Address::Rid(Rid([0; 16])),
        MessageType::A1,
        &[0; 80],
        expiration,
    ));
    bus.inject(wire::build_event(
        &stranger,
        Address::Peer(Keys::generate().public_key()),
        MessageType::A2,
        &[0; 32],
        expiration,
    ));
    bus.inject(wire::build_event(
        &stranger,
        Address::Rid(rid()),
        MessageType::S2,
        &[0; FRAME_LEN],
        expiration,
    ));
    scanner.send(MessageType::A1, &[1; 80]).await.expect("A1");
    let a1 = shower.recv().await.expect("the scanner's A1");
    assert_eq!(a1.from, scanner.nostr_public_key());
    shower.set_peer(a1.from);
    // The same event again, from a second relay, is dropped by its id.
    let again = bus.published.lock().expect("published")[0].clone();
    bus.inject(again);
    // A message to this key from a stranger is dropped once there is a peer; a stranger's answer to the code is not:
    // the flow must see it to end the session on two answers.
    bus.inject(wire::build_event(
        &stranger,
        Address::Peer(to_shower),
        MessageType::A2,
        &[0; 32],
        expiration,
    ));
    let second = wire::build_event(
        &stranger,
        Address::Rid(rid()),
        MessageType::A1,
        &[9; 80],
        expiration,
    );
    bus.inject(second.clone());
    let next = shower.recv().await.expect("the stranger's answer");
    assert_eq!(next.from, stranger.public_key());
    assert_eq!(next.address, Address::Rid(rid()));
    assert_eq!(next.message.body, vec![9; 80]);
}

#[tokio::test]
async fn the_scanner_ignores_messages_to_the_rid() {
    let bus = Bus::new();
    let (_, mut scanner) = pair(&bus).await;
    let stranger = Keys::generate();
    bus.inject(wire::build_event(
        &stranger,
        Address::Rid(rid()),
        MessageType::A1,
        &[0; 80],
        later(),
    ));
    scanner.extend(Duration::from_millis(200));
    assert_eq!(scanner.recv().await.unwrap_err(), SessionError::Timeout);
}

#[tokio::test(start_paused = true)]
async fn a_session_ends_by_itself() {
    let bus = Bus::new();
    let mut shower = Session::show(bus.relays(), Role::Target, rid(), limits::QR_LIFETIME)
        .await
        .expect("show");
    let started = tokio::time::Instant::now();
    assert_eq!(shower.recv().await.unwrap_err(), SessionError::Timeout);
    assert_eq!(started.elapsed(), limits::QR_LIFETIME);
    // The next stage gets its own time.
    shower.extend(limits::HANDSHAKE);
    assert_eq!(shower.recv().await.unwrap_err(), SessionError::Timeout);
    assert_eq!(started.elapsed(), limits::QR_LIFETIME + limits::HANDSHAKE);
}

#[tokio::test]
async fn events_expire_when_the_session_ends() {
    let bus = Bus::new();
    let (_, mut scanner) = pair(&bus).await;
    scanner.extend(limits::HANDSHAKE);
    let before = Timestamp::now().as_secs();
    scanner.send(MessageType::A1, &[1; 80]).await.expect("A1");
    let event = bus.published.lock().expect("published")[0].clone();
    let expiration: u64 = event.tags.as_slice()[1].as_slice()[1]
        .parse()
        .expect("a time");
    assert!(
        (before + 29..=before + 31).contains(&expiration),
        "{expiration} vs {before}"
    );
}

#[tokio::test]
async fn frames_cross_once_the_keys_are_made_and_only_from_the_peer() {
    let bus = Bus::new();
    let (mut target, mut source) = pair(&bus).await;
    let (source_keys, target_keys) = both(scan_transcript());
    // Before the keys: nothing to seal with.
    assert_eq!(
        source.send_frame(&Frame::Installed).await.unwrap_err(),
        SessionError::NotEstablished
    );
    source.send(MessageType::A1, &[1; 80]).await.expect("A1");
    let a1 = target.recv().await.expect("A1");
    target.set_peer(a1.from);
    target.establish(&target_keys);
    target.send(MessageType::A2, &[2; 32]).await.expect("A2");
    let a2 = source.recv().await.expect("A2");
    source.set_peer(a2.from);
    source.establish(&source_keys);

    let hello = every_frame().remove(0);
    target.send_frame(&hello).await.expect("S1");
    let s1 = source.recv().await.expect("S1 arrives");
    assert_eq!(s1.message.body.len(), FRAME_LEN);
    assert_eq!(source.open_frame(&s1).expect("opens"), hello);
    let key = every_frame().remove(1);
    source.send_frame(&key).await.expect("S2");
    let s2 = target.recv().await.expect("S2 arrives");
    assert_eq!(target.open_frame(&s2).expect("opens"), key);
    // A frame from anyone but the peer is not opened.
    let mut forged = s2.clone();
    forged.from = Keys::generate().public_key();
    assert_eq!(
        target.open_frame(&forged).unwrap_err(),
        SessionError::NoPeer
    );
    // A replay of S2 does not open again.
    assert!(matches!(
        target.open_frame(&s2),
        Err(SessionError::Frame(FrameError::Open))
    ));
    // Every event on the relay has the same size per type, and none carries the key or the code's secret.
    let identity_secret = match key {
        Frame::Identity(identity) => identity.secret,
        _ => unreachable!(),
    };
    for event in bus.published.lock().expect("published").iter() {
        let bytes = STANDARD.decode(&event.content).expect("base64");
        assert!(!contains(&bytes, &identity_secret[..]));
        assert!(!contains(&bytes, &QR_SECRET));
        assert!(!contains(&bytes, b"Anna"));
    }
    target.close().await;
    source.close().await;
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle)
}

#[test]
fn the_rendezvous_is_the_defaults_and_at_most_two_hints() {
    let defaults = vec!["wss://a".to_owned(), "wss://b".to_owned()];
    let hints = vec![
        "wss://b".to_owned(),
        "wss://c".to_owned(),
        "wss://d".to_owned(),
    ];
    assert_eq!(
        rendezvous_relays(&defaults, &hints),
        ["wss://a", "wss://b", "wss://c"]
    );
    assert_eq!(rendezvous_relays(&defaults, &[]), defaults);
}

/// #463: the rendezvous relays first, then the runtime's, then the account's, each once; the code adds its hints.
#[test]
fn a_session_uses_the_rendezvous_relays_before_the_runtimes_and_the_accounts() {
    let rendezvous = crate::runtime::deployment::rendezvous_relays();
    let runtime = crate::runtime::deployment::runtime_relays();
    let account: Vec<String> = crate::runtime::deployment::ACCOUNT_RELAYS
        .iter()
        .map(|relay| (*relay).to_owned())
        .collect();
    // A new device: no account yet.
    assert_eq!(
        device::own_relays(&rendezvous, &runtime, &[]),
        [
            "wss://nos.lol",
            "wss://relay.primal.net",
            "wss://relay.us.whitenoise.chat",
            "wss://relay.eu.whitenoise.chat",
            "wss://relay.peoples.chat",
        ]
    );
    // A signed-in device: the account's list adds what is not there yet.
    assert_eq!(
        device::own_relays(&rendezvous, &runtime, &account),
        [
            "wss://nos.lol",
            "wss://relay.primal.net",
            "wss://relay.us.whitenoise.chat",
            "wss://relay.eu.whitenoise.chat",
            "wss://relay.peoples.chat",
            "wss://whitenoise.nostrdev.com",
        ]
    );
    // Development and tests: the runtime's relay only.
    let local = vec!["ws://127.0.0.1:7777".to_owned()];
    assert_eq!(device::own_relays(&[], &local, &local), local);
}

/// #463: a shown code names the rendezvous relays, so both devices meet on them; at most two, and only those a code
/// can carry.
#[test]
fn a_shown_code_names_its_rendezvous_relays() {
    let rendezvous = crate::runtime::deployment::rendezvous_relays();
    let hints = device::shown_hints(&rendezvous);
    assert_eq!(hints, ["wss://nos.lol", "wss://relay.primal.net"]);
    let code = QrCode::new(Role::Target, [7; 32], hints.clone());
    // The screens draw at most 180 bytes (src/features/profile/qrCode.ts, versions 1 to 9 at level M).
    assert!(code.encode().len() <= 180, "{}", code.encode().len());
    let scanned = QrCode::parse_for(Role::Source, &code.encode()).expect("a flow A code");
    assert_eq!(scanned.relay_hints, hints);
    // The scanner's relays then include them even if its own list lacks them.
    let other_version = vec!["wss://relay.us.whitenoise.chat".to_owned()];
    let relays = rendezvous_relays(&other_version, &scanned.relay_hints);
    assert!(relays.contains(&"wss://nos.lol".to_owned()));
    assert!(relays.contains(&"wss://relay.primal.net".to_owned()));
    // A local relay (tests) or more than two: not in a code.
    let many = vec![
        "ws://127.0.0.1:7777".to_owned(),
        "wss://a.example".to_owned(),
        "wss://b.example".to_owned(),
        "wss://c.example".to_owned(),
    ];
    assert_eq!(
        device::shown_hints(&many),
        ["wss://a.example", "wss://b.example"]
    );
    assert!(device::shown_hints(&[]).is_empty());
}

/// #463: a relay's own refusal is a refusal; the client's failures without one are the network.
#[test]
fn a_refusal_is_not_an_outage() {
    assert_eq!(
        not_sent(["blocked: kind 24910 is not accepted by this relay"]),
        SessionError::Refused
    );
    assert_eq!(
        not_sent([
            "relay not connected",
            "blocked: this relay only carries Marmot messaging events",
        ]),
        SessionError::Refused
    );
    assert_eq!(
        not_sent(["restricted: not on the list"]),
        SessionError::Refused
    );
    assert_eq!(
        not_sent(["relay not connected", "timeout"]),
        SessionError::Unreachable
    );
    // whitenoise.nostrdev.com answers without a prefix: alone, it cannot be told from the client's own errors.
    assert_eq!(
        not_sent(["event kind blocked by relay"]),
        SessionError::Unreachable
    );
    assert_eq!(not_sent([]), SessionError::Unreachable);
}

// ----- Two sessions over a relay in this process -----

#[tokio::test(flavor = "multi_thread")]
async fn two_devices_handshake_and_seal_over_a_real_relay() {
    let relay = nostr_sdk::local_relay::MockRelay::run()
        .await
        .expect("relay");
    let url = relay.url().await.to_string();
    // What a relay operator sees: everything of this kind.
    let watcher = SdkRelays::connect(std::slice::from_ref(&url))
        .await
        .expect("watcher");
    let mut watcher = watcher;
    watcher
        .listen(vec![Filter::new().kind(Kind::Custom(KIND))])
        .await
        .expect("watch");

    let target_ephemeral = EphemeralKey::generate();
    let code = QrCode::new(Role::Target, target_ephemeral.public(), vec![]);
    let text = code.encode();
    let relays = rendezvous_relays(std::slice::from_ref(&url), &code.relay_hints);
    let mut target = Session::show(
        SdkRelays::connect(&relays).await.expect("relays"),
        Role::Target,
        code.rid(),
        limits::QR_LIFETIME,
    )
    .await
    .expect("show");

    // The Source scans the code and opens its own session.
    let scanned = QrCode::parse_for(Role::Source, &text).expect("a flow A code");
    let mut source = Session::scan(
        SdkRelays::connect(&relays).await.expect("relays"),
        Role::Source,
        scanned.rid(),
        limits::HANDSHAKE,
    )
    .await
    .expect("scan");
    let source_ephemeral = EphemeralKey::generate();
    let nonce: [u8; 16] = [3; 16];
    let transcript = |_target_nostr: PublicKey, source_nostr: PublicKey| {
        Transcript::scan(
            Purpose::Link,
            scanned.rid(),
            &scanned.shower_pub,
            &source_ephemeral.public(),
            &nonce,
            &source_nostr.to_bytes(),
        )
    };
    // In this test of the transport, the first message just carries bytes; flow_a.rs and its tests do the real A1.
    let mut a1 = source_ephemeral.public().to_vec();
    a1.extend_from_slice(&nonce);
    a1.extend_from_slice(&[0; 32]);
    source.send(MessageType::A1, &a1).await.expect("A1");
    let got = target.recv().await.expect("A1 arrives");
    assert_eq!(got.message.body, a1);
    target.set_peer(got.from);
    let target_keys = SessionKeys::derive(
        &target_ephemeral,
        got.message.body[..32].try_into().expect("Se_pub"),
        code.qr_secret(),
        transcript(target.nostr_public_key(), got.from),
    )
    .expect("keys");
    target.establish(&target_keys);
    target
        .send(MessageType::A2, &target_keys.tag_t())
        .await
        .expect("A2");
    let got = source.recv().await.expect("A2 arrives");
    source.set_peer(got.from);
    let source_keys = SessionKeys::derive(
        &source_ephemeral,
        &scanned.shower_pub,
        scanned.qr_secret(),
        transcript(got.from, source.nostr_public_key()),
    )
    .expect("keys");
    assert!(source_keys.verify_tag(Role::Target, &got.message.body));
    source.establish(&source_keys);

    let key = identity();
    source
        .send_frame(&Frame::Identity(key.clone()))
        .await
        .expect("S2");
    let got = target.recv().await.expect("S2 arrives");
    let Frame::Identity(installed) = target.open_frame(&got).expect("opens") else {
        panic!("an identity");
    };
    assert_eq!(installed.verify(), Ok(()));
    assert_eq!(installed.account_pubkey, key.account_pubkey);
    target.send_frame(&Frame::Installed).await.expect("S3");
    let got = source.recv().await.expect("S3 arrives");
    assert_eq!(source.open_frame(&got).expect("opens"), Frame::Installed);

    // 6.9: the relay saw three one-time keys' events of fixed sizes, with the protocol's tags only, and none of the
    // secrets: not the key, not the code's secret, not the Target's X25519 key (only in the QR code), no names.
    let mut seen = Vec::new();
    while seen.len() < 4 {
        let event = tokio::time::timeout(Duration::from_secs(5), watcher.next())
            .await
            .expect("in time")
            .expect("an event");
        if !seen.iter().any(|known: &Event| known.id == event.id) {
            seen.push(event);
        }
    }
    let authors: std::collections::HashSet<_> = seen.iter().map(|event| event.pubkey).collect();
    assert_eq!(
        authors,
        [source.nostr_public_key(), target.nostr_public_key()].into()
    );
    for event in &seen {
        let names: Vec<&str> = event
            .tags
            .iter()
            .map(|tag| tag.as_slice()[0].as_str())
            .collect();
        assert!(
            names == ["x", "expiration"] || names == ["p", "expiration"],
            "{names:?}"
        );
        let bytes = STANDARD.decode(&event.content).expect("base64");
        let kind = MessageType::from_byte(bytes[1]).expect("a type");
        assert_eq!(bytes.len(), 2 + kind.body_len());
        assert!(!contains(&bytes, &key.secret[..]));
        assert!(!contains(&bytes, &key.account_pubkey));
        assert!(!contains(&bytes, code.qr_secret()));
        assert!(!contains(&bytes, &code.shower_pub));
        assert!(!contains(&bytes, b"Anna"));
    }
    source.close().await;
    target.close().await;
    watcher.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_goes_to_every_relay_and_arrives_once() {
    let one = nostr_sdk::local_relay::MockRelay::run()
        .await
        .expect("relay");
    let two = nostr_sdk::local_relay::MockRelay::run()
        .await
        .expect("relay");
    let urls = vec![one.url().await.to_string(), two.url().await.to_string()];
    let mut watchers = Vec::new();
    for url in &urls {
        let mut watcher = SdkRelays::connect(std::slice::from_ref(url))
            .await
            .expect("watcher");
        watcher
            .listen(vec![Filter::new().kind(Kind::Custom(KIND))])
            .await
            .expect("watch");
        watchers.push(watcher);
    }
    let mut shower = Session::show(
        SdkRelays::connect(&urls).await.expect("relays"),
        Role::Target,
        rid(),
        limits::QR_LIFETIME,
    )
    .await
    .expect("show");
    let mut scanner = Session::scan(
        SdkRelays::connect(&urls).await.expect("relays"),
        Role::Source,
        rid(),
        limits::HANDSHAKE,
    )
    .await
    .expect("scan");
    scanner.send(MessageType::A1, &[1; 80]).await.expect("A1");
    // Each relay has it.
    for watcher in &mut watchers {
        let event = tokio::time::timeout(Duration::from_secs(5), watcher.next())
            .await
            .expect("in time")
            .expect("an event");
        assert_eq!(event.pubkey, scanner.nostr_public_key());
    }
    // The shower hears it from both relays and takes it once.
    let first = shower.recv().await.expect("A1");
    assert_eq!(first.message.body, vec![1; 80]);
    shower.extend(Duration::from_secs(1));
    assert_eq!(shower.recv().await.unwrap_err(), SessionError::Timeout);
    shower.close().await;
    scanner.close().await;
    for mut watcher in watchers {
        watcher.close().await;
    }
}

// ----- Relays that refuse the kind (#463) -----

/// Answers the handover's events `OK false "blocked: …"`, as the White Noise relays and ours did on 10 December 2026.
#[derive(Debug)]
struct RefusesTheKind;

impl nostr_sdk::local_relay::WritePolicy for RefusesTheKind {
    fn admit_event<'a>(
        &'a self,
        event: &'a Event,
        _: &'a std::net::SocketAddr,
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<Output = nostr_sdk::local_relay::WritePolicyResult> + Send + 'a,
        >,
    > {
        use nostr_sdk::local_relay::WritePolicyResult;
        let refused = event.kind == Kind::Custom(KIND);
        Box::pin(async move {
            if refused {
                WritePolicyResult::reject(
                    nostr::message::MachineReadablePrefix::Blocked,
                    "kind 24910 is not accepted by this relay",
                )
            } else {
                WritePolicyResult::Accept
            }
        })
    }
}

/// Closes a subscription to the handover's kind `"blocked: …"`.
#[derive(Debug)]
struct RefusesTheKindsQueries;

impl nostr_sdk::local_relay::QueryPolicy for RefusesTheKindsQueries {
    fn admit_query<'a>(
        &'a self,
        query: &'a mut Filter,
        _: &'a std::net::SocketAddr,
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<Output = nostr_sdk::local_relay::QueryPolicyResult> + Send + 'a,
        >,
    > {
        use nostr_sdk::local_relay::QueryPolicyResult;
        let refused = query
            .kinds
            .as_ref()
            .is_some_and(|kinds| kinds.contains(&Kind::Custom(KIND)));
        Box::pin(async move {
            if refused {
                QueryPolicyResult::reject(
                    nostr::message::MachineReadablePrefix::Blocked,
                    "event kind blocked by relay",
                )
            } else {
                QueryPolicyResult::Accept
            }
        })
    }
}

/// A relay that refuses the kind's events, and with `queries` its subscriptions too.
async fn refusing_relay(queries: bool) -> (nostr_sdk::local_relay::LocalRelay, String) {
    let builder = nostr_sdk::local_relay::LocalRelay::builder().write_policy(RefusesTheKind);
    let builder = if queries {
        builder.query_policy(RefusesTheKindsQueries)
    } else {
        builder
    };
    let relay = builder.build();
    relay.run().await.expect("relay");
    let url = relay.url().await.to_string();
    (relay, url)
}

async fn shower_and_scanner(relays: &[String]) -> (Session<SdkRelays>, Session<SdkRelays>) {
    let shower = Session::show(
        SdkRelays::connect(relays).await.expect("relays"),
        Role::Target,
        rid(),
        Duration::from_secs(30),
    )
    .await
    .expect("show");
    let scanner = Session::scan(
        SdkRelays::connect(relays).await.expect("relays"),
        Role::Source,
        rid(),
        Duration::from_secs(30),
    )
    .await
    .expect("scan");
    (shower, scanner)
}

/// Some relays refuse with `blocked:`, one takes the kind: both messages get through on that one.
#[tokio::test(flavor = "multi_thread")]
async fn a_link_gets_through_on_the_one_relay_that_carries_it() {
    let (_white_noise, white_noise) = refusing_relay(false).await;
    let (_nostrdev, nostrdev) = refusing_relay(true).await;
    let carrier = nostr_sdk::local_relay::MockRelay::run()
        .await
        .expect("relay");
    let relays = vec![white_noise, nostrdev, carrier.url().await.to_string()];
    let (mut shower, mut scanner) = shower_and_scanner(&relays).await;

    scanner
        .send(MessageType::A1, &[1; 80])
        .await
        .expect("A1 goes out though two relays refuse it");
    let got = shower.recv().await.expect("A1 arrives");
    assert_eq!(got.message.body, [1; 80]);
    shower.set_peer(got.from);
    shower
        .send(MessageType::A2, &[2; 32])
        .await
        .expect("A2 goes out");
    let got = scanner.recv().await.expect("A2 arrives");
    assert_eq!(got.message.body, [2; 32]);
    shower.close().await;
    scanner.close().await;
}

/// Every relay refuses: the network is there, no relay would carry the link. Not `Unreachable`.
#[tokio::test(flavor = "multi_thread")]
async fn when_every_relay_refuses_the_link_it_is_refused() {
    let (_white_noise, white_noise) = refusing_relay(false).await;
    let (_peoples, peoples) = refusing_relay(false).await;
    let (_nostrdev, nostrdev) = refusing_relay(true).await;
    // The subscriptions are taken by the first two, the messages by none.
    let relays = vec![white_noise, peoples, nostrdev.clone()];
    let (shower, mut scanner) = shower_and_scanner(&relays).await;
    assert_eq!(
        scanner.send(MessageType::A1, &[1; 80]).await.unwrap_err(),
        SessionError::Refused
    );
    shower.close().await;
    scanner.close().await;
    // A relay that closes the subscription refused it too.
    let refused = Session::show(
        SdkRelays::connect(std::slice::from_ref(&nostrdev))
            .await
            .expect("relays"),
        Role::Target,
        rid(),
        Duration::from_secs(30),
    )
    .await;
    assert_eq!(refused.unwrap_err(), SessionError::Refused);
}

/// No relay answers at all: the network. Not a refusal.
#[tokio::test(flavor = "multi_thread")]
async fn without_a_connection_the_link_is_unreachable() {
    // A port that nothing listens on.
    let port = {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("a free port");
        listener.local_addr().expect("address").port()
    };
    let relays = vec![format!("ws://127.0.0.1:{port}")];
    let shown = Session::show(
        SdkRelays::connect(&relays).await.expect("relays"),
        Role::Target,
        rid(),
        Duration::from_secs(30),
    )
    .await;
    assert_eq!(shown.unwrap_err(), SessionError::Unreachable);
    let scanned = Session::scan(
        SdkRelays::connect(&relays).await.expect("relays"),
        Role::Source,
        rid(),
        Duration::from_secs(30),
    )
    .await;
    assert_eq!(scanned.unwrap_err(), SessionError::Unreachable);
}

/// What each code waited for before it could be shown (#465): a relay that closes the subscription has answered, and
/// is not waited for until the deadline; nor are relays that all close it.
#[tokio::test(flavor = "multi_thread")]
async fn a_relay_that_refuses_the_subscription_is_not_waited_for() {
    let taking = nostr_sdk::local_relay::MockRelay::run()
        .await
        .expect("relay");
    let (_refusing, refusing) = refusing_relay(true).await;
    let urls = vec![taking.url().await.to_string(), refusing.clone()];
    let mut relays = SdkRelays::connect(&urls).await.expect("relays");
    let started = tokio::time::Instant::now();
    relays
        .listen(vec![Filter::new().kind(Kind::Custom(KIND))])
        .await
        .expect("one relay took it");
    let waited = started.elapsed();
    assert!(waited < Duration::from_secs(2), "waited {waited:?}");
    relays.close().await;

    let mut relays = SdkRelays::connect(std::slice::from_ref(&refusing))
        .await
        .expect("relays");
    let started = tokio::time::Instant::now();
    assert_eq!(
        relays
            .listen(vec![Filter::new().kind(Kind::Custom(KIND))])
            .await
            .unwrap_err(),
        SessionError::Refused
    );
    let waited = started.elapsed();
    assert!(waited < Duration::from_secs(2), "waited {waited:?}");
    relays.close().await;
}
