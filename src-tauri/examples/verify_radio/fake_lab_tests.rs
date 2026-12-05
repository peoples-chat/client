// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/examples/verify_radio/hardware_tests.rs, without its
// fixtures. Brian allowed taking the radio code from main (2026-12-03). White Noise has no radio.
//! The whole lab run against two fake MeshCore radios (../fake-radio) on fake USB ports, so that `npm run test:rust`
//! checks what `npm run verify:radio` does on real ones: pairing, records, contacts, a message each way and a reconnect.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use peoples_chat_fake_radio::{Config as Fake, Contact, FakeRadio, pair};
use peoples_chat_lib::radio::Port;
use tempfile::TempDir;

use crate::config::{self, Config};
use crate::lab::{Lab, Timing, Usb};
use crate::link::{FrameLog, Io};
use crate::messages::{NoPower, Waits};
use crate::support;
use crate::{Mode, checks_and_tests};

/// The fake radios' preset and firmware: MeshCore's EU/UK (Narrow) at full power, as the fake reports it.
const LAB: &str = r#"
[lab]
frequency_mhz = 869.618
bandwidth_khz = 62.5
spreading_factor = 8
coding_rate = 8
max_tx_power_dbm = 22

[[radio]]
label = "R1"
usb_serial = "AAAA1111"
firmware = "v1.18.0"

[[radio]]
label = "R2"
usb_serial = "BBBB2222"
firmware = "v1.18.0"

[[radio]]
label = "R3"
ble_name = "MeshCore-TEST"
firmware = "v1.18.0"
"#;

struct Plugged([(&'static str, &'static str, SocketAddr); 2]);

#[async_trait]
impl Usb for Plugged {
    async fn list(&self) -> Result<Vec<Port>, String> {
        Ok(self
            .0
            .iter()
            .map(|(serial, path, _)| Port {
                path: (*path).to_owned(),
                description: None,
                serial_number: Some((*serial).to_owned()),
                signal_dbm: None,
            })
            .collect())
    }

    fn open(&self, path: &str) -> Result<Box<dyn Io>, String> {
        let (_, _, addr) = self
            .0
            .iter()
            .find(|(_, known, _)| *known == path)
            .ok_or("no such port")?;
        let stream = std::net::TcpStream::connect(addr).map_err(|error| error.to_string())?;
        stream
            .set_nonblocking(true)
            .map_err(|error| error.to_string())?;
        let stream = tokio::net::TcpStream::from_std(stream).map_err(|error| error.to_string())?;
        Ok(Box::new(stream))
    }
}

fn lab() -> Config {
    config::parse(LAB).unwrap()
}

fn waits() -> Waits {
    Waits {
        delivery: Duration::from_secs(30),
        advert: Duration::from_secs(5),
        app: Duration::from_secs(60),
        closed: Duration::from_secs(2),
        reconnect: Duration::from_secs(30),
        idle: Duration::from_secs(3),
    }
}

/// One whole run, as `npm run verify:radio` makes it, over two fake radios: how it ended, what it printed, and its frame
/// log with its folder.
async fn run(
    radios: &(FakeRadio, FakeRadio),
) -> (Result<(), String>, String, TempDir, Arc<FrameLog>) {
    run_as(radios, Mode::Messages).await
}

/// One whole run in `mode`.
async fn run_as(
    radios: &(FakeRadio, FakeRadio),
    mode: Mode,
) -> (Result<(), String>, String, TempDir, Arc<FrameLog>) {
    let folder = TempDir::new().unwrap();
    let log = FrameLog::create(folder.path()).unwrap();
    let config = lab();
    let lab = Lab {
        config: &config,
        usb: Arc::new(Plugged([
            ("AAAA1111", "/dev/cu.fake1", radios.0.addr()),
            ("BBBB2222", "/dev/cu.fake2", radios.1.addr()),
        ])),
        power: &NoPower,
        log: log.clone(),
        timing: Timing::default(),
    };
    let mut out = Vec::new();
    let result = checks_and_tests(&lab, waits(), mode, &mut out).await;
    (result, String::from_utf8(out).unwrap(), folder, log)
}

fn unix_now() -> u32 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as u32
}

async fn radios() -> (FakeRadio, FakeRadio) {
    pair(Fake::default(), Fake::default()).await.unwrap()
}

/// The commands the harness sent, in order: to which radio, and their codes.
fn sent_commands(log: &FrameLog) -> Vec<(String, u8)> {
    std::fs::read_to_string(log.path())
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
        .filter(|frame| frame["dir"] == "to_radio")
        .map(|frame| {
            let command = hex::decode(frame["frame"].as_str().unwrap()).unwrap();
            (frame["radio"].as_str().unwrap().to_owned(), command[0])
        })
        .collect()
}

/// The whole run, with the first message lost once: pairing, records, contacts, a message each way and a reconnect, in
/// the order the run checks them.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_apps_pass_every_check_over_two_radios() {
    support::scenario(async {
        let radios = radios().await;
        radios.0.lose_next_messages(1);
        let (result, out, _folder, log) = run(&radios).await;
        result.unwrap_or_else(|error| panic!("{error}\n{out}"));
        let mut rest = out.as_str();
        for expected in [
            // The Bluetooth radio is left alone.
            "R3: not on USB (MeshCore-TEST), not checked",
            "ok R1: responds",
            "ok R2: responds",
            // Neither holds the other when the apps start.
            "ok R1: R2 isn't in its contacts",
            "ok R2: R1 isn't in its contacts",
            // Pairing reads the radio's settings and keeps them as they are.
            "ok R1: paired on /dev/cu.fake1, 869618 kHz, 62500 Hz, SF 8, CR 8",
            "ok R2: paired on /dev/cu.fake2",
            // The radio records, on both sides.
            "ok R1: stored R2's radio record",
            "ok R2: stored R1's radio record",
            // The apps add each other's radio from them, before any advert.
            "ok R1: its app added R2's radio to its contacts",
            "ok R2: its app added R1's radio to its contacts",
            // Idle with the relay: nothing on the air (#52).
            "ok R1: idle with the relay for 3 s",
            "none that transmits",
            "ok R2: idle with the relay for 3 s",
            "none that transmits",
            // Reachable by radio before anything was heard.
            "ok R1: contact reachable by radio, their radio not heard yet",
            "ok R2: contact reachable by radio, their radio not heard yet",
            // Idle without it, reachable by radio: still nothing.
            "ok R1: idle without the relay for 3 s",
            "ok R2: idle without the relay for 3 s",
            "ok R1: heard R2's advert",
            "ok R2: heard R1's advert",
            // Sent, arrived and confirmed, with the one retry.
            "ok \"Lab message 1\" from R1 to R2",
            "1 retries",
            "ok \"Lab reply\" from R2 to R1",
            // The port closes, the app reconnects, the next message arrives.
            "ok R2: serial port closed",
            "ok R2: reconnected by itself",
            "ok \"Lab message 2\" from R1 to R2",
        ] {
            let at = rest
                .find(expected)
                .unwrap_or_else(|| panic!("missing {expected:?} in:\n{out}"));
            rest = &rest[at + expected.len()..];
        }
        // Nothing that changes a radio's firmware or settings was even tried.
        let frames = std::fs::read_to_string(log.path()).unwrap();
        assert!(!frames.contains("\"blocked\""));
        let sent = sent_commands(&log);
        for (radio, code) in &sent {
            assert!(![11, 12, 19, 23, 24, 51].contains(code), "{radio}: {code}");
        }
        // Both radios sent a message and an advert.
        for radio in ["R1", "R2"] {
            for code in [2, 7] {
                assert!(sent.contains(&(radio.to_owned(), code)), "{radio}: {code}");
            }
        }
    })
    .await;
}

/// The outage run (#49), as `npm run verify:radio -- --outage` makes it, over two fake radios: online by the relay only,
/// two texts and a reply by radio while the relay is away, a mention that waits, and the relay copies once it is back,
/// each shown once. The checks of each step are in outage.rs; this test sees them pass in order, and reads the frame log.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn one_chat_survives_a_relay_outage_over_two_radios() {
    support::scenario(async {
        let radios = radios().await;
        let (result, out, _folder, log) = run_as(&radios, Mode::Outage).await;
        result.unwrap_or_else(|error| panic!("{error}\n{out}"));
        let mut rest = out.as_str();
        for expected in [
            "ok R1: paired on /dev/cu.fake1",
            "ok R2: its app added R1's radio to its contacts",
            // 1.
            "ok step 1, online: \"Outage 1: by the relay\" from R1 to R2: by the relay only",
            "no text to either radio in the frame log",
            // 2.
            "ok step 2, relay offline: both chats reachable by radio",
            "ok \"Outage 2: by radio, first\" from R1 to R2: arrived after",
            "ok \"Outage 3: by radio, second\" from R1 to R2: arrived after",
            "ok R2: both texts in the timeline once each, in order, marked as by radio",
            // 3.
            "ok \"Outage 4: the reply, by radio\" from R2 to R1: arrived after",
            "ok R1: the reply in the timeline once, marked as by radio",
            // 5, while offline.
            "ok step 5, offline: a text with a mention from R1 waits for the relay",
            // 4.
            "ok step 4, relay back",
            "ok R2: the relay copy of \"Outage 2: by radio, first\" arrived",
            "ok R2: the relay copy of \"Outage 3: by radio, second\" arrived",
            "ok R1: the relay copy of \"Outage 4: the reply, by radio\" arrived",
            "ok R2: the relay copy of \"Outage 5: nostr:npub",
            "ok step 4: each message once in both timelines, at its sender's time; the radio marks kept",
            "ok step 5: the text with a mention went by the relay",
        ] {
            let at = rest
                .find(expected)
                .unwrap_or_else(|| panic!("missing {expected:?} in:\n{out}"));
            rest = &rest[at + expected.len()..];
        }
        // The message tests' own steps don't run.
        assert!(!out.contains("advert"), "{out}");
        assert!(!out.contains("serial port closed"), "{out}");
        // Three texts on the air, one from R2; never the online one nor the mention. No setting touched.
        assert_eq!(log.sent("R1", 2).unwrap(), 2, "{out}");
        assert_eq!(log.sent("R2", 2).unwrap(), 1, "{out}");
        let frames = std::fs::read_to_string(log.path()).unwrap();
        assert!(!frames.contains("\"blocked\""));
        for (radio, code) in sent_commands(&log) {
            assert!(![11, 12, 19, 23, 24, 51].contains(&code), "{radio}: {code}");
        }
    })
    .await;
}

/// The outage run with `--outage-noticed` (#1042), over two fake radios: the run tells MDK nothing when the relay is
/// back; each app notices it in MDK's relay liveness, runs its recovery, and the relay copies and the mention arrive
/// within 15 s of the relay's return.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_apps_notice_the_relays_return_without_being_told() {
    support::scenario(async {
        let radios = radios().await;
        let (result, out, _folder, _) = run_as(&radios, Mode::OutageNoticed).await;
        result.unwrap_or_else(|error| panic!("{error}\n{out}"));
        let mut rest = out.as_str();
        for expected in [
            "ok step 5, offline: a text with a mention from R1 waits for the relay",
            "ok R1: noticed the relay's return",
            "with nothing told",
            "ok R2: noticed the relay's return",
            "ok step 4, relay back",
            "ok R2: the relay copy of \"Outage 2: by radio, first\" arrived",
            "ok R2: the relay copy of \"Outage 3: by radio, second\" arrived",
            "ok R1: the relay copy of \"Outage 4: the reply, by radio\" arrived",
            "ok R2: the relay copy of \"Outage 5: nostr:npub",
            "ok step 4: each message once in both timelines, at its sender's time; the radio marks kept",
        ] {
            let at = rest
                .find(expected)
                .unwrap_or_else(|| panic!("missing {expected:?} in:\n{out}"));
            rest = &rest[at + expected.len()..];
        }
    })
    .await;
}

/// The outage run fails when a text by radio is never confirmed: R1 loses the first one and its retry, so the run stops
/// there, before the relay comes back.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_outage_run_fails_when_a_radio_text_is_never_confirmed() {
    support::scenario(async {
        let radios = radios().await;
        radios.0.lose_next_messages(2);
        let (result, out, _folder, _) = run_as(&radios, Mode::Outage).await;
        let error = result.unwrap_err();
        assert!(
            error.contains("\"Outage 2: by radio, first\" from R1 to R2")
                && error.contains("timed out after 1 retries"),
            "{error}\n{out}"
        );
        assert!(!out.contains("relay back"), "{out}");
    })
    .await;
}

/// What the lab's radios did: their clocks read May 2024, while each held a later advert time for the other. The run sets
/// both clocks before it relies on an advert.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stale_clock_is_set_before_adverts_are_relied_on() {
    support::scenario(async {
        let radios = radios().await;
        radios.0.set_clock(1_715_824_653);
        radios.1.set_clock(1_715_824_066);
        let (result, out, _folder, log) = run(&radios).await;
        result.unwrap_or_else(|error| panic!("{error}\n{out}"));

        for radio in [&radios.0, &radios.1] {
            assert!(radio.clock().abs_diff(unix_now()) < 10, "{}", radio.clock());
        }
        // The time before and after is logged, before anything about adverts.
        let heard = out.find("heard R2's advert").unwrap();
        for (radio, before) in [("R1", "171582465"), ("R2", "171582406")] {
            let line = out
                .lines()
                .find(|line| line.starts_with(&format!("ok {radio}: clock set")))
                .unwrap_or_else(|| panic!("{radio}'s clock wasn't set:\n{out}"));
            assert!(line.contains(&format!("it read {before}")), "{line}");
            assert!(line.contains(" after (Unix seconds)"), "{line}");
            assert!(out.find(line).unwrap() < heard, "{out}");
        }
        // On the wire: both clocks are set (6) before either radio advertises (7).
        let sent = sent_commands(&log);
        let advert = sent.iter().position(|(_, code)| *code == 7).unwrap();
        for radio in ["R1", "R2"] {
            let set = sent
                .iter()
                .position(|(to, code)| to == radio && *code == 6)
                .unwrap();
            assert!(set < advert, "{sent:?}");
        }
    })
    .await;
}

/// A radio that is ahead refuses to go back. Its adverts are newer all the same.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_clock_that_is_ahead_is_left_alone() {
    support::scenario(async {
        let radios = radios().await;
        let ahead = unix_now() + 3_600;
        radios.0.set_clock(ahead);
        let (result, out, _folder, _) = run(&radios).await;
        result.unwrap_or_else(|error| panic!("{error}\n{out}"));
        assert!(out.contains("ok R1: clock left alone, not behind"), "{out}");
        assert!(radios.0.clock() >= ahead);
    })
    .await;
}

/// An advert time that R1 held for R2, later than any time R2 can be set to now, would keep R1 from reporting R2's
/// adverts. The run takes the contacts off first, so it goes, and the app puts R2 back.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stale_contact_is_replaced_by_the_apps_own() {
    support::scenario(async {
        let radios = radios().await;
        radios
            .0
            .add_contact(Contact {
                public_key: radios.1.public_key(),
                name: "R2".to_owned(),
                kind: 1,
                last_advert: unix_now() + 3_600,
            })
            .unwrap();
        let (result, out, _folder, _) = run(&radios).await;
        result.unwrap_or_else(|error| panic!("{error}\n{out}"));
    })
    .await;
}

/// R1 reports none of R2's adverts. The run fails, and doesn't try a message instead.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_missing_advert_fails_the_run() {
    support::scenario(async {
        // Everything R2 puts on the air is lost.
        let radios = pair(
            Fake::default(),
            Fake {
                loss: 1.0,
                ..Fake::default()
            },
        )
        .await
        .unwrap();
        let (result, out, _folder, log) = run(&radios).await;
        let error = result.unwrap_err();
        assert!(
            error.contains("R1: reported none of R2's 3 adverts"),
            "{error}\n{out}"
        );
        assert!(!out.contains("heard R2's advert"), "{out}");
        // No message went on the air (2).
        let sent = sent_commands(&log);
        assert!(sent.iter().all(|(_, code)| *code != 2), "{sent:?}");
    })
    .await;
}

/// A message lost on the air twice, its retry too, fails the run before the reconnect.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_message_lost_twice_fails_the_run() {
    support::scenario(async {
        let radios = radios().await;
        radios.0.lose_next_messages(2);
        let (result, out, _folder, _) = run(&radios).await;
        let error = result.unwrap_err();
        assert!(
            error.contains("timed out after 1 retries: it didn't arrive"),
            "{error}\n{out}"
        );
        assert!(!out.contains("serial port closed"), "{out}");
    })
    .await;
}

/// A radio on another preset than the lab's is refused before the apps start, so nothing goes on the air.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_radio_off_the_lab_preset_stops_the_run_before_anything_is_sent() {
    support::scenario(async {
        let radios = pair(
            Fake::default(),
            Fake {
                frequency_khz: 869_525,
                ..Fake::default()
            },
        )
        .await
        .unwrap();
        let (result, out, _folder, log) = run(&radios).await;
        let error = result.unwrap_err();
        assert!(
            error.contains("R2: frequency is 869.525 MHz, the lab preset is 869.618 MHz"),
            "{error}\n{out}"
        );
        let sent = sent_commands(&log);
        assert!(
            sent.iter().all(|(_, code)| [1, 22, 4].contains(code)),
            "{sent:?}"
        );
    })
    .await;
}
