// SPDX-License-Identifier: AGPL-3.0-only
//! The server: HTTP to make and end a world and for its pictures, and a WebSocket for the page's calls.
//!
//! | Request | What it does |
//! | --- | --- |
//! | `PUT /worlds/<id>` with `{ "scenario": …, "options": { … } }` | Makes the world of that id, or answers the one there is, if it was made with the same. With `"slot": <number>` the world starts from the scenario's snapshot of that slot, which is built at its first use and has one world at a time: a slot's next world ends the one before |
//! | `GET /worlds/<id>` as a WebSocket | The page's socket: its calls, the answers, events and channel messages |
//! | `GET /worlds/<id>/avatar/…`, `/sticker/…`, `/attachment/…` | What the three URI schemes answer in the app |
//! | `DELETE /worlds/<id>` | Ends the world |
//!
//! A dev host that was started on the tests' relay ([`serve_on`]) makes worlds of the scenario `alone` only, each on
//! that relay and not on one of its own, and from no snapshot.
//!
//! The page chooses the id, so that it knows the addresses of its pictures before the world is made. The id is the
//! world's secret: who knows it is its page.

use std::{
    collections::HashMap,
    convert::Infallible,
    io,
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use futures_util::{SinkExt as _, StreamExt as _};
use http_body_util::{BodyExt as _, Full, Limited};
use hyper::{
    Method, Request, Response, StatusCode,
    body::{Bytes, Incoming},
    header::{self, HeaderValue},
    server::conn::http1,
    service::service_fn,
    upgrade::Upgraded,
};
use hyper_util::rt::TokioIo;
use serde_json::{Value, json};
use tokio::{
    net::TcpListener,
    sync::{OnceCell, mpsc},
};
use tokio_tungstenite::{
    WebSocketStream,
    tungstenite::{Message, handshake::derive_accept_key, protocol::Role},
};

use super::{platform::Options, scenarios, snapshot::Snapshot, world::World};
use crate::{Outbox, call};

/// A page that loads again is back within this; a world whose page is gone for longer is ended.
const KEPT_WITHOUT_A_PAGE: Duration = Duration::from_secs(30);

/// The most a request's body may be: what makes a world is a few names.
const BODY_LIMIT: usize = 64 * 1024;

type Made = Arc<OnceCell<Result<Arc<World>, String>>>;

/// A scenario's snapshot for one of those who ask for worlds side by side: a worker of a test run. Locked while a
/// world is made from it, so that a slot's worlds are made one after the other.
#[derive(Default)]
struct Slot(tokio::sync::Mutex<SlotNow>);

#[derive(Default)]
struct SlotNow {
    /// Built when the slot first asks for a world of the scenario.
    snapshot: Option<Arc<Snapshot>>,
    /// The id of the world that was last made from it, which may have ended since.
    world: Option<String>,
}

/// The worlds by their id. One that is being made is there already, so that it is made once.
#[derive(Default)]
struct Host {
    worlds: Mutex<HashMap<String, Made>>,
    /// By a scenario's state and the slot's number.
    slots: Mutex<HashMap<(String, u64), Arc<Slot>>>,
    /// The tests' relay, when every world is on it and none has its own.
    relay: Option<String>,
}

impl Host {
    fn worlds(&self) -> std::sync::MutexGuard<'_, HashMap<String, Made>> {
        self.worlds.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn world(&self, id: &str) -> Option<Arc<World>> {
        let made = self.worlds().get(id).cloned()?;
        made.get()?.as_ref().ok().cloned()
    }

    /// The world of that id, made now if there is none: built by its people, or with a slot from that slot's
    /// snapshot of the scenario. Whether it was made by this call.
    async fn make(
        &self,
        id: &str,
        scenario: &str,
        options: Options,
        slot: Option<u64>,
    ) -> Result<(Arc<World>, bool), String> {
        let made = self.worlds().entry(id.to_owned()).or_default().clone();
        let mut new = false;
        let world = made
            .get_or_init(|| async {
                new = true;
                let world = match (&self.relay, slot) {
                    (Some(relay), slot) => on_the_tests_relay(relay, scenario, options, slot).await,
                    (None, Some(slot)) => self.of_slot(id, scenario, options, slot).await,
                    (None, None) => World::make(scenario, options).await,
                };
                world.map(Arc::new)
            })
            .await
            .clone();
        if world.is_err() {
            // Not kept: the next request tries again.
            self.worlds().remove(id);
        }
        Ok((world?, new))
    }

    /// A world from the slot's snapshot of the scenario. The slot's world before it is ended first: the two would
    /// need the same ports.
    async fn of_slot(
        &self,
        id: &str,
        scenario: &str,
        options: Options,
        slot: u64,
    ) -> Result<World, String> {
        // The snapshot is of the scenario's state, which scenarios share that differ in what is played in them.
        let state = scenarios::named(scenario)?.state;
        let slot = {
            let mut slots = self.slots.lock().unwrap_or_else(PoisonError::into_inner);
            let slot = slots.entry((state.to_owned(), slot)).or_default();
            slot.clone()
        };
        let mut now = slot.0.lock().await;
        if let Some(before) = now.world.take() {
            self.end(&before).await;
        }
        let snapshot = match &now.snapshot {
            Some(snapshot) => snapshot.clone(),
            None => {
                let built = Arc::new(World::frozen(state).await?);
                now.snapshot.insert(built).clone()
            }
        };
        let world = World::of(&snapshot, scenario, options).await?;
        now.world = Some(id.to_owned());
        Ok(world)
    }

    async fn end(&self, id: &str) -> bool {
        let Some(made) = self.worlds().remove(id) else {
            return false;
        };
        if let Some(Ok(world)) = made.get() {
            world.end().await;
        }
        true
    }

    /// Ends every world, as the program ends: their runtimes are closed before their folders go.
    async fn end_all(&self) {
        let ids: Vec<String> = self.worlds().keys().cloned().collect();
        for id in ids {
            self.end(&id).await;
        }
    }
}

/// A world of a dev host on the tests' relay. The other scenarios put people on a relay of the world's own, and a
/// snapshot keeps what that relay stored.
async fn on_the_tests_relay(
    relay: &str,
    scenario: &str,
    options: Options,
    slot: Option<u64>,
) -> Result<World, String> {
    if scenario != scenarios::ALONE {
        return Err(format!(
            "a dev host on the tests' relay makes the scenario \"{}\" only, not \"{scenario}\"",
            scenarios::ALONE
        ));
    }
    if slot.is_some() {
        return Err("a dev host on the tests' relay has no snapshots".to_owned());
    }
    World::alone_on(relay, options).await
}

/// Serves until the listener fails. Give it a listener on this machine's own address.
pub async fn serve(listener: TcpListener) -> io::Result<()> {
    serve_until(listener, std::future::pending()).await
}

/// Serves until `ended` is, or the listener fails, and then ends every world.
pub async fn serve_until(listener: TcpListener, ended: impl Future<Output = ()>) -> io::Result<()> {
    serve_on(listener, ended, None).await
}

/// The same, with every world on that relay when one is given: the tests' relay, `ws://127.0.0.1:<port>`, which is in
/// a process of its own and has the worlds of other dev hosts on it too. That is how the end-to-end scenarios have
/// two people (docs/e2e.md): a dev host each. A relay that is not on this machine is refused: nothing a world does
/// is published.
pub async fn serve_on(
    listener: TcpListener,
    ended: impl Future<Output = ()>,
    relay: Option<String>,
) -> io::Result<()> {
    if let Some(relay) = &relay {
        let local = relay.strip_prefix("ws://").is_some_and(is_this_machine);
        if !local {
            let why = format!("the dev host uses a relay on this machine only, not {relay}");
            return Err(io::Error::new(io::ErrorKind::InvalidInput, why));
        }
    }
    let host = Arc::new(Host {
        relay,
        ..Host::default()
    });
    let served = tokio::select! {
        served = accept(listener, host.clone()) => served,
        () = ended => Ok(()),
    };
    host.end_all().await;
    served
}

async fn accept(listener: TcpListener, host: Arc<Host>) -> io::Result<()> {
    loop {
        let (stream, _) = listener.accept().await?;
        let host = host.clone();
        tokio::spawn(async move {
            let service = service_fn(move |request| {
                let host = host.clone();
                async move { Ok::<_, Infallible>(respond(host, request).await) }
            });
            // A connection that fails is a page that went away.
            let _ = http1::Builder::new()
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades()
                .await;
        });
    }
}

type Answered = Response<Full<Bytes>>;

fn answer(status: StatusCode, body: impl Into<Bytes>) -> Answered {
    let mut response = Response::new(Full::new(body.into()));
    *response.status_mut() = status;
    response
}

fn json_answer(status: StatusCode, body: &Value) -> Answered {
    let mut response = answer(status, body.to_string());
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    response
}

fn refused(status: StatusCode, why: &str) -> Answered {
    json_answer(status, &json!({ "error": why }))
}

/// Whether the name is this machine's own, with any port: `localhost`, `127.0.0.1` or `[::1]`.
pub(super) fn is_this_machine(host: &str) -> bool {
    let name = match host.strip_prefix('[') {
        Some(rest) => rest.split_once(']').map_or(host, |(name, _)| name),
        None => host.rsplit_once(':').map_or(host, |(name, port)| {
            if port.bytes().all(|digit| digit.is_ascii_digit()) {
                name
            } else {
                host
            }
        }),
    };
    matches!(name, "localhost" | "127.0.0.1" | "::1")
}

/// The page's origin, when the request may be answered: it was sent to this machine by its own name, and by a page
/// that this machine serves, if by a page at all. A page from elsewhere in the developer's browser must not reach a
/// world, and a name that only resolves to this machine is not trusted either.
fn origin_of<B>(request: &Request<B>) -> Result<Option<HeaderValue>, &'static str> {
    let text = |name| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
    };
    if !text(header::HOST).is_some_and(is_this_machine) {
        return Err("the dev host answers only by this machine's own name");
    }
    let Some(origin) = request.headers().get(header::ORIGIN) else {
        return Ok(None);
    };
    let local = origin
        .to_str()
        .ok()
        .and_then(|origin| origin.strip_prefix("http://"))
        .is_some_and(is_this_machine);
    if local {
        Ok(Some(origin.clone()))
    } else {
        Err("the dev host answers only pages served from this machine")
    }
}

/// A world's id as a page makes it: letters, digits and hyphens, long enough not to be guessed.
fn is_id(id: &str) -> bool {
    (16..=64).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

async fn respond(host: Arc<Host>, request: Request<Incoming>) -> Answered {
    let origin = match origin_of(&request) {
        Ok(origin) => origin,
        Err(why) => return refused(StatusCode::FORBIDDEN, why),
    };
    let mut response = route(host, request).await;
    if let Some(origin) = origin {
        // The page is on another port than the dev host, which a browser counts as another origin.
        let headers = response.headers_mut();
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
        headers.insert(header::VARY, HeaderValue::from_static("Origin"));
        headers.insert(
            header::ACCESS_CONTROL_ALLOW_METHODS,
            HeaderValue::from_static("GET, PUT, DELETE, OPTIONS"),
        );
        headers.insert(
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            HeaderValue::from_static("content-type, range"),
        );
    }
    response
}

async fn route(host: Arc<Host>, request: Request<Incoming>) -> Answered {
    if request.method() == Method::OPTIONS {
        return answer(StatusCode::NO_CONTENT, Bytes::new());
    }
    let path = request.uri().path().to_owned();
    let mut parts = path.trim_start_matches('/').splitn(3, '/');
    let (first, id, rest) = (parts.next(), parts.next(), parts.next());
    match (request.method().clone(), first, id, rest) {
        (Method::GET, Some(""), None, None) => {
            let worlds = host.worlds().len();
            json_answer(
                StatusCode::OK,
                &json!({ "name": "pc-devhost", "worlds": worlds }),
            )
        }
        (_, Some("worlds"), Some(id), _) if !is_id(id) => refused(
            StatusCode::BAD_REQUEST,
            "a world's id is 16 to 64 letters, digits and hyphens",
        ),
        (Method::PUT, Some("worlds"), Some(id), None) => make(&host, id, request).await,
        (Method::DELETE, Some("worlds"), Some(id), None) => {
            if host.end(id).await {
                answer(StatusCode::NO_CONTENT, Bytes::new())
            } else {
                refused(StatusCode::NOT_FOUND, "there is no such world")
            }
        }
        (Method::GET, Some("worlds"), Some(id), None) => match host.world(id) {
            Some(world) => socket(host.clone(), id.to_owned(), world, request),
            None => refused(StatusCode::NOT_FOUND, "there is no such world"),
        },
        (Method::GET, Some("worlds"), Some(id), Some(rest)) => match host.world(id) {
            Some(world) => picture(&world, rest, request).await,
            None => refused(StatusCode::NOT_FOUND, "there is no such world"),
        },
        (Method::POST, Some("worlds"), Some(id), Some(rest)) => match host.world(id) {
            Some(world) => controls::acted(&world, rest, request).await,
            None => refused(StatusCode::NOT_FOUND, "there is no such world"),
        },
        _ => refused(StatusCode::NOT_FOUND, "the dev host has nothing there"),
    }
}

async fn make(host: &Host, id: &str, request: Request<Incoming>) -> Answered {
    let body = Limited::new(request.into_body(), BODY_LIMIT)
        .collect()
        .await;
    let Ok(body) = body.map(|body| body.to_bytes()) else {
        return refused(
            StatusCode::PAYLOAD_TOO_LARGE,
            "too much to make a world from",
        );
    };
    let asked: Value = if body.is_empty() {
        json!({})
    } else {
        match serde_json::from_slice(&body) {
            Ok(asked) => asked,
            Err(_) => return refused(StatusCode::BAD_REQUEST, "what makes a world is JSON"),
        }
    };
    let scenario = asked["scenario"].as_str().unwrap_or(scenarios::DEFAULT);
    let options = match Options::read(&asked["options"]) {
        Ok(options) => options,
        Err(why) => return refused(StatusCode::UNPROCESSABLE_ENTITY, &why),
    };
    let slot = match &asked["slot"] {
        Value::Null => None,
        slot => match slot.as_u64() {
            Some(slot) => Some(slot),
            None => return refused(StatusCode::UNPROCESSABLE_ENTITY, "a slot is a number"),
        },
    };
    match host.make(id, scenario, options.clone(), slot).await {
        // Not answered as if it were what was asked for: the page would show another world than its address says.
        Ok((world, false)) if world.scenario != scenario => refused(
            StatusCode::CONFLICT,
            &format!("this world is of the scenario \"{}\"", world.scenario),
        ),
        Ok((world, false)) if world.options != options => refused(
            StatusCode::CONFLICT,
            &format!("this world was made with {}", world.options),
        ),
        Ok((world, new)) => {
            let status = if new {
                StatusCode::CREATED
            } else {
                StatusCode::OK
            };
            let made = json!({ "id": id, "me": world.me(), "people": world.people() });
            json_answer(status, &made)
        }
        Err(why) => refused(StatusCode::UNPROCESSABLE_ENTITY, &why),
    }
}

/// What the app's schemes `avatar`, `sticker` and `attachment` answer, from the world's core.
async fn picture(world: &World, rest: &str, request: Request<Incoming>) -> Answered {
    let core = &world.page.core;
    let (scheme, path) = rest.split_once('/').unwrap_or((rest, ""));
    let path = format!("/{path}");
    let served = match scheme {
        "avatar" => core.avatar(&path).await,
        "sticker" => core.sticker(&path),
        "attachment" => {
            // As the web view asks the scheme: the path, and the headers, which can ask for a part of a film.
            let mut asked = Request::new(Vec::new());
            *asked.headers_mut() = request.headers().clone();
            match path.parse() {
                Ok(uri) => *asked.uri_mut() = uri,
                Err(_) => return refused(StatusCode::BAD_REQUEST, "not a path"),
            }
            core.attachment(&asked).await
        }
        _ => return refused(StatusCode::NOT_FOUND, "the dev host has nothing there"),
    };
    served.map(|body| Full::new(Bytes::from(body)))
}

/// Answers the WebSocket handshake, and serves the socket once the connection is one.
fn socket(
    host: Arc<Host>,
    id: String,
    world: Arc<World>,
    mut request: Request<Incoming>,
) -> Answered {
    let key = request.headers().get(header::SEC_WEBSOCKET_KEY);
    let Some(accept) = key.map(|key| derive_accept_key(key.as_bytes())) else {
        return refused(
            StatusCode::UPGRADE_REQUIRED,
            "a world is talked to over a WebSocket",
        );
    };
    let upgraded = hyper::upgrade::on(&mut request);
    tokio::spawn(async move {
        if let Ok(upgraded) = upgraded.await {
            let stream = TokioIo::new(upgraded);
            let socket = WebSocketStream::from_raw_socket(stream, Role::Server, None).await;
            page(host, id, world, socket).await;
        }
    });
    let mut response = answer(StatusCode::SWITCHING_PROTOCOLS, Bytes::new());
    let headers = response.headers_mut();
    headers.insert(header::CONNECTION, HeaderValue::from_static("Upgrade"));
    headers.insert(header::UPGRADE, HeaderValue::from_static("websocket"));
    if let Ok(accept) = HeaderValue::from_str(&accept) {
        headers.insert(header::SEC_WEBSOCKET_ACCEPT, accept);
    }
    response
}

/// One page's socket, until it closes.
async fn page(
    host: Arc<Host>,
    id: String,
    world: Arc<World>,
    socket: WebSocketStream<TokioIo<Upgraded>>,
) {
    let (mut write, mut read) = socket.split();
    let (frames, mut to_write) = mpsc::unbounded_channel::<String>();
    let (number, loaded_again) = world.sockets.join(frames.clone());
    if loaded_again {
        // As the app does when its web view loads a page: what the page before had open is nobody's now.
        world.page.core.page_replaced();
    }
    let writer = tokio::spawn(async move {
        while let Some(frame) = to_write.recv().await {
            if write.send(Message::text(frame)).await.is_err() {
                break;
            }
        }
    });
    // A subscription's messages go to the socket whose call opened it.
    let outbox = Outbox::new({
        let frames = frames.clone();
        move |channel, message| {
            let frame = json!({ "channel": channel, "message": message });
            frames.send(frame.to_string()).is_ok()
        }
    });
    while let Some(Ok(message)) = read.next().await {
        match message {
            Message::Text(text) => called(&world, text.as_str(), &frames, &outbox),
            Message::Close(_) => break,
            _ => {}
        }
    }
    writer.abort();
    if world.sockets.leave(number) {
        let joined = world.sockets.joined();
        tokio::spawn(async move {
            tokio::time::sleep(KEPT_WITHOUT_A_PAGE).await;
            // No page came back, and it is still the world that was left.
            let same = host.world(&id).is_some_and(|now| Arc::ptr_eq(&now, &world));
            if same && world.sockets.is_empty() && world.sockets.joined() == joined {
                host.end(&id).await;
            }
        });
    }
}

/// A frame from the page: `{ "id": 12, "command": "send_text", "args": { … } }`. The answer is
/// `{ "id": 12, "ok": … }` or `{ "id": 12, "error": … }`, with what the app's `invoke` resolves or rejects with.
fn called(
    world: &Arc<World>,
    frame: &str,
    frames: &mpsc::UnboundedSender<String>,
    outbox: &Outbox,
) {
    let Ok(mut frame) = serde_json::from_str::<Value>(frame) else {
        return;
    };
    let (id, arguments) = (frame["id"].take(), frame["args"].take());
    let Some(command) = frame["command"].as_str() else {
        return;
    };
    let answer = move |answer: Result<Value, Value>| match answer {
        Ok(value) => json!({ "id": id, "ok": value }).to_string(),
        Err(refusal) => json!({ "id": id, "error": refusal }).to_string(),
    };
    // The page begins to follow its calls: a scenario with a call to play begins it once the page was answered.
    let follows = (command == "open_call_changes").then(|| arguments["scopeId"].clone());
    match call(&world.page.core, command, arguments, outbox) {
        // Tauri's words for it.
        None => {
            let refusal = Value::String(format!("Command {command} not found"));
            let _ = frames.send(answer(Err(refusal)));
        }
        Some(waiting) => {
            let (frames, world) = (frames.clone(), world.clone());
            tokio::spawn(async move {
                let answered = waiting.await;
                let opened = answered.is_ok();
                let _ = frames.send(answer(answered));
                if let Some(scope) = follows.filter(|_| opened) {
                    world.page_follows_calls(scope);
                }
            });
        }
    }
}

mod controls;
#[cfg(test)]
mod tests;
