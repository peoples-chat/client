// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: built from docs/device-linking-protocol.md sections 6.1 ("Transport", "Liveness") and 6.9. The
// relay client is built as MDK v0.19.0's crates/marmot-app/src/nip46/transport.rs builds its own, through
// transport-nostr-adapter's network_proxy, so the app's proxy setting applies.
//! A handover session over the app's relays: a throwaway Nostr key, the subscriptions, sending to every relay,
//! dropping duplicates and anything that is not a message of this session, the session's end, and the sealed channel
//! once the keys are made. What the messages mean is the flows' (A and B); this only carries them.

use std::{
    collections::{HashSet, VecDeque},
    fmt,
    future::Future,
    time::Duration,
};

use tokio::sync::mpsc;

use nostr::prelude::{
    Event, EventId, Filter, Keys, Kind, MachineReadablePrefix, PublicKey, RelayUrl, Timestamp,
};
use nostr_sdk::prelude::{Client, ClientNotification, RelayMessage, StreamExt};
use transport_nostr_adapter::network_proxy;

use super::{
    KIND, Role,
    frame::{self, Frame, FrameError, Opener, Sealer},
    limits::Deadline,
    qr::{MAX_RELAY_HINTS, Rid},
    schedule::SessionKeys,
    wire::{self, Address, Message, MessageType},
};

/// How long a relay may take to connect and to confirm a subscription.
const RELAY_WAIT: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum SessionError {
    /// The session's time ran out.
    #[error("the session timed out")]
    Timeout,
    /// No relay could be reached: none connected, or none answered.
    #[error("no relay could be reached")]
    Unreachable,
    /// Relays answered, but none took the subscription or the message: each that answered refused it (`OK false` or
    /// `CLOSED`, such as "blocked: kind 24910 is not accepted by this relay"). The network is there.
    #[error("no relay would carry the session")]
    Refused,
    /// The relays' connection ended.
    #[error("the relays closed")]
    Closed,
    /// A message to the peer before there is one.
    #[error("no peer yet")]
    NoPeer,
    /// A sealed frame before the keys were made.
    #[error("no keys yet")]
    NotEstablished,
    #[error(transparent)]
    Frame(#[from] FrameError),
}

/// What a session needs of the relays. `SdkRelays` is the real one.
pub trait Relays: Send {
    /// Subscribes to these filters, and resolves once at least one relay has them live: ephemeral events reach only
    /// live subscribers, so the device that shows a code must be listening before it shows it. A relay that closes the
    /// subscription refused it; `Refused` when every relay that answered did.
    fn listen(
        &mut self,
        filters: Vec<Filter>,
    ) -> impl Future<Output = Result<(), SessionError>> + Send;
    /// Sends to every relay; succeeds when at least one took it. `Refused` when none took it and at least one answered
    /// with a refusal; `Unreachable` when none answered.
    fn publish(&self, event: &Event) -> impl Future<Output = Result<(), SessionError>> + Send;
    /// The next event of the subscriptions, from any relay, duplicates included. None once closed.
    fn next(&mut self) -> impl Future<Output = Option<Event>> + Send;
    fn close(&mut self) -> impl Future<Output = ()> + Send;
}

/// The relays of a session: the app's defaults, then up to two hints of the QR code, without repeats.
pub fn rendezvous_relays(defaults: &[String], hints: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for relay in defaults.iter().chain(hints.iter().take(MAX_RELAY_HINTS)) {
        if !out.contains(relay) {
            out.push(relay.clone());
        }
    }
    out
}

/// Why no relay took a message, from each relay's failure. A relay's own answer (`OK false`) begins with one of NIP-01's
/// machine-readable prefixes ("blocked:", "restricted:", "rate-limited:" …); the client's own failures ("relay not
/// connected", a timeout) do not. One relay that answered is enough to know the network is there.
pub fn not_sent<'a>(failures: impl IntoIterator<Item = &'a str>) -> SessionError {
    if failures
        .into_iter()
        .any(|failure| MachineReadablePrefix::parse(failure).is_some())
    {
        SessionError::Refused
    } else {
        SessionError::Unreachable
    }
}

/// The app's relays through its own SDK client, as MDK's NIP-46 sessions do: the relay plane has no way to send
/// another key's events.
pub struct SdkRelays {
    client: Client,
    /// The client's notifications, forwarded by a task that ends with the client.
    notifications: mpsc::UnboundedReceiver<ClientNotification>,
    pending: VecDeque<Event>,
}

impl SdkRelays {
    /// Connects to the relays that parse. None of them: unreachable.
    pub async fn connect(urls: &[String]) -> Result<Self, SessionError> {
        let client = network_proxy::nostr_builder(network_proxy::socks5_proxy()).build();
        let mut stream = client.notifications();
        let (sender, notifications) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            while let Some(notification) = stream.next().await {
                if sender.send(notification).is_err() {
                    break;
                }
            }
        });
        let mut added = 0;
        for url in urls {
            if let Ok(url) = RelayUrl::parse(url)
                && client.add_relay(url).await.is_ok()
            {
                added += 1;
            }
        }
        if added == 0 {
            return Err(SessionError::Unreachable);
        }
        client.connect().and_wait(RELAY_WAIT).await;
        Ok(Self {
            client,
            notifications,
            pending: Default::default(),
        })
    }
}

impl Relays for SdkRelays {
    async fn listen(&mut self, filters: Vec<Filter>) -> Result<(), SessionError> {
        for filter in filters {
            let output = self
                .client
                .subscribe(filter)
                .await
                .map_err(|_| SessionError::Unreachable)?;
            let id = output.value;
            let mut awaiting = output.success;
            let asked = awaiting.len();
            if asked == 0 {
                return Err(SessionError::Unreachable);
            }
            let mut live = 0;
            let mut refused = 0;
            let deadline = tokio::time::Instant::now() + RELAY_WAIT;
            while !awaiting.is_empty() {
                match tokio::time::timeout_at(deadline, self.notifications.recv()).await {
                    Ok(Some(ClientNotification::Message { relay_url, message })) => {
                        // EOSE: live there. CLOSED: that relay refused the subscription.
                        let (answer, took) = match message.as_ref() {
                            RelayMessage::EndOfStoredEvents {
                                subscription_id, ..
                            } => (Some(subscription_id), true),
                            RelayMessage::Closed {
                                subscription_id, ..
                            } => (Some(subscription_id), false),
                            _ => (None, false),
                        };
                        if answer.is_some_and(|subscription| subscription.as_ref() == &id)
                            && awaiting.remove(&relay_url).is_some()
                        {
                            if took {
                                live += 1;
                            } else {
                                refused += 1;
                            }
                        }
                    }
                    Ok(Some(ClientNotification::Event { event, .. })) => {
                        self.pending.push_back(Event::clone(&event));
                    }
                    Ok(Some(_)) => {}
                    Ok(None) => return Err(SessionError::Closed),
                    Err(_) => break,
                }
            }
            debug_assert!(live + refused + awaiting.len() == asked);
            if live == 0 {
                return Err(if refused > 0 {
                    SessionError::Refused
                } else {
                    SessionError::Unreachable
                });
            }
        }
        Ok(())
    }

    async fn publish(&self, event: &Event) -> Result<(), SessionError> {
        let output = self
            .client
            .send_event(event)
            .await
            .map_err(|_| SessionError::Unreachable)?;
        if !output.success.is_empty() {
            return Ok(());
        }
        Err(not_sent(output.failed.values().map(String::as_str)))
    }

    async fn next(&mut self) -> Option<Event> {
        if let Some(event) = self.pending.pop_front() {
            return Some(event);
        }
        while let Some(notification) = self.notifications.recv().await {
            if let ClientNotification::Event { event, .. } = notification {
                return Some(Event::clone(&event));
            }
        }
        None
    }

    async fn close(&mut self) {
        let _ = tokio::time::timeout(Duration::from_secs(2), self.client.shutdown()).await;
    }
}

/// A message of the session, with the one-time key that sent it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Received {
    pub from: PublicKey,
    /// `Rid` for a session's first message, `Peer` for the rest.
    pub address: Address,
    pub message: Message,
}

/// One handover session on one device.
pub struct Session<R: Relays> {
    relays: R,
    keys: Keys,
    /// The device showed the code (it listens on the rid) or scanned it.
    showed: bool,
    rid: Rid,
    peer: Option<PublicKey>,
    first_sent: bool,
    seen: HashSet<EventId>,
    ends: Deadline,
    sealer: Option<Sealer>,
    opener: Option<Opener>,
    role: Role,
}

impl<R: Relays> fmt::Debug for Session<R> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Session { .. }")
    }
}

fn kind() -> Kind {
    Kind::Custom(KIND)
}

impl<R: Relays> Session<R> {
    /// The device that shows a code: listens on the rid and on its own key, and only then returns, so the caller can
    /// show the code.
    pub async fn show(
        relays: R,
        role: Role,
        rid: Rid,
        lasts: Duration,
    ) -> Result<Self, SessionError> {
        Self::open(relays, role, rid, lasts, true).await
    }

    /// The device that scanned a code: listens on its own key, then speaks first.
    pub async fn scan(
        relays: R,
        role: Role,
        rid: Rid,
        lasts: Duration,
    ) -> Result<Self, SessionError> {
        Self::open(relays, role, rid, lasts, false).await
    }

    async fn open(
        mut relays: R,
        role: Role,
        rid: Rid,
        lasts: Duration,
        showed: bool,
    ) -> Result<Self, SessionError> {
        let keys = Keys::generate();
        let mut filters = vec![Filter::new().kind(kind()).pubkey(keys.public_key())];
        if showed {
            filters.push(
                Filter::new()
                    .kind(kind())
                    .custom_tag(wire::x_tag(), rid.to_hex()),
            );
        }
        if let Err(error) = relays.listen(filters).await {
            relays.close().await;
            return Err(error);
        }
        Ok(Self {
            relays,
            keys,
            showed,
            rid,
            peer: None,
            first_sent: false,
            seen: HashSet::new(),
            ends: Deadline::after(lasts),
            sealer: None,
            opener: None,
            role,
        })
    }

    /// This session's one-time Nostr key, which the transcripts name.
    pub fn nostr_public_key(&self) -> PublicKey {
        self.keys.public_key()
    }

    pub fn peer(&self) -> Option<PublicKey> {
        self.peer
    }

    /// The peer, once the flow accepted its first valid message. Later messages from other keys are dropped, except
    /// further first messages to a shown code, which the flow needs to see to end the session on two answers.
    pub fn set_peer(&mut self, peer: PublicKey) {
        self.peer = Some(peer);
    }

    /// The session now ends after `lasts` from now: the next stage of 6.8.
    pub fn extend(&mut self, lasts: Duration) {
        self.ends = Deadline::after(lasts);
    }

    pub fn deadline(&self) -> Deadline {
        self.ends
    }

    /// The session now ends at `deadline`.
    pub fn end_at(&mut self, deadline: Deadline) {
        self.ends = deadline;
    }

    /// Sends a message to one key before the session has its peer: flow B's Target answers each B2 it hears, and only
    /// the Source's B4 tells it which was the Source (6.3).
    pub async fn send_to(
        &mut self,
        to: PublicKey,
        kind: MessageType,
        body: &[u8],
    ) -> Result<(), SessionError> {
        let event = wire::build_event(&self.keys, Address::Peer(to), kind, body, self.expires_at());
        self.relays.publish(&event).await
    }

    /// The `expiration` of every event: the session's end (6.8).
    fn expires_at(&self) -> Timestamp {
        Timestamp::from(
            Timestamp::now()
                .as_secs()
                .saturating_add(self.ends.remaining().as_secs().max(1)),
        )
    }

    /// Sends a message: the scanner's first to the rid, everything else to the peer.
    pub async fn send(&mut self, kind: MessageType, body: &[u8]) -> Result<(), SessionError> {
        let address = match self.peer {
            Some(peer) => Address::Peer(peer),
            None if !self.showed && !self.first_sent => Address::Rid(self.rid),
            None => return Err(SessionError::NoPeer),
        };
        let event = wire::build_event(&self.keys, address, kind, body, self.expires_at());
        self.relays.publish(&event).await?;
        self.first_sent = true;
        Ok(())
    }

    /// The next message of this session, until it ends. Dropped without a word: duplicates (by event id), events that
    /// are not the protocol's or not addressed to this session, the device's own, and, once there is a peer, messages
    /// to this key from any other.
    pub async fn recv(&mut self) -> Result<Received, SessionError> {
        loop {
            let event = match tokio::time::timeout_at(self.ends.0, self.relays.next()).await {
                Err(_) => return Err(SessionError::Timeout),
                Ok(None) => return Err(SessionError::Closed),
                Ok(Some(event)) => event,
            };
            if let Some(received) = self.check(&event) {
                return Ok(received);
            }
        }
    }

    fn check(&mut self, event: &Event) -> Option<Received> {
        if !self.seen.insert(event.id) || event.pubkey == self.keys.public_key() {
            return None;
        }
        let rid = self.showed.then_some(self.rid);
        let (address, message) =
            wire::accept(event, rid, &self.keys.public_key(), Timestamp::now()).ok()?;
        let from_peer = self.peer.is_none_or(|peer| peer == event.pubkey);
        let opening = matches!(address, Address::Rid(_));
        // A sealed frame is never a first message.
        if opening && message.kind.is_sealed() {
            return None;
        }
        (opening || from_peer).then_some(Received {
            from: event.pubkey,
            address,
            message,
        })
    }

    /// The keys are made: frames can be sealed and opened from now.
    pub fn establish(&mut self, keys: &SessionKeys) {
        let (sealer, opener) = frame::channel(keys, self.role);
        self.sealer = Some(sealer);
        self.opener = Some(opener);
    }

    pub async fn send_frame(&mut self, frame: &Frame) -> Result<(), SessionError> {
        let sealer = self.sealer.as_mut().ok_or(SessionError::NotEstablished)?;
        let sealed = sealer.seal_frame(frame)?;
        self.send(frame.kind(), &sealed).await
    }

    /// Opens a sealed message of the peer. One that does not open is to be ignored by the caller.
    pub fn open_frame(&mut self, received: &Received) -> Result<Frame, SessionError> {
        if self.peer != Some(received.from) {
            return Err(SessionError::NoPeer);
        }
        let opener = self.opener.as_mut().ok_or(SessionError::NotEstablished)?;
        Ok(opener.open_frame(received.message.kind, &received.message.body)?)
    }

    /// Ends the session: closes the relays and erases the keys.
    pub async fn close(mut self) {
        self.sealer = None;
        self.opener = None;
        self.relays.close().await;
    }
}
