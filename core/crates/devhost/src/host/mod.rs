// SPDX-License-Identifier: AGPL-3.0-only
//! The dev host: the real core in a program of its own, for a page in a plain browser (docs/core-split/dev-host.md).
//! It listens on this machine only. Each page gets a world: its own core, the other people of a scenario, and their
//! relay. Nothing of it is in the app.

mod events;
mod media_server;
mod platform;
mod reach;
mod scenarios;
mod server;
mod snapshot;
pub mod sqlite;
#[cfg(test)]
pub(crate) mod testing;
mod world;

use std::{io, io::Write as _, net::Ipv4Addr, time::Duration};

use pc_marmot::executor;
use tokio::net::TcpListener;

pub use server::{serve, serve_on, serve_until};

/// What the program says once it listens, before the address: who started it reads the port from this line.
pub const LISTENING: &str = "pc-devhost: listening on ";

/// How long the runtime's threads have to stop when the program ends.
const STOPPED_WITHIN: Duration = Duration::from_secs(10);

/// The runtime the dev host and its cores run on: its threads have the stack MDK's futures need, as the app's have
/// (pc-marmot's executor.rs).
pub fn runtime() -> io::Result<tokio::runtime::Runtime> {
    let runtime = executor::with_stack_size(executor::STACK_SIZE)?;
    executor::set(runtime.handle().clone());
    Ok(runtime)
}

/// When the program is to end.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Until {
    /// At Ctrl-C: a person started it in a terminal.
    Interrupted,
    /// Also when its standard input closes: a program started it and holds the other end, so the dev host ends with
    /// that program however that one ends, and on every system.
    InputCloses,
}

/// Listens on that port of this machine, or on a free one for 0, says where, and serves until the program is to end.
/// Then every world is ended, and none of their folders is left in the system's temporary folder (tests/program.rs).
/// With a relay, every world is on it and none has its own ([`serve_on`]).
pub fn run(port: u16, until: Until, relay: Option<String>) -> io::Result<()> {
    // Before anything opens a database.
    sqlite::does_not_count_its_memory()?;
    let runtime = runtime()?;
    let served = runtime.block_on(async {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
        let mut out = io::stdout();
        writeln!(out, "{LISTENING}http://{}", listener.local_addr()?)?;
        out.flush()?;
        serve_on(listener, ended(until), relay).await
    });
    // Every thread of the runtime is stopped before the program leaves: one that still closed a database while the
    // process ended has crashed it (tests/program.rs). Not for longer than this, though, if a task never gives way.
    runtime.shutdown_timeout(STOPPED_WITHIN);
    served
}

async fn ended(until: Until) {
    let (closed, input) = tokio::sync::oneshot::channel::<()>();
    if until == Until::InputCloses {
        // A thread, not a task: reading the standard input blocks, and the runtime must not wait for it at the end.
        std::thread::spawn(move || {
            let _ = io::copy(&mut io::stdin(), &mut io::sink());
            let _ = closed.send(());
        });
    } else {
        // Never closes: only Ctrl-C ends it.
        std::mem::forget(closed);
    }
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = input => {}
    }
}
