// SPDX-License-Identifier: AGPL-3.0-only
// The signalling path between two processes for the spike: a folder both can read. Each side writes its signals as
// numbered files and reads the other side's in order. It stands in for the Marmot chat, which carries the same JSON.

use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::sync::mpsc;

use crate::engine::{Role, Wire};

fn prefix(role: Role) -> &'static str {
    match role {
        Role::Caller => "caller",
        Role::Callee => "callee",
    }
}

/// The wire of `role` over `dir`. The tasks end when the leg drops its ends.
pub fn wire(dir: &Path, role: Role) -> Wire {
    let other = if role == Role::Caller {
        Role::Callee
    } else {
        Role::Caller
    };
    let (send, mut outgoing) = mpsc::unbounded_channel::<String>();
    let (incoming, recv) = mpsc::unbounded_channel::<String>();

    let out_dir = dir.to_path_buf();
    tokio::spawn(async move {
        let mut n = 0u32;
        while let Some(text) = outgoing.recv().await {
            let name = format!("{}-{n:03}.json", prefix(role));
            let partial = out_dir.join(format!(".{name}"));
            // Written whole and then renamed, so the reader never sees half a signal.
            if std::fs::write(&partial, text).is_ok() {
                let _ = std::fs::rename(&partial, out_dir.join(name));
            }
            n += 1;
        }
    });

    let in_dir = dir.to_path_buf();
    tokio::spawn(async move {
        let mut n = 0u32;
        loop {
            let path: PathBuf = in_dir.join(format!("{}-{n:03}.json", prefix(other)));
            match std::fs::read_to_string(&path) {
                Ok(text) => {
                    if incoming.send(text).is_err() {
                        return;
                    }
                    n += 1;
                }
                Err(_) if incoming.is_closed() => return,
                Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
            }
        }
    });
    Wire { send, recv }
}
