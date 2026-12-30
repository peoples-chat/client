// SPDX-License-Identifier: AGPL-3.0-only
//! `pc-devhost [--port <n>] [--until-input-closes]`: the dev host (docs/core-split/dev-host.md). `npm run dev:host` starts it.

use std::process::ExitCode;

use pc_devhost::host::{Until, run};

const USAGE: &str = "pc-devhost [--port <n>] [--until-input-closes]";

fn main() -> ExitCode {
    let mut port = 0;
    let mut until = Until::Interrupted;
    let mut arguments = std::env::args().skip(1);
    while let Some(argument) = arguments.next() {
        if argument == "--until-input-closes" {
            until = Until::InputCloses;
            continue;
        }
        let value = match argument.strip_prefix("--port") {
            Some("") => arguments.next(),
            Some(rest) => rest.strip_prefix('=').map(str::to_owned),
            None => None,
        };
        match value.and_then(|value| value.parse().ok()) {
            Some(number) => port = number,
            None => {
                eprintln!("{USAGE}: \"{argument}\" is not understood");
                return ExitCode::from(2);
            }
        }
    }
    match run(port, until) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("pc-devhost: {error}");
            ExitCode::FAILURE
        }
    }
}
