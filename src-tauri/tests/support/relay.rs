// SPDX-License-Identifier: AGPL-3.0-only
// Translated from mdk/crates/marmot-app/tests/support/limited_relay.rs
//! A Nostr relay on this machine, in memory. It publishes the filter limit it enforces, as White Noise's relays do: MDK
//! holds a group's live input while it cannot read a relay's information document.

use std::{
    net::SocketAddr,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use nostr_relay_builder::{
    LocalRelay, RelayBuilder,
    builder::{PolicyResult, RateLimit, WritePolicy},
    prelude::{BoxedFuture, Event},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, copy_bidirectional},
    net::{TcpListener, TcpStream},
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

/// Whether the relay answers group events with `OK false`, which is final.
#[derive(Debug, Default)]
struct RefuseGroupEvents(Arc<AtomicBool>);

impl WritePolicy for RefuseGroupEvents {
    fn admit_event<'a>(
        &'a self,
        event: &'a Event,
        _: &'a SocketAddr,
    ) -> BoxedFuture<'a, PolicyResult> {
        let refused = event.kind.as_u16() == GROUP_EVENT && self.0.load(Ordering::SeqCst);
        Box::pin(async move {
            if refused {
                PolicyResult::Reject("refused by the test".to_owned())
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
    _relay: LocalRelay,
    proxy: JoinHandle<()>,
}

impl TestRelay {
    pub async fn start() -> Self {
        Self::start_on(0).await
    }

    /// On this port, or on a free one for 0.
    pub async fn start_on(port: u16) -> Self {
        let refuse_group_events = Arc::new(AtomicBool::new(false));
        let relay = LocalRelay::new(
            RelayBuilder::default()
                .write_policy(RefuseGroupEvents(refuse_group_events.clone()))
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
        Self {
            url: format!("ws://{address}"),
            refuse_group_events,
            _relay: relay,
            proxy: tokio::spawn(serve(listener, upstream)),
        }
    }

    /// Refuses group events from now on, or takes them again.
    #[allow(dead_code)] // Not every test binary with this file uses it.
    pub fn refuse_group_events(&self, refuse: bool) {
        self.refuse_group_events.store(refuse, Ordering::SeqCst);
    }

    pub fn url(&self) -> &str {
        &self.url
    }
}

impl Drop for TestRelay {
    fn drop(&mut self) {
        self.proxy.abort();
    }
}

async fn serve(listener: TcpListener, upstream: String) {
    let mut connections = JoinSet::new();
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let (client, _) = accepted.expect("accept a connection");
                connections.spawn(forward(client, upstream.clone()));
            }
            Some(_) = connections.join_next(), if !connections.is_empty() => {}
        }
    }
}

/// Answers a request for the information document; passes everything else to the relay.
async fn forward(mut client: TcpStream, upstream: String) {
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
    } else if let Ok(mut relay) = TcpStream::connect(&upstream).await
        && relay.write_all(&header).await.is_ok()
    {
        let _ = copy_bidirectional(&mut client, &mut relay).await;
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
