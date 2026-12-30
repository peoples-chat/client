// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#498). White Noise has no radio.
//! The radio log: one line for each thing that happens on the link to the radio, with its time, so that a problem on a
//! phone can be explained from what the phone shows (This radio → Advanced → Radio log). Link events (the scan and what it
//! found, bonding, connecting, the MTU, services, notifications, a failed link check, a lost link, the wait before the next
//! look, the link back), each command the app sends the radio and its answer, and the messages that waited on the radio,
//! were collected, and were taken or refused by the inbox. Never a message's text, a key or the PIN: lines carry what
//! happened and why, and [`sanitize`] cuts what looks like a key or a packet out of any line that slips one in.
//!
//! The lines come from the `log` calls of the radio's modules ([`install`] bridges them: `log::warn!` and `log::info!`
//! in `radio/` and in `plugins/radio.rs`), and from the phone's Bluetooth stack, whose steps the plugin sends with the
//! link's messages. The last [`KEPT_LINES`] are kept in the account's folder, in [`LOG_FILE`], which is rotated to
//! [`OLD_LOG_FILE`] when it holds as many, so they outlive a restart. On a phone each line also goes to the system's log
//! ([`set_mirror`]): logcat under the tag `PeoplesRadio` on Android, the unified log under `chat.peoples.radio` on iOS.

use std::collections::VecDeque;
use std::fs::OpenOptions;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

/// How many lines the log keeps.
pub const KEPT_LINES: usize = 2_000;
/// The file the lines are written to, in the account's folder.
pub const LOG_FILE: &str = "radio.log";
/// The lines before those of [`LOG_FILE`]: the file is renamed to this once it holds [`KEPT_LINES`].
pub const OLD_LOG_FILE: &str = "radio.log.1";
/// The longest run of key or packet characters a line keeps: longer runs are cut ([`sanitize`]).
const LONGEST_RUN: usize = 31;
/// What a run of hex keeps of itself: the first six bytes, as MeshCore names a radio.
const HEX_KEPT: usize = 12;

/// One account's radio log.
pub struct RadioLog {
    folder: PathBuf,
    inner: Mutex<Inner>,
}

struct Inner {
    /// The last [`KEPT_LINES`] lines, the oldest first.
    lines: VecDeque<String>,
    /// How many lines [`LOG_FILE`] holds.
    in_file: usize,
}

impl RadioLog {
    /// The log in `folder`, with the lines it kept.
    pub fn open(folder: &Path) -> Self {
        let read = |name: &str| -> Vec<String> {
            std::fs::read_to_string(folder.join(name))
                .map(|text| text.lines().map(str::to_owned).collect())
                .unwrap_or_default()
        };
        let current = read(LOG_FILE);
        let in_file = current.len();
        let mut lines: VecDeque<String> = read(OLD_LOG_FILE).into_iter().chain(current).collect();
        while lines.len() > KEPT_LINES {
            lines.pop_front();
        }
        Self {
            folder: folder.to_owned(),
            inner: Mutex::new(Inner { lines, in_file }),
        }
    }

    pub fn folder(&self) -> &Path {
        &self.folder
    }

    /// Writes `text` as a line of the time `at_ms` (milliseconds since the Unix epoch), and returns the line.
    pub fn write(&self, at_ms: u64, text: &str) -> String {
        let line = format!("{} {}", timestamp(at_ms), sanitize(text));
        let mut inner = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        inner.lines.push_back(line.clone());
        while inner.lines.len() > KEPT_LINES {
            inner.lines.pop_front();
        }
        if inner.in_file >= KEPT_LINES {
            // The old file goes; the lines of this one are the old ones now.
            if let Err(error) =
                std::fs::rename(self.folder.join(LOG_FILE), self.folder.join(OLD_LOG_FILE))
            {
                eprintln!("could not rotate the radio log: {error}");
            }
            inner.in_file = 0;
        }
        let appended = OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.folder.join(LOG_FILE))
            .and_then(|mut file| writeln!(file, "{line}"));
        match appended {
            Ok(()) => inner.in_file += 1,
            Err(error) => eprintln!("could not write the radio log: {error}"),
        }
        line
    }

    /// The lines kept, the newest first.
    pub fn lines(&self) -> Vec<String> {
        let inner = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        inner.lines.iter().rev().cloned().collect()
    }
}

/// The log lines go to: that of the account whose radio path opened last.
static CURRENT: Mutex<Option<Arc<RadioLog>>> = Mutex::new(None);
/// What takes each line besides the file.
type Mirror = Box<dyn Fn(&str) + Send + Sync>;

/// Where each line goes besides: the phone's own log.
static MIRROR: OnceLock<Mirror> = OnceLock::new();

/// The log in `folder`, which the lines go to from now on: the one they went to already when it is that folder's.
pub fn use_folder(folder: &Path) -> Arc<RadioLog> {
    let mut current = CURRENT.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(log) = current.as_ref().filter(|log| log.folder == folder) {
        return Arc::clone(log);
    }
    let log = Arc::new(RadioLog::open(folder));
    *current = Some(Arc::clone(&log));
    log
}

/// Sends each line to `mirror` too, from now on: the system's log on a phone. Once.
pub fn set_mirror(mirror: impl Fn(&str) + Send + Sync + 'static) {
    let _ = MIRROR.set(Box::new(mirror));
}

/// Writes `text` to the radio log of the moment, and to the mirror.
pub fn note(text: &str) {
    let log = CURRENT
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone();
    let now = now_ms();
    let line = match log {
        Some(log) => log.write(now, text),
        None => format!("{} {}", timestamp(now), sanitize(text)),
    };
    if let Some(mirror) = MIRROR.get() {
        mirror(&line);
    }
}

/// The `log` calls of the radio's modules, into the radio log.
struct Bridge;

static BRIDGE: Bridge = Bridge;

/// The modules outside this crate whose `log` calls go to the radio log too: what [`install`] was given first.
static ALSO: OnceLock<&'static [&'static str]> = OnceLock::new();

/// The modules whose `log` calls go to the radio log: this crate's, and those of `also`, which the app names: its radio
/// module and its bridge to the phone's Bluetooth.
fn is_radio_target(target: &str, also: &[&str]) -> bool {
    const CRATE: &str = env!("CARGO_CRATE_NAME");
    std::iter::once(&CRATE).chain(also).any(|module| {
        target
            .strip_prefix(module)
            .is_some_and(|after| after.is_empty() || after.starts_with("::"))
    })
}

impl log::Log for Bridge {
    fn enabled(&self, metadata: &log::Metadata) -> bool {
        metadata.level() <= log::Level::Info
            && is_radio_target(metadata.target(), ALSO.get().copied().unwrap_or_default())
    }

    fn log(&self, record: &log::Record) {
        if !self.enabled(record.metadata()) {
            return;
        }
        let text = match record.level() {
            log::Level::Error => format!("error: {}", record.args()),
            log::Level::Warn => format!("warning: {}", record.args()),
            _ => record.args().to_string(),
        };
        note(&text);
    }

    fn flush(&self) {}
}

/// Has the `log` calls of the radio's modules write the radio log: this crate's, and the modules `also` names by their
/// paths (`my_crate::radio`). The app does it as it starts; tests that read the log too. Nothing changes when a logger is
/// set already, and the first call's `also` stays.
pub fn install(also: &'static [&'static str]) {
    let _ = ALSO.set(also);
    if log::set_logger(&BRIDGE).is_ok() {
        log::set_max_level(log::LevelFilter::Info);
    }
}

/// `text` on one line, with any run of key or packet characters longer than [`LONGEST_RUN`] cut: hex to its first six
/// bytes, what a radio's address on the mesh is, anything else (base64, as a packet or a key in a record) to `[…]`.
pub fn sanitize(text: &str) -> String {
    let flat: String = text
        .chars()
        .map(|character| {
            if character.is_control() {
                ' '
            } else {
                character
            }
        })
        .collect();
    let mut out = String::with_capacity(flat.len());
    let mut run = String::new();
    let flush = |run: &mut String, out: &mut String| {
        if run.chars().count() > LONGEST_RUN {
            if run.chars().all(|character| character.is_ascii_hexdigit()) {
                out.extend(run.chars().take(HEX_KEPT));
                out.push('…');
            } else {
                out.push_str("[…]");
            }
        } else {
            out.push_str(run);
        }
        run.clear();
    };
    for character in flat.chars() {
        if character.is_ascii_alphanumeric() || matches!(character, '+' | '/' | '=') {
            run.push(character);
        } else {
            flush(&mut run, &mut out);
            out.push(character);
        }
    }
    flush(&mut run, &mut out);
    out
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}

/// `at_ms` as `2026-12-11 14:03:22.123Z`, in UTC: the phone's log stamps its own lines, in its own time zone.
pub fn timestamp(at_ms: u64) -> String {
    let millis = at_ms % 1000;
    let seconds = at_ms / 1000;
    let (days, of_day) = (seconds / 86_400, seconds % 86_400);
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02}.{millis:03}Z",
        of_day / 3600,
        of_day / 60 % 60,
        of_day % 60
    )
}

/// The date of the day `days` after 1 January 1970: Howard Hinnant's `civil_from_days`.
fn civil_from_days(days: u64) -> (u64, u64, u64) {
    let z = days + 719_468;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + u64::from(month <= 2);
    (year, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_log_keeps_the_last_2000_lines_rotating_its_file_and_across_a_restart() {
        let folder = tempfile::tempdir().unwrap();
        let log = RadioLog::open(folder.path());
        for line in 0..KEPT_LINES {
            log.write(0, &format!("line {line}"));
        }
        assert!(
            !folder.path().join(OLD_LOG_FILE).exists(),
            "not rotated yet"
        );
        assert_eq!(log.lines().len(), KEPT_LINES);

        // The next line starts a new file; the full one is the old one now.
        log.write(0, "line 2000");
        let lines = log.lines();
        assert_eq!(lines.len(), KEPT_LINES);
        assert!(lines[0].ends_with(" line 2000"), "the newest first");
        assert!(lines[KEPT_LINES - 1].ends_with(" line 1"), "line 0 is gone");
        let old = std::fs::read_to_string(folder.path().join(OLD_LOG_FILE)).unwrap();
        assert_eq!(old.lines().count(), KEPT_LINES);
        let new = std::fs::read_to_string(folder.path().join(LOG_FILE)).unwrap();
        assert_eq!(new.lines().count(), 1);

        // Another 2,000: the first old file is gone.
        for line in 2001..=4000 {
            log.write(0, &format!("line {line}"));
        }
        let old = std::fs::read_to_string(folder.path().join(OLD_LOG_FILE)).unwrap();
        assert!(!old.contains(" line 1999\n"), "the first file was replaced");
        assert!(old.lines().next().unwrap().ends_with(" line 2000"));

        // After a restart the same lines are there.
        drop(log);
        let reopened = RadioLog::open(folder.path());
        let lines = reopened.lines();
        assert_eq!(lines.len(), KEPT_LINES);
        assert!(lines[0].ends_with(" line 4000"));
        assert!(lines[KEPT_LINES - 1].ends_with(" line 2001"));
        // And it goes on where it was: the file holds one line more.
        reopened.write(0, "line 4001");
        let new = std::fs::read_to_string(folder.path().join(LOG_FILE)).unwrap();
        assert_eq!(new.lines().count(), 2);
        assert!(reopened.lines()[0].ends_with(" line 4001"));
        assert_eq!(reopened.lines().len(), KEPT_LINES);
    }

    #[test]
    fn each_line_has_its_time_and_stays_on_one_line() {
        let folder = tempfile::tempdir().unwrap();
        let log = RadioLog::open(folder.path());
        // 2026-12-10 21:07:05.042 UTC.
        let line = log.write(1_796_936_825_042, "lost\nreconnecting");
        assert_eq!(line, "2026-12-10 21:07:05.042Z lost reconnecting");
        assert_eq!(timestamp(0), "1970-01-01 00:00:00.000Z");
        assert_eq!(timestamp(951_782_400_000), "2000-02-29 00:00:00.000Z");
    }

    #[test]
    fn keys_and_packets_are_cut_out_of_a_line() {
        let key = "4f2a".repeat(16);
        assert_eq!(
            sanitize(&format!("the radio doesn't know the contact {key}")),
            "the radio doesn't know the contact 4f2a4f2a4f2a…"
        );
        let packet = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=";
        assert_eq!(sanitize(&format!("text {packet}!")), "text […]!");
        // What a line says stays: addresses, iOS's identifiers, ports, codes and numbers.
        for kept in [
            "connecting to C8:2B:96:0A:11:4F",
            "connecting to ble:6F1C2A40-8D3B-4E51-9A0C-2B7D5E8F1A01",
            "connecting to usb:/dev/bus/usb/001/002",
            "SEND_TXT_MSG: SENT (ack 0a1b2c3d, 3000 ms)",
        ] {
            assert_eq!(sanitize(kept), kept);
        }
    }

    #[test]
    fn the_radio_modules_log_calls_are_bridged_and_no_others() {
        let crate_name = env!("CARGO_CRATE_NAME");
        let also = ["app::radio", "app::plugins::radio"];
        for target in [
            crate_name.to_owned(),
            format!("{crate_name}::meshcore"),
            "app::radio".to_owned(),
            "app::radio::path".to_owned(),
            "app::plugins::radio".to_owned(),
        ] {
            assert!(is_radio_target(&target, &also), "{target}");
        }
        for target in [
            format!("{crate_name}s"),
            "app::radios".to_owned(),
            "app::messages".to_owned(),
            "app::plugins::radios".to_owned(),
            "app::plugins::notify".to_owned(),
            "app".to_owned(),
        ] {
            assert!(!is_radio_target(&target, &also), "{target}");
        }
        assert!(!is_radio_target("meshcore_rs::reader", &also));
        assert!(!is_radio_target("radio", &also));
        assert!(!is_radio_target("app::radio", &[]));
    }
}
