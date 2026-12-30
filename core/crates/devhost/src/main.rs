// SPDX-License-Identifier: AGPL-3.0-only
//! `pc-devhost [--port <n>] [--until-input-closes] [--relay <ws://127.0.0.1:n>]`: the dev host
//! (docs/core-split/dev-host.md). `npm run dev:host` starts it. With `--relay` its worlds are on that relay, which the
//! end-to-end tests start, and not each on one of its own (docs/e2e.md).

use std::process::ExitCode;

use pc_devhost::host::{Until, run};

const USAGE: &str = "pc-devhost [--port <n>] [--until-input-closes] [--relay <ws://127.0.0.1:n>]";

fn main() -> ExitCode {
    let mut port = 0;
    let mut until = Until::Interrupted;
    let mut relay = None;
    let mut arguments = std::env::args().skip(1);
    while let Some(argument) = arguments.next() {
        if argument == "--until-input-closes" {
            until = Until::InputCloses;
            continue;
        }
        // `--name value` or `--name=value`.
        let mut value_of = |name: &str| match argument.strip_prefix(name) {
            Some("") => Some(arguments.next()),
            Some(rest) => rest.strip_prefix('=').map(|value| Some(value.to_owned())),
            None => None,
        };
        let understood = if let Some(value) = value_of("--port") {
            let number = value.and_then(|value| value.parse().ok());
            number.map(|number| port = number).is_some()
        } else if let Some(value) = value_of("--relay") {
            relay = value;
            relay.is_some()
        } else {
            false
        };
        if !understood {
            eprintln!("{USAGE}: \"{argument}\" is not understood");
            return ExitCode::from(2);
        }
    }
    match run(port, until, relay) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("pc-devhost: {error}");
            ExitCode::FAILURE
        }
    }
}
