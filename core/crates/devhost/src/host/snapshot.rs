// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no dev host.
//! A scenario, built once and frozen: what its people's apps keep, the secrets of their accounts, what their relay
//! stores and what their media server keeps. A world of the scenario starts from a copy, which takes a fraction of a
//! second where building takes many (docs/core-split/dev-host.md, "Snapshots").
//!
//! What the apps keep names the relay's address inside what is signed and encrypted: the accounts' relay lists, the
//! groups' relays, the key packages. So a world from a snapshot has its relay on the snapshot's port, and one snapshot
//! has one world at a time. Who needs worlds side by side asks for a snapshot each, by a slot's number.

use std::{
    io,
    net::{Ipv4Addr, TcpListener},
    path::Path,
    sync::{Mutex, PoisonError},
    time::Duration,
};

use pc_marmot::runtime::testing::MemorySecretStore;
use pc_testkit::two_clients::RelayEvent;
use serde_json::Value;
use tempfile::TempDir;

use super::media_server::Kept;

/// The folders of a person's app that a snapshot keeps: its data, and what it could make again. What the system gives
/// the app's user (Downloads, a photo library) is the device's, and is made with the world.
pub(crate) const KEPT_FOLDERS: [&str; 2] = ["data", "cache"];

/// How long a port may take to be free once whoever listened on it is gone.
const FREE_WITHIN: Duration = Duration::from_secs(10);

/// One person of a scenario, as their app was when the scenario was frozen or before it had done anything.
pub(crate) struct Frozen {
    pub(crate) name: String,
    /// The account, if the person has one.
    pub(crate) account: Option<Value>,
    pub(crate) secrets: MemorySecretStore,
    /// A folder with [`KEPT_FOLDERS`].
    pub(crate) folder: TempDir,
}

impl Frozen {
    /// Somebody whose app was never started.
    pub(crate) fn new(name: &str) -> io::Result<Self> {
        let folder = tempfile::tempdir()?;
        for kept in KEPT_FOLDERS {
            std::fs::create_dir(folder.path().join(kept))?;
        }
        Ok(Self {
            name: name.to_owned(),
            account: None,
            secrets: MemorySecretStore::default(),
            folder,
        })
    }

    /// The same person with folders and secrets of their own, which go their own way from here. `from` is where
    /// their [`KEPT_FOLDERS`] are.
    pub(crate) fn copy_of(
        name: &str,
        account: Option<&Value>,
        secrets: &MemorySecretStore,
        from: &Path,
    ) -> io::Result<Self> {
        let folder = tempfile::tempdir()?;
        for kept in KEPT_FOLDERS {
            copy_folder(&from.join(kept), &folder.path().join(kept))?;
        }
        Ok(Self {
            name: name.to_owned(),
            account: account.cloned(),
            secrets: secrets.copy(),
            folder,
        })
    }

    /// A copy to start an app from.
    pub(crate) fn thawed(&self) -> io::Result<Self> {
        Self::copy_of(
            &self.name,
            self.account.as_ref(),
            &self.secrets,
            self.folder.path(),
        )
    }
}

fn copy_folder(from: &Path, to: &Path) -> io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_folder(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

pub(crate) struct Snapshot {
    pub(crate) relay_port: u16,
    pub(crate) media_port: u16,
    pub(crate) events: Vec<RelayEvent>,
    pub(crate) blobs: Kept,
    pub(crate) page: Frozen,
    pub(crate) others: Vec<Frozen>,
    /// Listeners on the two ports while no world of the snapshot has them: nothing else of this machine is given
    /// the ports meanwhile.
    held: Mutex<Vec<TcpListener>>,
}

impl Snapshot {
    pub(crate) fn new(
        (relay_port, media_port): (u16, u16),
        events: Vec<RelayEvent>,
        blobs: Kept,
        page: Frozen,
        others: Vec<Frozen>,
    ) -> Self {
        Self {
            relay_port,
            media_port,
            events,
            blobs,
            page,
            others,
            held: Mutex::default(),
        }
    }

    fn held(&self) -> std::sync::MutexGuard<'_, Vec<TcpListener>> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Takes the snapshot's ports, once whoever had them has let go: a world of it that ended.
    pub(crate) async fn hold(&self) -> Result<(), String> {
        self.release();
        let mut listeners = Vec::new();
        for port in [self.relay_port, self.media_port] {
            listeners.push(bound(port).await?);
        }
        *self.held() = listeners;
        Ok(())
    }

    /// Lets go of the ports, for a world of the snapshot to take them.
    pub(crate) fn release(&self) {
        self.held().clear();
    }
}

/// A listener on that port of this machine, once the port is free.
async fn bound(port: u16) -> Result<TcpListener, String> {
    let taken = async {
        loop {
            if let Ok(listener) = TcpListener::bind((Ipv4Addr::LOCALHOST, port)) {
                return listener;
            }
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
    };
    tokio::time::timeout(FREE_WITHIN, taken)
        .await
        .map_err(|_| format!("the port {port} of a snapshot is somebody else's"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A copy has what the folders had, in folders of its own, and secrets of its own.
    #[test]
    fn a_copy_of_a_person_has_their_folders_and_goes_its_own_way() {
        let first = Frozen::new("Ana").expect("a person");
        let data = first.folder.path().join("data");
        std::fs::create_dir(data.join("accounts")).expect("a folder");
        std::fs::write(data.join("accounts").join("one.db"), b"kept").expect("a file");
        std::fs::create_dir(first.folder.path().join("Downloads")).expect("a folder");

        let copy = first.thawed().expect("a copy");
        assert_eq!(copy.name, "Ana");
        assert_ne!(copy.folder.path(), first.folder.path());
        let copied = copy
            .folder
            .path()
            .join("data")
            .join("accounts")
            .join("one.db");
        assert_eq!(std::fs::read(&copied).expect("the file"), b"kept");
        assert!(copy.folder.path().join("cache").is_dir());
        // What is the device's is not the snapshot's.
        assert!(!copy.folder.path().join("Downloads").exists());

        std::fs::write(&copied, b"changed").expect("a file");
        let kept = data.join("accounts").join("one.db");
        assert_eq!(std::fs::read(kept).expect("the file"), b"kept");
    }

    /// A snapshot that holds its ports has them until it lets go, and takes them again once they are free.
    #[test]
    fn a_snapshot_holds_its_ports_between_its_worlds() {
        crate::host::testing::runtime().block_on(async {
            let free = |_| {
                let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("a port");
                listener.local_addr().expect("an address").port()
            };
            let [relay, media] = [0, 1].map(free);
            let person = |name| Frozen::new(name).expect("a person");
            let snapshot = Snapshot::new(
                (relay, media),
                Vec::new(),
                Kept::new(),
                person("me"),
                Vec::new(),
            );
            let taken = |port| TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_err();
            assert!(!taken(relay) && !taken(media));
            snapshot.hold().await.expect("the ports");
            assert!(taken(relay) && taken(media));
            // Asked again, it has them still.
            snapshot.hold().await.expect("the ports");
            assert!(taken(relay) && taken(media));
            snapshot.release();
            assert!(!taken(relay) && !taken(media));

            // Somebody still has one: it is taken once they are gone.
            let world_s = TcpListener::bind((Ipv4Addr::LOCALHOST, relay)).expect("the port");
            let gone = tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(50)).await;
                drop(world_s);
            });
            snapshot.hold().await.expect("the ports");
            gone.await.expect("the task");
            assert!(taken(relay) && taken(media));
        });
    }
}
