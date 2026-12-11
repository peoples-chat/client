// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/examples/verify_radio/main.rs, without the path spike
// and the adverts listen; the Bluetooth radio through the Mac's bridge and the choice of pair are new (#481). Brian
// allowed taking the radio code from main (2026-12-03). White Noise has no radio.
//! `npm run verify:radio`: the lab run on real radios, safely. See docs/radio-lab.md.
//!
//! ```sh
//! npm run verify:radio               # checks every radio, then tests the first two USB radios on the air
//! npm run verify:radio -- --pair usb,ble     # the same, between the first USB radio and the Bluetooth one
//! npm run verify:radio -- --radios R1,R3     # the same, between two radios by label
//! npm run verify:radio -- --dry-run  # lists the radios found and their firmware; sends nothing
//! npm run verify:radio -- --outage   # the same checks, then one chat through a relay outage (outage.rs)
//! npm run verify:radio -- --outage-noticed  # the same outage; the apps notice the relay's return themselves
//! npm run verify:radio -- --channel  # the same checks, then one message each way on the radios' Public channel (#509)
//! ```
//!
//! It holds the lab lock for the whole run, finds radios by their USB serial numbers and the Bluetooth radio through the
//! Mac's bridge (`127.0.0.1:5535`), refuses to go on when a radio's firmware or settings differ from `radios.toml`, and
//! logs every frame to and from a radio. It never changes a radio's firmware, frequency, preset or power, and never
//! starts, stops or reconfigures the bridge; it does set each radio's clock, except in a dry run. The over-the-air tests
//! are in `messages.rs`; `tests.rs` and `fake_lab_tests.rs` run all of it against fake radios.

#[cfg(unix)]
mod channel;
/// Also on other systems, for the command line's `--pair`.
#[cfg_attr(not(unix), allow(dead_code))]
mod config;
#[cfg(all(test, unix))]
mod fake_lab_tests;
#[cfg(unix)]
mod lab;
#[cfg(unix)]
mod link;
#[cfg(unix)]
mod lock;
#[cfg(unix)]
mod messages;
#[cfg(unix)]
mod outage;
#[cfg(unix)]
mod power;
/// The two-client tests' MDK runtimes and relay.
#[cfg(unix)]
#[path = "../../tests/support/mod.rs"]
mod support;
#[cfg(all(test, unix))]
mod tests;

#[cfg(unix)]
use std::{future::Future, io::Write, path::PathBuf, sync::Arc};

#[cfg(unix)]
use tokio::signal::unix::{SignalKind, signal};

use crate::config::Pair;

#[cfg(unix)]
use crate::{
    lab::{Computer, Lab, Timing},
    link::FrameLog,
    lock::LabLock,
    messages::{Bench, Waits},
    power::Uhubctl,
};

const USAGE: &str = "Usage: npm run verify:radio [-- --dry-run | --outage | --outage-noticed | --channel] [--pair A,B | --radios L1,L2]

  --dry-run         lists the radios and checks them against the lab; sends nothing
  --outage          after the checks, one chat through a relay outage instead of the message tests
  --outage-noticed  the same outage, but the run doesn't tell the apps that the relay is back: they notice it
  --channel         after the checks, one message each way on the two radios' \"Public\" channel instead of the
                    message tests; anyone on that channel hears them. The radios' channels are read, never changed
  --pair usb,ble    the two radios on the air, by kind (usb or ble), the first of each in radios.toml
                    (default: usb,usb, the first two USB radios)
  --radios R1,R3    the two radios on the air, by label

The Bluetooth radio (role = \"ble\") is reached through the Mac's Bluetooth bridge on 127.0.0.1, port
bridge_port in [lab] (default 5535). When the bridge isn't running or doesn't reach its radio, the radio
is skipped, and a run that would put it on the air fails.

Environment:
  RADIOS_TOML     the lab file (default: ~/factory/radios.toml)
  RADIO_LAB_LOCK  the lock (default: ~/factory/locks/radio-lab)
  RADIO_LOG_DIR   where frame logs go (default: .factory/radio in the repository)
  UHUBCTL         the uhubctl program (default: uhubctl)";

/// Where a run reads and writes.
#[cfg(unix)]
struct Paths {
    config: PathBuf,
    lock: PathBuf,
    logs: PathBuf,
    uhubctl: PathBuf,
}

#[cfg(unix)]
impl Paths {
    fn from_env(var: impl Fn(&str) -> Option<PathBuf>) -> Result<Self, String> {
        let set = |name| var(name).filter(|path| !path.as_os_str().is_empty());
        let in_factory = |name, file: &str| {
            set(name)
                .or_else(|| set("HOME").map(|home| home.join("factory").join(file)))
                .ok_or_else(|| format!("Neither {name} nor HOME is set."))
        };
        Ok(Self {
            config: in_factory("RADIOS_TOML", "radios.toml")?,
            lock: in_factory("RADIO_LAB_LOCK", "locks/radio-lab")?,
            logs: set("RADIO_LOG_DIR").unwrap_or_else(|| {
                let app = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
                app.parent().unwrap_or(app).join(".factory/radio")
            }),
            uhubctl: set("UHUBCTL").unwrap_or_else(|| "uhubctl".into()),
        })
    }
}

/// How a run ended.
#[cfg(unix)]
#[derive(Debug, PartialEq, Eq)]
enum End {
    Passed,
    Failed(String),
    Interrupted,
}

/// Runs `work` while holding the lab lock. The lock is released when this returns: after success, failure, a panic, or
/// Ctrl-C, SIGTERM or SIGHUP.
#[cfg(unix)]
fn locked<F>(lock: &std::path::Path, work: impl FnOnce() -> F) -> End
where
    F: Future<Output = Result<(), String>>,
{
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => return End::Failed(error.to_string()),
    };
    let mut held = None;
    let end = runtime.block_on(async {
        // Listen before taking the lock, so that no signal can end the process while it's held.
        let signals = (
            signal(SignalKind::interrupt()),
            signal(SignalKind::terminate()),
            signal(SignalKind::hangup()),
        );
        let (Ok(mut interrupt), Ok(mut terminate), Ok(mut hangup)) = signals else {
            return End::Failed("Could not listen for signals.".to_owned());
        };
        match LabLock::acquire(lock) {
            Ok(lock) => held = Some(lock),
            Err(error) => return End::Failed(error),
        }
        tokio::select! {
            result = work() => match result {
                Ok(()) => End::Passed,
                Err(error) => End::Failed(error),
            },
            _ = interrupt.recv() => End::Interrupted,
            _ = terminate.recv() => End::Interrupted,
            _ = hangup.recv() => End::Interrupted,
        }
    });
    // Waits for a power cycle still under way before the lab is free for the next run.
    drop(runtime);
    drop(held);
    end
}

/// What a run does after the checks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mode {
    /// Nothing: a dry run sends nothing at all.
    DryRun,
    /// The over-the-air tests of `messages.rs`.
    Messages,
    /// One chat through a relay outage, `outage.rs`, the relay's return told to MDK by the run.
    Outage,
    /// The same, the relay's return noticed by the apps (#1042).
    OutageNoticed,
    /// One message each way on the radios' Public channel, `channel.rs` (#509).
    Channel,
}

/// What the command line asks for: what to run, and on which two radios.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Options {
    mode: Mode,
    pair: Pair,
}

/// Reads the command line: at most one of the modes, and at most one of `--pair` and `--radios`, each with its value
/// after a space or `=`.
fn options(args: &[String]) -> Result<Options, String> {
    let mut mode = None;
    let mut pair = None;
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        let (flag, value) = match arg.split_once('=') {
            Some((flag, value)) => (flag, Some(value.to_owned())),
            None => (arg.as_str(), None),
        };
        let chosen = match (flag, &value) {
            ("--dry-run", None) => Mode::DryRun,
            ("--outage", None) => Mode::Outage,
            ("--outage-noticed", None) => Mode::OutageNoticed,
            ("--channel", None) => Mode::Channel,
            ("--pair" | "--radios", _) => {
                let value = value
                    .or_else(|| args.next().cloned())
                    .ok_or_else(|| format!("{flag} needs two radios, such as {flag} usb,ble"))?;
                let chosen = match flag {
                    "--pair" => Pair::kinds(&value)?,
                    _ => Pair::labels(&value)?,
                };
                if pair.replace(chosen).is_some() {
                    return Err("Give --pair or --radios once.".to_owned());
                }
                continue;
            }
            _ => return Err(format!("Unknown argument {arg:?}")),
        };
        if mode.replace(chosen).is_some() {
            return Err(
                "Give at most one of --dry-run, --outage, --outage-noticed and --channel."
                    .to_owned(),
            );
        }
    }
    Ok(Options {
        mode: mode.unwrap_or(Mode::Messages),
        pair: pair.unwrap_or_default(),
    })
}

#[cfg(unix)]
fn verify(paths: &Paths, options: Options, out: &mut (dyn Write + Send)) -> End {
    let Options { mode, pair } = options;
    // Before the lock: a missing lab file needs no radios, and a pair it doesn't have isn't looked for.
    let config = match config::load(&paths.config) {
        Ok(config) => config,
        Err(error) => return End::Failed(error),
    };
    if pair != Pair::default()
        && let Err(error) = config.pair(&pair)
    {
        return End::Failed(format!("{}: {error}", paths.config.display()));
    }
    let _ = writeln!(out, "Radio lab: {}", paths.config.display());
    locked(&paths.lock, move || async move {
        let log = FrameLog::create(&paths.logs)?;
        let _ = writeln!(out, "Frame log: {}", log.path().display());
        let power = Uhubctl {
            program: paths.uhubctl.clone(),
        };
        let lab = Lab {
            config: &config,
            usb: Arc::new(Computer),
            power: &power,
            log: log.clone(),
            timing: Timing::default(),
        };
        checks_and_tests(&lab, Waits::default(), mode, &pair, out).await?;
        if log.failed() {
            return Err(format!(
                "Some frames could not be written to {}.",
                log.path().display()
            ));
        }
        Ok(())
    })
}

/// Checks every radio and sets its clock, then, unless it is a dry run, tests `pair` over the air. A radio of the pair that
/// was skipped (the Bluetooth bridge isn't running, or doesn't reach it) fails the run before anything is sent.
#[cfg(unix)]
async fn checks_and_tests(
    lab: &Lab<'_>,
    waits: Waits,
    mode: Mode,
    pair: &Pair,
    out: &mut (dyn Write + Send),
) -> Result<(), String> {
    let skipped = lab.run(mode == Mode::DryRun, out).await?;
    if mode == Mode::DryRun {
        return Ok(());
    }
    if let Ok(radios) = lab.config.pair(pair)
        && let Some(away) = radios.iter().find(|radio| skipped.contains(&radio.label))
    {
        return Err(format!(
            "{} was skipped (above), so nothing went on the air between {} and {}",
            away.label, radios[0].label, radios[1].label
        ));
    }
    let bench = Bench {
        config: lab.config.clone(),
        usb: lab.usb.clone(),
        log: lab.log.clone(),
        timing: lab.timing,
        waits,
        pair: pair.clone(),
    };
    let outage = match mode {
        Mode::Outage => Some(outage::Return::Told),
        Mode::OutageNoticed => Some(outage::Return::Noticed),
        Mode::Channel => return channel::run(&bench, out).await,
        Mode::DryRun | Mode::Messages => None,
    };
    messages::run(&bench, outage, out).await
}

fn main() {
    // npm passes the separator on.
    let args: Vec<String> = std::env::args().skip(1).filter(|arg| arg != "--").collect();
    if args.iter().any(|arg| arg == "--help" || arg == "-h") {
        println!("{USAGE}");
        return;
    }
    let options = match options(&args) {
        Ok(options) => options,
        Err(error) => {
            eprintln!("{error}\n\n{USAGE}");
            std::process::exit(2);
        }
    };
    #[cfg(not(unix))]
    {
        let _ = options;
        eprintln!("verify:radio runs on macOS and Linux only.");
        std::process::exit(1);
    }
    #[cfg(unix)]
    {
        let end = match Paths::from_env(|name| std::env::var_os(name).map(PathBuf::from)) {
            Ok(paths) => verify(&paths, options, &mut std::io::stdout()),
            Err(error) => End::Failed(error),
        };
        match end {
            End::Passed => println!("verify:radio passed"),
            End::Failed(error) => {
                eprintln!("verify:radio failed: {error}");
                std::process::exit(1);
            }
            End::Interrupted => {
                eprintln!("verify:radio interrupted; the lab lock is released");
                std::process::exit(130);
            }
        }
    }
}
