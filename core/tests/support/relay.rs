//! A relay for the two-phone tests that describes itself the way public relays do.
//!
//! A relay inside the test process (`nostr_relay_builder`) serves no NIP-11 information document.
//! Without one, MDK can't tell whether it has seen a group's whole history, and holds back a
//! group's messages that were stored before the member joined. It releases them only when its
//! recovery gives up, after about 15 minutes. Public relays publish the document, so this relay
//! answers NIP-11 requests at its front door, with the filter limit it enforces, and passes
//! everything else through.
//!
//! The same pattern as `crates/marmot-app/tests/support/limited_relay.rs` in MDK (MIT).
//!
//! The front door can also be shut (#43): it then cuts every connection and refuses new ones, as
//! when the network is gone, while the relay keeps what it has. Shut with
//! [`TestRelay::block_messages`], it still answers NIP-11 requests: then MDK has the relay's
//! limits when it reconnects, and doesn't hold back what it fetches then (#78).
//!
//! The front door is the only listener (#194). `LocalRelay::run` and `MockRelay` would open one of
//! their own, on a random port they try, let go and bind again: when something else took the port
//! in between, the test stopped with "Address already in use". Here the system picks the port at
//! bind time, and the relay gets its connections from the front door, already upgraded.
//!
//! `examples/local_relay.rs` runs the same relay on the Mac for the apps on phones.

use std::net::SocketAddr;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use nostr_relay_builder::{LocalRelay, RelayBuilder};
use sha1::{Digest, Sha1};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::task::{JoinHandle, JoinSet};

/// The most events the relay returns for one filter, and says it does.
const MAX_LIMIT: usize = 500;
/// The largest HTTP header the front door reads.
const MAX_HEADER: usize = 8192;

/// A relay in the test process, reached through a front door that answers NIP-11 requests.
pub struct TestRelay {
    door: JoinHandle<()>,
    url: String,
    blocked: watch::Sender<Shut>,
}

/// How far the front door is shut.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Shut {
    Open,
    /// Nothing gets through.
    All,
    /// Only NIP-11 requests are answered.
    Messages,
}

impl Drop for TestRelay {
    fn drop(&mut self) {
        self.door.abort();
    }
}

impl TestRelay {
    /// A relay with its front door at a free port on the loopback interface.
    pub async fn start() -> Self {
        Self::start_with(RelayBuilder::default(), "127.0.0.1:0").await
    }

    /// A relay built from `builder`, with its front door at `address`.
    pub async fn start_with(builder: RelayBuilder, address: &str) -> Self {
        let relay = LocalRelay::new(builder.max_filter_limit(MAX_LIMIT));
        let listener = TcpListener::bind(address).await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let (blocked, shut) = watch::channel(Shut::Open);
        let door = tokio::spawn(front_door(listener, relay, shut));
        Self { door, url, blocked }
    }

    /// The relay's URL, as the cores use it.
    pub fn url(&self) -> String {
        self.url.clone()
    }

    /// Cuts every connection to the relay and refuses new ones, as when the network is gone.
    pub fn block(&self) {
        self.blocked.send_replace(Shut::All);
    }

    /// Cuts every connection to the relay and refuses new ones, but goes on answering NIP-11
    /// requests. This keeps #78's delay out of a test about something else.
    pub fn block_messages(&self) {
        self.blocked.send_replace(Shut::Messages);
    }

    /// Lets connections through again.
    pub fn unblock(&self) {
        self.blocked.send_replace(Shut::Open);
    }
}

/// Answers NIP-11 requests itself, and passes every other connection to the relay, unless it is
/// shut.
async fn front_door(listener: TcpListener, relay: LocalRelay, shut: watch::Receiver<Shut>) {
    let information =
        format!(r#"{{"supported_nips":[],"limitation":{{"max_limit":{MAX_LIMIT}}}}}"#);
    let mut connections = JoinSet::new();
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let Ok((client, from)) = accepted else { continue };
                // Shut: the connection closes at once.
                if *shut.borrow() == Shut::All {
                    continue;
                }
                connections.spawn(serve(
                    client,
                    from,
                    relay.clone(),
                    information.clone(),
                    shut.clone(),
                ));
            }
            Some(_) = connections.join_next(), if !connections.is_empty() => {}
        }
    }
}

/// The value of one header in a request.
fn header_value<'a>(request: &'a str, wanted: &str) -> Option<&'a str> {
    request.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.eq_ignore_ascii_case(wanted).then(|| value.trim())
    })
}

/// The reply that turns a request with this `Sec-WebSocket-Key` into a WebSocket (RFC 6455, 4.2.2).
fn upgrade(key: &str) -> String {
    let accept = Sha1::new()
        .chain_update(key)
        .chain_update("258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
        .finalize();
    format!(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: {}\r\n\r\n",
        STANDARD.encode(accept)
    )
}

async fn serve(
    mut client: TcpStream,
    from: SocketAddr,
    relay: LocalRelay,
    information: String,
    mut shut: watch::Receiver<Shut>,
) {
    let mut header = Vec::new();
    let read_header = async {
        while !header.windows(4).any(|window| window == b"\r\n\r\n") {
            let mut bytes = [0; 1024];
            let read = client.read(&mut bytes).await.ok()?;
            if read == 0 || header.len() + read > MAX_HEADER {
                return None;
            }
            header.extend_from_slice(&bytes[..read]);
        }
        Some(())
    };
    if tokio::time::timeout(Duration::from_secs(5), read_header).await != Ok(Some(())) {
        return;
    }
    let request = String::from_utf8_lossy(&header);
    let asks_for_information = header_value(&request, "accept")
        .is_some_and(|value| value.contains("application/nostr+json"));
    if asks_for_information {
        let reply = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/nostr+json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{information}",
            information.len()
        );
        let _ = client.write_all(reply.as_bytes()).await;
    } else if *shut.borrow() != Shut::Open {
        // Shut for messages: only the information gets through.
    } else if let Some(key) = header_value(&request, "sec-websocket-key")
        && client.write_all(upgrade(key).as_bytes()).await.is_ok()
    {
        // A client sends nothing more until it has the reply, so all it sends is the relay's.
        // Shutting the door closes the connection.
        tokio::select! {
            _ = relay.take_connection(client, from) => {}
            _ = shut.wait_for(|shut| *shut != Shut::Open) => {}
        }
    }
}
