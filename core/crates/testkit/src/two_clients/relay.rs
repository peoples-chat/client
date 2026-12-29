// SPDX-License-Identifier: AGPL-3.0-only
// Translated from mdk/crates/marmot-app/tests/support/limited_relay.rs
//! A Nostr relay on this machine, in memory. It publishes the filter limit it enforces, as White Noise's relays do: MDK
//! holds a group's live input while it cannot read a relay's information document.

use std::{
    net::SocketAddr,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU16, Ordering},
    },
    time::Duration,
};

use nostr_relay_builder::{
    LocalRelay, RelayBuilder,
    builder::{PolicyResult, RateLimit, WritePolicy},
    prelude::{BoxedFuture, Event, Filter, MemoryDatabase, MemoryDatabaseOptions, NostrDatabase},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, copy_bidirectional},
    net::{TcpListener, TcpStream},
    sync::watch,
    task::{JoinHandle, JoinSet},
    time::timeout,
};

const FILTER_LIMIT: usize = 500;

/// The builder allows 60 a minute, which group setup and a burst of messages exceed.
const EVENTS_PER_MINUTE: u32 = 1_000;

const HEADER_LIMIT: usize = 8 * 1024;
const HEADER_TIMEOUT: Duration = Duration::from_secs(5);

/// The events of groups: messages and commits.
const GROUP_EVENT: u16 = 445;

/// Whether the relay answers group events with `OK false`, which is final; and one more kind it answers so, if any
/// (0 for none). The relay builder puts "blocked: " before the text, as the White Noise relays answer.
#[derive(Debug, Default)]
struct RefuseGroupEvents(Arc<AtomicBool>, Arc<AtomicU16>);

impl WritePolicy for RefuseGroupEvents {
    fn admit_event<'a>(
        &'a self,
        event: &'a Event,
        _: &'a SocketAddr,
    ) -> BoxedFuture<'a, PolicyResult> {
        let kind = event.kind.as_u16();
        let group = kind == GROUP_EVENT && self.0.load(Ordering::SeqCst);
        let other = kind != 0 && kind == self.1.load(Ordering::SeqCst);
        Box::pin(async move {
            if group {
                PolicyResult::Reject("refused by the test".to_owned())
            } else if other {
                PolicyResult::Reject(format!("kind {kind} is not accepted by this relay"))
            } else {
                PolicyResult::Accept
            }
        })
    }
}

/// Stops when dropped.
pub struct TestRelay {
    url: String,
    refuse_group_events: Arc<AtomicBool>,
    refused_kind: Arc<AtomicU16>,
    offline: watch::Sender<bool>,
    stalled: watch::Sender<bool>,
    /// What the relay stored: a handle to the same events.
    stored: MemoryDatabase,
    _relay: LocalRelay,
    proxy: JoinHandle<()>,
}

impl TestRelay {
    pub async fn start() -> Self {
        Self::start_on(0).await
    }

    /// On this port, or on a free one for 0.
    pub async fn start_on(port: u16) -> Self {
        Self::start_with(port, &[]).await
    }

    /// The same, holding these events from the start: what another relay stored ([`TestRelay::events`]).
    pub async fn start_with(port: u16, events: &[Event]) -> Self {
        // As the builder's own, which it makes when it is given none.
        let stored = MemoryDatabase::with_opts(MemoryDatabaseOptions {
            events: true,
            max_events: Some(75_000),
        });
        for event in events {
            stored.save_event(event).await.expect("store an event");
        }
        let refuse_group_events = Arc::new(AtomicBool::new(false));
        let refused_kind = Arc::new(AtomicU16::new(0));
        let relay = LocalRelay::new(
            RelayBuilder::default()
                .database(stored.clone())
                .write_policy(RefuseGroupEvents(
                    refuse_group_events.clone(),
                    refused_kind.clone(),
                ))
                .max_filter_limit(FILTER_LIMIT)
                .rate_limit(RateLimit {
                    notes_per_minute: EVENTS_PER_MINUTE,
                    ..RateLimit::default()
                }),
        );
        relay.run().await.expect("start the relay");
        let upstream = relay.url().await.to_string();
        let upstream = upstream
            .trim_start_matches("ws://")
            .trim_end_matches('/')
            .to_owned();
        let listener = TcpListener::bind(("127.0.0.1", port))
            .await
            .expect("bind the relay's port");
        let address = listener.local_addr().expect("the relay's address");
        let (offline, watching) = watch::channel(false);
        let (stalled, watching_stalled) = watch::channel(false);
        Self {
            url: format!("ws://{address}"),
            refuse_group_events,
            refused_kind,
            offline,
            stalled,
            stored,
            _relay: relay,
            proxy: tokio::spawn(serve(listener, upstream, watching, watching_stalled)),
        }
    }

    /// The path to the relay dies silently, as a real outage often begins: the open connections stay open but carry
    /// nothing more either way, so an event sent now gets no answer, and new connections are refused. `set_offline`
    /// then cuts them; going online again ends the stall too.
    #[allow(dead_code)] // Not every test binary with this file uses it.
    pub fn set_stalled(&self, stalled: bool) {
        self.stalled.send_replace(stalled);
    }

    /// Cuts every connection and refuses new ones, as when the internet is gone, or takes them again. The relay keeps
    /// what it stored meanwhile.
    #[allow(dead_code)] // Not every test binary with this file uses it.
    pub fn set_offline(&self, offline: bool) {
        if !offline {
            self.stalled.send_replace(false);
        }
        self.offline.send_replace(offline);
    }

    /// Refuses group events from now on, or takes them again.
    #[allow(dead_code)] // Not every test binary with this file uses it.
    pub fn refuse_group_events(&self, refuse: bool) {
        self.refuse_group_events.store(refuse, Ordering::SeqCst);
    }

    /// Answers events of this kind "blocked: kind … is not accepted by this relay" from now on, as the White Noise relays
    /// answer the device linking kind (#463). 0 takes every kind again.
    #[allow(dead_code)] // Not every test binary with this file uses it.
    pub fn refuse_kind(&self, kind: u16) {
        self.refused_kind.store(kind, Ordering::SeqCst);
    }

    pub fn url(&self) -> &str {
        &self.url
    }

    /// Every event the relay stores now.
    pub async fn events(&self) -> Vec<Event> {
        let stored = self.stored.query(Filter::new()).await;
        stored.expect("read the relay").into_iter().collect()
    }
}

impl Drop for TestRelay {
    fn drop(&mut self) {
        self.proxy.abort();
    }
}

async fn serve(
    listener: TcpListener,
    upstream: String,
    offline: watch::Receiver<bool>,
    stalled: watch::Receiver<bool>,
) {
    let mut connections = JoinSet::new();
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let (client, _) = accepted.expect("accept a connection");
                connections.spawn(forward(client, upstream.clone(), offline.clone(), stalled.clone()));
            }
            Some(_) = connections.join_next(), if !connections.is_empty() => {}
        }
    }
}

/// Answers a request for the information document, also while offline; passes everything else to the relay while online,
/// and cuts it when the relay goes offline. A stall stops it without closing it, until the relay goes offline or online.
async fn forward(
    mut client: TcpStream,
    upstream: String,
    mut offline: watch::Receiver<bool>,
    mut stalled: watch::Receiver<bool>,
) {
    let Ok(Some(header)) = timeout(HEADER_TIMEOUT, read_header(&mut client)).await else {
        return;
    };
    let wants_document = String::from_utf8_lossy(&header).lines().any(|line| {
        line.split_once(':').is_some_and(|(name, value)| {
            name.eq_ignore_ascii_case("accept") && value.contains("application/nostr+json")
        })
    });
    if wants_document {
        let body =
            format!(r#"{{"supported_nips":[],"limitation":{{"max_limit":{FILTER_LIMIT}}}}}"#);
        let reply = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/nostr+json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = client.write_all(reply.as_bytes()).await;
    } else if !*offline.borrow()
        && !*stalled.borrow()
        && let Ok(mut relay) = TcpStream::connect(&upstream).await
        && relay.write_all(&header).await.is_ok()
    {
        let went_quiet = tokio::select! {
            _ = copy_bidirectional(&mut client, &mut relay) => false,
            _ = offline.wait_for(|offline| *offline) => false,
            _ = stalled.wait_for(|stalled| *stalled) => true,
        };
        if went_quiet {
            // Held open, carrying nothing, until the relay goes offline or the stall ends.
            tokio::select! {
                _ = offline.wait_for(|offline| *offline) => {}
                _ = stalled.wait_for(|stalled| !*stalled) => {}
            }
        }
    }
}

async fn read_header(client: &mut TcpStream) -> Option<Vec<u8>> {
    let mut header = Vec::new();
    while !header.windows(4).any(|bytes| bytes == b"\r\n\r\n") {
        let mut bytes = [0; 1024];
        let read = client.read(&mut bytes).await.ok()?;
        if read == 0 || header.len() + read > HEADER_LIMIT {
            return None;
        }
        header.extend_from_slice(&bytes[..read]);
    }
    Some(header)
}
