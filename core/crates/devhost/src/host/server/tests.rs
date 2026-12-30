// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no dev host.
//! The dev host over real sockets on this machine, as a page and a test's fixture reach it.

use std::{cell::RefCell, collections::VecDeque, future::Future};

use pc_domain::chats::people::pictures;
use pc_testkit::two_clients::TestRelay;
use tokio::net::TcpStream;
use tokio_tungstenite::{MaybeTlsStream, connect_async};

use super::*;
use crate::host::testing::{Answer, default_s_turn, request};

/// On the one runtime of this process's tests (host/mod.rs). The test's dev hosts are ended before the test is, and
/// with them their worlds, as the program ends its own.
fn on_the_runtime(test: impl Future<Output = ()>) {
    crate::host::testing::runtime().block_on(async {
        test.await;
        for (end, served) in HOSTS.take() {
            let _ = end.send(());
            served.await.expect("the dev host ends").expect("it served");
        }
    });
}

/// A dev host of a test: what ends it, and its task.
type Served = (
    tokio::sync::oneshot::Sender<()>,
    tokio::task::JoinHandle<io::Result<()>>,
);

thread_local! {
    /// The dev hosts of the test on this thread: `block_on` runs a test on the thread that called it.
    static HOSTS: RefCell<Vec<Served>> = const { RefCell::new(Vec::new()) };
}

/// A dev host on a free port, until the test ends. Its port.
async fn host() -> u16 {
    host_on(None).await
}

/// The same, with its worlds on that relay if one is given.
async fn host_on(relay: Option<&str>) -> u16 {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("listen");
    let port = listener.local_addr().expect("an address").port();
    let (end, ended) = tokio::sync::oneshot::channel::<()>();
    let ended = async {
        let _ = ended.await;
    };
    let served = tokio::spawn(serve_on(listener, ended, relay.map(str::to_owned)));
    HOSTS.with_borrow_mut(|hosts| hosts.push((end, served)));
    port
}

/// Makes the world of that id with the scenario `new`.
async fn make_world(port: u16, id: &str) -> Answer {
    let path = format!("/worlds/{id}");
    request(port, "PUT", &path, &[], r#"{ "scenario": "new" }"#).await
}

/// A world of the scenario `new` with those options, which are the parameters of its page's address.
async fn make_world_as(port: u16, id: &str, options: Value) -> Answer {
    let path = format!("/worlds/{id}");
    let asked = json!({ "scenario": "new", "options": options }).to_string();
    request(port, "PUT", &path, &[], &asked).await
}

/// A page's socket.
struct Page {
    socket: WebSocketStream<MaybeTlsStream<TcpStream>>,
    next: u64,
    /// Frames that came while another was waited for.
    kept: VecDeque<Value>,
}

impl Page {
    async fn open(port: u16, id: &str) -> Self {
        let address = format!("ws://127.0.0.1:{port}/worlds/{id}");
        let (socket, _) = connect_async(address).await.expect("the socket opens");
        Self {
            socket,
            next: 1,
            kept: VecDeque::new(),
        }
    }

    async fn frame(&mut self) -> Value {
        loop {
            let message = self.socket.next().await.expect("the socket is open");
            if let Message::Text(text) = message.expect("a frame") {
                return serde_json::from_str(text.as_str()).expect("JSON");
            }
        }
    }

    /// The first frame, kept or new, that is the one. The others are kept.
    async fn until(&mut self, is_it: impl Fn(&Value) -> bool) -> Value {
        if let Some(at) = self.kept.iter().position(&is_it) {
            return self.kept.remove(at).expect("it is there");
        }
        let waiting = async {
            loop {
                let frame = self.frame().await;
                if is_it(&frame) {
                    return frame;
                }
                self.kept.push_back(frame);
            }
        };
        tokio::time::timeout(Duration::from_secs(120), waiting)
            .await
            .expect("the frame in time")
    }

    /// Calls a command as the front end's `invoke` does. What it resolves with, or what it rejects with.
    async fn call(&mut self, command: &str, args: Value) -> Result<Value, Value> {
        let id = self.next;
        self.next += 1;
        let frame = json!({ "id": id, "command": command, "args": args });
        self.socket
            .send(Message::text(frame.to_string()))
            .await
            .expect("send");
        let mut answer = self.until(|frame| frame["id"] == id).await;
        match answer.get("error") {
            Some(_) => Err(answer["error"].take()),
            None => Ok(answer["ok"].take()),
        }
    }

    async fn ask(&mut self, command: &str, args: Value) -> Value {
        self.call(command, args)
            .await
            .unwrap_or_else(|refused| panic!("{command} was refused: {refused}"))
    }
}

/// What P3.1 is done with: a page with nothing signs up, starts a chat with the other person and sends.
#[test]
fn a_page_signs_up_starts_a_chat_and_sends() {
    on_the_runtime(async {
        let port = host().await;
        let made = make_world(port, "a-world-for-the-first-chat").await;
        assert_eq!(made.status, 201, "{}", String::from_utf8_lossy(&made.body));
        let people = made.json()["people"].clone();
        assert_eq!(people[0]["name"], "Ana", "{people}");
        let ana = people[0]["npub"].as_str().expect("Ana's npub").to_owned();
        assert!(ana.starts_with("npub1"), "{ana}");
        // The page's own person has no account in a new install.
        let me = json!({ "name": "me", "npub": null, "accountIdHex": null });
        assert_eq!(made.json()["me"], me);

        let mut page = Page::open(port, "a-world-for-the-first-chat").await;
        // A new install.
        let accounts = page.ask("list_accounts", Value::Null).await;
        assert_eq!(accounts["accounts"], json!([]), "{accounts}");

        // Sign up. The core tells of the account, under the front end's name for the event.
        let profile = json!({ "name": "Mia", "displayName": "Mia" });
        let created = page
            .ask("create_identity", json!({ "profile": profile }))
            .await;
        let account = created["account"]["label"].clone();
        page.until(|frame| frame["event"] == "accountsChanged")
            .await;
        let scope = page
            .ask("activate_account_scope", json!({ "accountRef": account }))
            .await;
        let scope = scope["scopeId"].clone();

        // Start a chat with Ana, who is on the world's relay.
        let start = json!({ "scopeId": scope, "memberRef": ana, "disappearingMessageSecs": 0 });
        let group = page.ask("start_direct_conversation", start).await;
        assert!(group.is_string(), "{group}");

        // Open it and send: the window says so, on the channel the page named.
        let open = json!({
            "scopeId": scope,
            "groupIdHex": group,
            "target": { "type": "latest" },
            "initialRows": null,
            "timeoutMs": 0,
            "channel": "c1",
        });
        let opened = page.ask("open_conversation_window", open).await;
        let send = json!({
            "scopeId": scope,
            "groupIdHex": group,
            "text": "Hello from a browser",
            "tags": [],
            "clientToken": "first",
        });
        let sent = page.ask("send_text_with_client_token", send).await;
        assert!(sent["messageIdHex"].is_string(), "{sent}");
        loop {
            let update = page.until(|frame| frame["channel"] == "c1").await;
            assert_eq!(update["message"]["subId"], opened["subId"], "{update}");
            if update.to_string().contains("Hello from a browser") {
                break;
            }
            // As the page does: the next update comes when this one was handled.
            let handled = json!({ "subId": opened["subId"] });
            page.ask("ack_subscription", handled).await;
        }
    });
}

/// A world of the scenario `new` from that slot's snapshot, with those options.
async fn make_world_of_slot(port: u16, id: &str, slot: Value, options: Value) -> Answer {
    let path = format!("/worlds/{id}");
    let asked = json!({ "scenario": "new", "options": options, "slot": slot }).to_string();
    request(port, "PUT", &path, &[], &asked).await
}

/// With a slot a world starts from the slot's snapshot of its scenario: the same other people each time, a new
/// install each time, on the device its address says. A slot has one world at a time, and slots have a snapshot each.
#[test]
fn a_slot_s_worlds_start_from_its_snapshot_one_after_the_other() {
    on_the_runtime(async {
        let port = host().await;
        let first =
            make_world_of_slot(port, "the-first-world-of-a-slot", json!(1), json!({})).await;
        assert_eq!(
            first.status,
            201,
            "{}",
            String::from_utf8_lossy(&first.body)
        );
        let ana = first.json()["people"][0].clone();
        assert_eq!(ana["name"], "Ana");

        // Its page signs up and finds Ana, whose account the snapshot's relay has.
        let mut page = Page::open(port, "the-first-world-of-a-slot").await;
        let account = new_account(&mut page).await;
        let scope = page.ask("activate_account_scope", account).await;
        let start = json!({
            "scopeId": scope["scopeId"],
            "memberRef": ana["npub"],
            "disappearingMessageSecs": 0,
        });
        let chat = page.ask("start_direct_conversation", start).await;
        assert!(chat.is_string(), "{chat}");

        // The page asks for its world again, without a slot as a page does: it is there.
        let again = make_world(port, "the-first-world-of-a-slot").await;
        assert_eq!(again.status, 200);

        // The slot's next world: the same Ana, nobody signed up, and a phone, though the snapshot was built on a Mac.
        let android = json!({ "phone": "android" });
        let second =
            make_world_of_slot(port, "the-second-world-of-a-slot", json!(1), android).await;
        assert_eq!(
            second.status,
            201,
            "{}",
            String::from_utf8_lossy(&second.body)
        );
        assert_eq!(second.json()["people"][0], ana);
        let mut next = Page::open(port, "the-second-world-of-a-slot").await;
        let accounts = next.ask("list_accounts", Value::Null).await;
        assert_eq!(accounts["accounts"], json!([]), "{accounts}");
        assert_eq!(next.ask("phone_system", Value::Null).await, "android");
        // The first is ended: the two would have had one relay's port.
        let avatar = "/worlds/the-first-world-of-a-slot/avatar/nobody";
        assert_eq!(request(port, "GET", avatar, &[], "").await.status, 404);

        // Another slot has a snapshot of its own, built by people of its own, and its world is beside the other's.
        let newer = json!({ "update": "0.2.0" });
        let beside = make_world_of_slot(port, "a-world-of-another-slot", json!(2), newer).await;
        assert_eq!(
            beside.status,
            201,
            "{}",
            String::from_utf8_lossy(&beside.body)
        );
        assert_eq!(beside.json()["people"][0]["name"], "Ana");
        assert_ne!(beside.json()["people"][0]["npub"], ana["npub"]);
        let accounts = next.ask("list_accounts", Value::Null).await;
        assert_eq!(accounts["accounts"], json!([]), "{accounts}");
        // Its device checks for a newer version when it starts, as one does that never checked: whoever built the
        // snapshot left no check behind.
        let mut third = Page::open(port, "a-world-of-another-slot").await;
        let found = update_status_past(&mut third, &["idle", "checking"]).await;
        assert_eq!(found["phase"]["type"], "available", "{found}");

        // A slot is a number.
        let refused = make_world_of_slot(port, "a-world-of-no-slot", json!("one"), json!({})).await;
        assert_eq!(refused.status, 422);
        assert_eq!(refused.json()["error"], "a slot is a number");
    });
}

/// The page's first call once it is as `wanted`, from the lists its core sends on the channel `calls`. Each list is
/// said to be handled, as the page says it: the next comes only then.
async fn call_that(page: &mut Page, opened: &Value, wanted: impl Fn(&Value) -> bool) -> Value {
    loop {
        let update = page.until(|frame| frame["channel"] == "calls").await;
        let handled = json!({ "subId": opened["subId"] });
        page.ask("ack_subscription", handled).await;
        let call = update["message"]["data"]["calls"][0].clone();
        if wanted(&call) {
            return call;
        }
    }
}

/// The fake's `?call=incoming`, `answered` and `failed` are scenarios: Ava's account with its chats, and a call that
/// begins when her page follows its calls. The three share the snapshot of `default`.
#[test]
fn a_call_s_scenario_plays_its_call_once_the_page_follows_its_calls() {
    on_the_runtime(async {
        let _turn = default_s_turn().await;
        let port = host().await;
        let mut anas = Vec::new();
        for scenario in ["call-incoming", "call-answered", "call-failed"] {
            let path = format!("/worlds/a-world-of-{scenario}");
            let asked = json!({ "scenario": scenario, "slot": 3 }).to_string();
            let made = request(port, "PUT", &path, &[], &asked).await;
            assert_eq!(made.status, 201, "{}", String::from_utf8_lossy(&made.body));
            let (me, ana) = (made.json()["me"].clone(), made.json()["people"][0].clone());
            assert_eq!((&me["name"], &ana["name"]), (&json!("Ava"), &json!("Ana")));
            anas.push(ana["npub"].clone());

            let mut page = Page::open(port, &format!("a-world-of-{scenario}")).await;
            let account = json!({ "accountRef": me["accountIdHex"] });
            let scope = page.ask("activate_account_scope", account).await;
            let scope = scope["scopeId"].clone();
            // Nothing rings before the page follows its calls: it sees the call begin.
            let follow = json!({ "scopeId": scope, "channel": "calls" });
            let opened = page.ask("open_call_changes", follow).await;
            assert_eq!(opened["snapshot"]["calls"], json!([]), "{opened}");

            let with_ana = |call: &Value| call["peerAccountIdHex"] == ana["accountIdHex"];
            if scenario == "call-incoming" {
                let rings = |call: &Value| call["state"]["type"] == "ringing";
                let call = call_that(&mut page, &opened, rings).await;
                assert_eq!(call["direction"], "incoming", "{call}");
                assert_eq!(call["video"], false, "{call}");
                assert!(with_ana(&call), "{call}");
                continue;
            }
            // Ava's app calls, without the page having asked, and Ana takes it.
            let goes_out = |call: &Value| call["state"]["type"] == "offering";
            let call = call_that(&mut page, &opened, goes_out).await;
            assert_eq!(call["direction"], "outgoing", "{call}");
            assert!(with_ana(&call), "{call}");
            let connected = |call: &Value| call["media"] == "connected";
            let call = call_that(&mut page, &opened, connected).await;
            assert_eq!(call["state"]["type"], "connecting", "{call}");
            if scenario == "call-failed" {
                let failed = |call: &Value| call["media"] == "failed";
                call_that(&mut page, &opened, failed).await;
            }
        }
        // One snapshot for the three: the same Ana.
        assert_eq!(anas[0], anas[1]);
        assert_eq!(anas[0], anas[2]);

        let refused = json!({ "scenario": "call-video" }).to_string();
        let refused = request(port, "PUT", "/worlds/a-world-of-no-scenario", &[], &refused).await;
        assert_eq!(refused.status, 422);
        assert_eq!(
            refused.json()["error"],
            "there is no scenario \"call-video\""
        );
    });
}

/// What somebody else of a world does for a test, with the body of the request that asks it.
async fn acts(port: u16, world: &str, name: &str, asked: Value) -> Answer {
    let path = format!("/worlds/{world}/as/{name}");
    request(port, "POST", &path, &[], &asked.to_string()).await
}

/// A test has somebody else of the world do something, by a command of their own app: Ana writes to Ava, in the chat
/// her list has under Ava's name, and Ava's page has the message as from a real peer.
#[test]
fn somebody_else_of_a_world_does_what_a_test_asks_by_a_command_of_their_app() {
    on_the_runtime(async {
        let _turn = default_s_turn().await;
        let port = host().await;
        let id = "a-world-whose-people-act";
        let asked = json!({ "scenario": "default", "slot": 5 }).to_string();
        let made = request(port, "PUT", &format!("/worlds/{id}"), &[], &asked).await;
        assert_eq!(made.status, 201, "{}", String::from_utf8_lossy(&made.body));
        let me = made.json()["me"].clone();

        let mut page = Page::open(port, id).await;
        let account = json!({ "accountRef": me["accountIdHex"] });
        let scope = page.ask("activate_account_scope", account).await["scopeId"].clone();

        // In Ana's own scope, which the request does not name, and in her chat with Ava, which it names by its title.
        let text = json!({ "text": "Are you there?", "tags": [], "clientToken": "a test's" });
        let said = json!({ "command": "send_text_with_client_token", "args": text, "chat": "Ava" });
        let said = acts(port, id, "Ana", said).await;
        assert_eq!(said.status, 200, "{}", String::from_utf8_lossy(&said.body));
        assert!(said.json().get("ok").is_some(), "{}", said.json());

        // Ava's page: her chat with Ana has it as its latest message, a third one unread.
        let query = json!({ "scopeId": scope, "query": { "view": "chats", "filter": [] } });
        let chats = page.ask("chat_list_ids", query).await;
        let mut with_ana = None;
        for chat in chats.as_array().expect("ids") {
            let about = json!({ "scopeId": scope, "groupIdHex": chat });
            let row = page.ask("presented_chat_list_row", about).await;
            if row["presentation"]["title"]["text"] == "Ana" {
                with_ana = Some(chat.clone());
            }
        }
        let about =
            json!({ "scopeId": scope, "groupIdHex": with_ana.expect("Ava's chat with Ana") });
        let heard = async {
            loop {
                let row = page.ask("presented_chat_list_row", about.clone()).await;
                if row["row"]["lastMessage"]["plaintext"] == "Are you there?" {
                    return row;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        };
        let row = tokio::time::timeout(Duration::from_secs(60), heard).await;
        assert_eq!(row.expect("Ana's message arrives")["row"]["unreadCount"], 3);

        // What the command refuses with is the answer, as on a page's socket.
        let nowhere = json!({ "groupIdHex": "00", "text": "x", "tags": [], "clientToken": "t" });
        let refused = json!({ "command": "send_text_with_client_token", "args": nowhere });
        let refused = acts(port, id, "Ana", refused).await;
        assert_eq!(refused.status, 200);
        assert!(refused.json().get("error").is_some(), "{}", refused.json());

        // What is not a command's answer is refused by the dev host, and says why.
        let nobody = acts(port, id, "Zoe", json!({ "command": "app_info" })).await;
        assert_eq!(nobody.status, 404);
        assert_eq!(nobody.json()["error"], "nobody of this world is called Zoe");
        // The page's own person acts through the page.
        assert_eq!(
            acts(port, id, "Ava", json!({ "command": "app_info" }))
                .await
                .status,
            404
        );
        let nothing = acts(port, id, "Ana", json!({ "command": "no_such_command" })).await;
        assert_eq!(nothing.status, 422);
        assert_eq!(nothing.json()["error"], "no command no_such_command");
        // A chat that the person does not have is said so after a while, with those the person has.
        let lost = json!({ "command": "presented_chat_list_row", "chat": "No such chat" });
        let lost = acts(port, id, "Ana", lost).await;
        assert_eq!(lost.status, 422);
        let why = lost.json()["error"].as_str().expect("why").to_owned();
        assert!(
            why.starts_with("Ana has no chat called \"No such chat\"; Ana has: "),
            "{why}"
        );
        assert!(why.contains("Ava") && why.contains("Book club"), "{why}");
        let unnamed = acts(port, id, "Ana", json!({ "args": {} })).await;
        assert_eq!(unnamed.status, 400);
        let elsewhere = request(
            port,
            "POST",
            "/worlds/a-world-that-is-not-there/as/Ana",
            &[],
            "{}",
        )
        .await;
        assert_eq!(elsewhere.status, 404);
    });
}

/// A page that loads again asks for its world again and opens a new socket: it is the same world, and what the page
/// before had open is abandoned, as in the app.
#[test]
fn a_page_that_loads_again_has_its_world_and_none_of_its_subscriptions() {
    on_the_runtime(async {
        let port = host().await;
        let id = "a-world-that-is-loaded-twice";
        assert_eq!(make_world(port, id).await.status, 201);
        let mut first = Page::open(port, id).await;
        let created = first
            .ask("create_identity", json!({ "profile": null }))
            .await;
        let label = created["account"]["label"].clone();
        let opened = first
            .ask("open_account_attention", json!({ "channel": "c1" }))
            .await;
        assert!(opened["subId"].is_string(), "{opened}");

        let again = make_world(port, id).await;
        assert_eq!(again.status, 200, "the world is there already");
        // As another scenario it is not: a page is never shown a world that is not what its address asks for.
        let path = format!("/worlds/{id}");
        let other = request(port, "PUT", &path, &[], r#"{ "scenario": "default" }"#).await;
        assert_eq!(other.status, 409);
        assert_eq!(
            other.json()["error"],
            "this world is of the scenario \"new\""
        );
        let mut second = Page::open(port, id).await;
        let accounts = second.ask("list_accounts", Value::Null).await;
        assert_eq!(accounts["accounts"][0]["label"], label, "{accounts}");
        // The first page's subscription is nobody's: a frame of it says so, or none comes at all, but its id is
        // not open for the page that came.
        let acked = second
            .call("ack_subscription", json!({ "subId": opened["subId"] }))
            .await;
        assert_eq!(acked, Ok(Value::Null));
        let reopened = second
            .ask("open_account_attention", json!({ "channel": "c2" }))
            .await;
        assert_ne!(reopened["subId"], opened["subId"]);
    });
}

/// A page from elsewhere in the developer's browser reaches nothing, nor does a name that only resolves here.
#[test]
fn only_pages_of_this_machine_are_answered() {
    on_the_runtime(async {
        let port = host().await;
        let elsewhere = [("Origin", "https://example.com")];
        let refused = request(port, "GET", "/", &elsewhere, "").await;
        assert_eq!(refused.status, 403);
        assert_eq!(refused.header("access-control-allow-origin"), None);
        let renamed = [("Host", "rebound.example.com")];
        assert_eq!(request(port, "GET", "/", &renamed, "").await.status, 403);
        let looks_local = [("Origin", "http://localhost.example.com")];
        assert_eq!(
            request(port, "GET", "/", &looks_local, "").await.status,
            403
        );

        // Vite's page, on another port of this machine, and a test's fixture, which is no page.
        for origin in ["http://localhost:1420", "http://127.0.0.1:1421"] {
            let answered = request(port, "GET", "/", &[("Origin", origin)], "").await;
            assert_eq!(answered.status, 200);
            assert_eq!(answered.header("access-control-allow-origin"), Some(origin));
            assert_eq!(answered.json()["name"], "pc-devhost");
        }
        assert_eq!(request(port, "GET", "/", &[], "").await.status, 200);
        let by_name = [("Host", "localhost:1234")];
        assert_eq!(request(port, "GET", "/", &by_name, "").await.status, 200);

        // What a browser asks before it sends JSON to another origin.
        let before = [
            ("Origin", "http://localhost:1420"),
            ("Access-Control-Request-Method", "PUT"),
        ];
        let allowed = request(port, "OPTIONS", "/worlds/some-world-or-other", &before, "").await;
        assert_eq!(allowed.status, 204);
        assert!(
            allowed
                .header("access-control-allow-methods")
                .is_some_and(|methods| methods.contains("put")),
            "{}",
            allowed.headers
        );
    });
}

#[test]
fn what_is_not_there_is_refused() {
    on_the_runtime(async {
        let port = host().await;
        let short = request(port, "PUT", "/worlds/short", &[], "{}").await;
        assert_eq!(short.status, 400, "an id that can be guessed");
        let none = "/worlds/no-such-world-anywhere";
        assert_eq!(request(port, "GET", none, &[], "").await.status, 404);
        let picture = format!("{none}/avatar/x");
        assert_eq!(request(port, "GET", &picture, &[], "").await.status, 404);
        assert_eq!(request(port, "DELETE", none, &[], "").await.status, 404);
        assert_eq!(
            request(port, "GET", "/elsewhere", &[], "").await.status,
            404
        );
        let unknown = request(port, "PUT", none, &[], r#"{ "scenario": "atlantis" }"#).await;
        assert_eq!(unknown.status, 422);
        assert_eq!(unknown.json()["error"], "there is no scenario \"atlantis\"");
        // A world that could not be made is not there, and can be asked for again.
        assert_eq!(request(port, "GET", none, &[], "").await.status, 404);
        assert_eq!(request(port, "PUT", none, &[], "no JSON").await.status, 400);
    });
}

/// What a command of the app refuses, and how, the dev host refuses the same way; its pictures answer what the
/// schemes answer; and a world that is ended is gone.
#[test]
fn a_world_answers_as_the_app_does_until_it_is_ended() {
    on_the_runtime(async {
        let port = host().await;
        let id = "a-world-to-refuse-and-to-end";
        assert_eq!(make_world(port, id).await.status, 201);
        let mut page = Page::open(port, id).await;

        let missing = page.call("no_such_command", json!({})).await;
        assert_eq!(missing, Err(json!("Command no_such_command not found")));
        let invalid = page.call("activate_account_scope", json!({})).await;
        let invalid = invalid.expect_err("refused");
        assert!(
            invalid
                .as_str()
                .is_some_and(|text| text.starts_with("invalid args for command")),
            "{invalid}"
        );
        // The command's own refusal is the front end's `OpenError`.
        let nobody = json!({ "accountRef": "nobody" });
        let refused = page.call("activate_account_scope", nobody).await;
        assert!(refused.expect_err("refused")["code"].is_string());

        // A picture nobody has: the scheme's own "not found".
        let avatar = format!("/worlds/{id}/avatar/nobody");
        let from_page = [("Origin", "http://localhost:1420")];
        let answered = request(port, "GET", &avatar, &from_page, "").await;
        assert_eq!(answered.status, pictures::not_found().status().as_u16());
        assert_eq!(
            answered.header("access-control-allow-origin"),
            Some("http://localhost:1420")
        );
        let unknown = format!("/worlds/{id}/films/x");
        assert_eq!(request(port, "GET", &unknown, &[], "").await.status, 404);

        let world = format!("/worlds/{id}");
        assert_eq!(request(port, "DELETE", &world, &[], "").await.status, 204);
        assert_eq!(request(port, "DELETE", &world, &[], "").await.status, 404);
        assert_eq!(request(port, "GET", &avatar, &[], "").await.status, 404);
    });
}

#[test]
fn a_world_is_the_device_its_address_says() {
    on_the_runtime(async {
        let port = host().await;
        let touch_id = json!({ "available": true, "biometry": "touchId" });
        let face_id = json!({ "available": true, "biometry": "faceId" });
        let passcode = json!({ "available": true, "biometry": "none" });
        let nothing = json!({ "available": false, "biometry": "none" });
        let devices = [
            // At first a Mac, as the fake is.
            (json!({}), Value::Null, json!("macos"), touch_id),
            (
                json!({ "computer": "linux" }),
                Value::Null,
                json!("linux"),
                nothing,
            ),
            (
                json!({ "computer": "windows" }),
                Value::Null,
                json!("windows"),
                passcode.clone(),
            ),
            (json!({ "phone": "" }), json!("ios"), Value::Null, face_id),
            (
                json!({ "phone": "android" }),
                json!("android"),
                Value::Null,
                passcode,
            ),
        ];
        for (number, (options, phone, computer, lock)) in devices.into_iter().enumerate() {
            let id = format!("a-world-on-device-{number}");
            let made = make_world_as(port, &id, options.clone()).await;
            assert_eq!(made.status, 201, "{options}");
            let mut page = Page::open(port, &id).await;
            assert_eq!(
                page.ask("phone_system", Value::Null).await,
                phone,
                "{options}"
            );
            assert_eq!(
                page.ask("desktop_system", Value::Null).await,
                computer,
                "{options}"
            );
            assert_eq!(
                page.ask("lock_capability", Value::Null).await,
                lock,
                "{options}"
            );
            // The owner is there and confirms, where the system can ask: there the app lock can be turned on.
            let turned_on = page
                .call("set_app_lock_enabled", json!({ "enabled": true }))
                .await
                .expect("asked");
            assert_eq!(turned_on["enabled"], lock["available"], "{options}");
            // The lock asks the system for the owner, and says what it keeps from sight. A page has no command for
            // either: one that could ask would be one that could leave the asking out.
            for gone in ["authenticate_owner", "set_screen_privacy"] {
                let refused = page.call(gone, json!({ "reason": "x" })).await;
                assert_eq!(refused, Err(json!(format!("Command {gone} not found"))));
            }
            // A computer has its shell: the user's choices can be read. A phone has none, and says so.
            let preferences = page.call("desktop_preferences", Value::Null).await;
            match preferences {
                Ok(read) => {
                    assert!(!computer.is_null(), "{options}");
                    assert_eq!(read["closeToTray"], false, "{read}");
                }
                Err(refused) => {
                    assert!(computer.is_null(), "{options}");
                    assert_eq!(refused["code"], "unsupported", "{refused}");
                }
            }
            // Asked for again as another device, it is not that device.
            let other = make_world_as(port, &id, json!({ "computer": "plan9" })).await;
            assert_eq!(other.status, 422);
            let phone_or_not = if phone.is_null() { "phone" } else { "computer" };
            let other = make_world_as(port, &id, json!({ phone_or_not: "" })).await;
            assert_eq!(other.status, 409, "{options}");
            assert_eq!(make_world_as(port, &id, options).await.status, 200);
        }
    });
}

#[test]
fn a_phone_s_notifications_are_as_its_address_says_and_its_owner_allows_when_asked() {
    on_the_runtime(async {
        let port = host().await;
        let phones = [
            // Nobody was asked yet: the owner allows when they are.
            (json!({ "phone": "" }), "notDetermined", "apns", true),
            (
                json!({ "phone": "android", "notifications": "denied" }),
                "denied",
                "fcm",
                false,
            ),
            (
                json!({ "phone": "", "notifications": "granted" }),
                "granted",
                "apns",
                true,
            ),
        ];
        for (number, (options, at_first, platform, allowed)) in phones.into_iter().enumerate() {
            let id = format!("a-world-on-a-phone-{number}");
            assert_eq!(make_world_as(port, &id, options.clone()).await.status, 201);
            let mut page = Page::open(port, &id).await;
            let permission = page.ask("notification_permission", Value::Null).await;
            assert_eq!(permission, at_first, "{options}");
            // The build has no push, as the fake's has none at first; the permission is the phone's one answer.
            let push = page.ask("push_status", Value::Null).await;
            assert_eq!(push["platform"], platform, "{push}");
            assert_eq!(push["unavailable"], "notConfigured", "{push}");
            assert_eq!(push["permission"], at_first, "{push}");

            // A new account's question: asked once, and its notifications follow the answer.
            let created = page
                .ask("create_identity", json!({ "profile": null }))
                .await;
            let account = json!({ "accountRef": created["account"]["label"] });
            page.ask("ask_to_notify", account.clone()).await;
            let now = if allowed { "granted" } else { "denied" };
            let permission = page.ask("notification_permission", Value::Null).await;
            assert_eq!(permission, now, "{options}");
            let settings = page.ask("notification_settings", account).await;
            assert_eq!(settings["localNotificationsEnabled"], allowed, "{settings}");
        }

        // A computer has nobody to ask, whatever its address says of it.
        let id = "a-world-on-a-computer-that-is-not-asked";
        let options = json!({ "computer": "linux", "notifications": "denied" });
        assert_eq!(make_world_as(port, id, options).await.status, 201);
        let mut page = Page::open(port, id).await;
        let permission = page.ask("notification_permission", Value::Null).await;
        assert_eq!(permission, Value::Null);
        let push = page.ask("push_status", Value::Null).await;
        assert_eq!(push["unavailable"], "unsupported", "{push}");
    });
}

/// A new account of a world's page, as the commands name it.
async fn new_account(page: &mut Page) -> Value {
    let created = page
        .ask("create_identity", json!({ "profile": null }))
        .await;
    json!({ "accountRef": created["account"]["label"] })
}

fn turned_on(account: &Value) -> Value {
    json!({ "accountRef": account["accountRef"], "enabled": true })
}

#[test]
fn a_phone_s_build_with_push_registers_with_the_token_its_system_gives() {
    on_the_runtime(async {
        let port = host().await;
        let phones = [("", "apns"), ("android", "fcm")];
        for (phone, platform) in phones {
            let id = format!("a-world-with-push-on-{platform}");
            let options = json!({ "phone": phone, "pushBuild": "" });
            assert_eq!(make_world_as(port, &id, options).await.status, 201);
            let mut page = Page::open(port, &id).await;
            let push = page.ask("push_status", Value::Null).await;
            assert_eq!(push["platform"], platform, "{push}");
            assert_eq!(push["unavailable"], Value::Null, "{push}");
            assert_eq!(push["tokenReceived"], false, "{push}");

            let account = new_account(&mut page).await;
            assert_eq!(
                page.ask("push_registration", account.clone()).await,
                Value::Null
            );
            // Turning push on asks the owner, who allows, and the system for a token, which it gives.
            let settings = page
                .ask("set_native_push_enabled", turned_on(&account))
                .await;
            assert_eq!(settings["nativePushEnabled"], true, "{settings}");
            page.until(|frame| frame["event"] == "pushStatusChanged")
                .await;
            let push = page.ask("push_status", Value::Null).await;
            assert_eq!(push["permission"], "granted", "{push}");
            assert_eq!(push["tokenReceived"], true, "{push}");
            assert_eq!(push["tokenFailed"], false, "{push}");

            // The registration is for the world's push server, which nobody is, by way of the world's relay.
            let registered = page.ask("sync_push_registration", account.clone()).await;
            assert_eq!(registered["platform"], platform, "{registered}");
            let relay = registered["relayHint"].as_str().expect("a relay");
            assert!(relay.starts_with("ws://127.0.0.1:"), "{relay}");
            let kept = page.ask("push_registration", account).await;
            assert_eq!(kept["tokenFingerprint"], registered["tokenFingerprint"]);
        }
    });
}

#[test]
fn a_phone_s_build_with_push_says_what_its_address_says_it_lacks() {
    on_the_runtime(async {
        let port = host().await;

        // An Android phone without what Firebase needs has no push, and says which it is.
        let lacking = [
            ("no-play", "googlePlayServices"),
            ("no-firebase", "firebase"),
        ];
        for (build, lacks) in lacking {
            let id = format!("a-world-with-push-and-{build}");
            let options = json!({ "phone": "android", "pushBuild": build });
            assert_eq!(make_world_as(port, &id, options).await.status, 201);
            let mut page = Page::open(port, &id).await;
            let push = page.ask("push_status", Value::Null).await;
            assert_eq!(push["unavailable"], lacks, "{push}");
            let account = new_account(&mut page).await;
            let refused = page
                .call("set_native_push_enabled", turned_on(&account))
                .await
                .expect_err("there is no push");
            assert_eq!(refused["code"], "pushUnavailable", "{refused}");
        }

        // FCM answers, so a token that fails is a refusal and push stays off.
        let id = "a-world-with-push-and-a-token-that-fails";
        let options = json!({ "phone": "android", "pushBuild": "token-fails" });
        assert_eq!(make_world_as(port, id, options).await.status, 201);
        let mut page = Page::open(port, id).await;
        let account = new_account(&mut page).await;
        let refused = page
            .call("set_native_push_enabled", turned_on(&account))
            .await
            .expect_err("the token failed");
        assert_eq!(refused["code"], "pushTokenFailed", "{refused}");
        let push = page.ask("push_status", Value::Null).await;
        assert_eq!(push["tokenFailed"], true, "{push}");
        let settings = page.ask("notification_settings", account).await;
        assert_eq!(settings["nativePushEnabled"], false, "{settings}");

        // APNs brings its token when it likes: push is on without one, and nothing is registered yet.
        let id = "a-world-with-push-and-no-token";
        let options = json!({ "phone": "", "pushBuild": "no-token" });
        assert_eq!(make_world_as(port, id, options).await.status, 201);
        let mut page = Page::open(port, id).await;
        let account = new_account(&mut page).await;
        let settings = page
            .ask("set_native_push_enabled", turned_on(&account))
            .await;
        assert_eq!(settings["nativePushEnabled"], true, "{settings}");
        let push = page.ask("push_status", Value::Null).await;
        assert_eq!(push["tokenReceived"], false, "{push}");
        assert_eq!(push["tokenFailed"], false, "{push}");
        assert_eq!(page.ask("push_registration", account).await, Value::Null);

        // A phone whose owner said no has no push to turn on.
        let id = "a-world-with-push-and-an-owner-who-said-no";
        let options = json!({ "phone": "", "pushBuild": "", "notifications": "denied" });
        assert_eq!(make_world_as(port, id, options).await.status, 201);
        let mut page = Page::open(port, id).await;
        let account = new_account(&mut page).await;
        let refused = page
            .call("set_native_push_enabled", turned_on(&account))
            .await
            .expect_err("the owner said no");
        assert_eq!(refused["code"], "permissionDenied", "{refused}");
    });
}

/// What a core of the app would ask the internet for, or public relays (host/reach.rs).
#[test]
fn a_world_s_core_reaches_nothing_beyond_its_machine() {
    on_the_runtime(async {
        let port = host().await;
        let id = "a-world-that-reaches-nothing";
        assert_eq!(make_world(port, id).await.status, 201);
        let mut page = Page::open(port, id).await;

        // Who a Nostr address names is asked of its domain, and no domain is found. The world's own is the exception:
        // the dev host answers for it, and it names nobody a profile on the world's relay does not.
        let text = json!({ "text": "someone@peoples.example" });
        let who = page.ask("resolve_recipient", text).await;
        assert_eq!(who["type"], "failed", "{who}");
        let text = json!({ "text": "someone@example.com" });
        let who = page.ask("resolve_recipient", text).await;
        assert_eq!(who["type"], "noProfile", "{who}");

        // A link's preview is read from its page: with a network this one has a title.
        let on = page
            .ask("set_link_previews_enabled", json!({ "enabled": true }))
            .await;
        assert_eq!(on["enabled"], true, "{on}");
        let links = json!({ "links": ["https://example.com/"] });
        let preview = page.ask("link_preview", links).await;
        assert_eq!(preview["type"], "failed", "{preview}");

        // A remote signer is offered the world's relay to answer on, and no public one.
        let method = json!({ "method": { "type": "connectionCode" } });
        let pairing = page.ask("start_remote_signer_pairing", method).await;
        let approved = json!({
            "pairingId": pairing["pairingId"],
            "permissions": pairing["permissions"],
        });
        page.ask("approve_remote_signer_pairing", approved).await;
        let asked = json!({ "pairingId": pairing["pairingId"] });
        let offer = page.ask("remote_signer_pairing_offer", asked).await;
        let offer = offer.as_str().expect("a connection code");
        let relays: Vec<&str> = offer.matches("relay=").collect();
        assert_eq!(relays.len(), 1, "one relay");
        assert!(offer.contains("relay=ws%3A%2F%2F127.0.0.1%3A"), "its relay");
    });
}

/// The updater's status once it is none of `not`, which the automatic check at launch passes through.
async fn update_status_past(page: &mut Page, not: &[&str]) -> Value {
    let settled = async {
        loop {
            let status = page.ask("update_status", Value::Null).await;
            let phase = status["phase"]["type"].as_str().expect("a phase");
            if !not.contains(&phase) {
                return status;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(30), settled)
        .await
        .expect("the updater in time")
}

#[test]
fn a_computer_s_updater_finds_and_downloads_what_its_address_says() {
    on_the_runtime(async {
        let port = host().await;

        // Nothing newer, unless the address says so.
        let id = "a-world-with-nothing-newer";
        assert_eq!(make_world(port, id).await.status, 201);
        let mut page = Page::open(port, id).await;
        let status = page.ask("check_for_update", Value::Null).await;
        assert_eq!(status["phase"]["type"], "idle", "{status}");
        assert!(status["lastCheckedAt"].is_number(), "{status}");

        // A newer version is found by the check at launch, and again when the user asks.
        let id = "a-world-with-an-update";
        let options = json!({ "update": "0.2.0" });
        assert_eq!(make_world_as(port, id, options).await.status, 201);
        let mut page = Page::open(port, id).await;
        let found = update_status_past(&mut page, &["idle", "checking"]).await;
        assert_eq!(found["phase"]["type"], "available", "{found}");
        assert_eq!(found["phase"]["version"], "0.2.0", "{found}");
        let again = page.ask("check_for_update", Value::Null).await;
        assert_eq!(again["phase"], found["phase"], "{again}");

        // It is downloaded when the user asks, and the page hears how far it is.
        let started = page.ask("download_update", Value::Null).await;
        assert_eq!(started["phase"]["type"], "downloading", "{started}");
        let phase_is = |frame: &Value, phase: &str| {
            frame["event"] == "updateStatusChanged"
                && frame["payload"]["status"]["phase"]["type"] == phase
        };
        let partly = page
            .until(|frame| {
                phase_is(frame, "downloading")
                    && frame["payload"]["status"]["phase"]["downloaded"] != 0
            })
            .await;
        let phase = &partly["payload"]["status"]["phase"];
        assert_eq!(phase["total"], 48_000_000, "{partly}");
        let ready = page.until(|frame| phase_is(frame, "ready")).await;
        assert_eq!(ready["payload"]["status"]["phase"]["version"], "0.2.0");
        // "Restart now" ends the app. A world has none to start again: its page stays where it is.
        let after = page.ask("restart_to_update", Value::Null).await;
        assert_eq!(after["phase"]["type"], "ready", "{after}");

        // A check that fails is the first alone: the user's own finds nothing newer.
        let id = "a-world-whose-first-check-fails";
        let options = json!({ "computer": "windows", "update": "fail" });
        assert_eq!(make_world_as(port, id, options).await.status, 201);
        let mut page = Page::open(port, id).await;
        let failed = update_status_past(&mut page, &["idle", "checking"]).await;
        assert_eq!(failed["phase"]["type"], "failed", "{failed}");
        assert_eq!(failed["phase"]["stage"], "check", "{failed}");
        let again = page.ask("check_for_update", Value::Null).await;
        assert_eq!(again["phase"]["type"], "idle", "{again}");
    });
}

#[test]
fn a_build_without_the_updater_says_why_and_a_phone_never_has_one() {
    on_the_runtime(async {
        let port = host().await;
        let builds = [
            (
                json!({ "computer": "linux", "updater": "packageManaged" }),
                "packageManaged",
            ),
            (json!({ "updater": "noKey" }), "noKey"),
            // Its store updates it, whatever its address says.
            (json!({ "phone": "", "update": "0.2.0" }), "notInBuild"),
        ];
        for (number, (options, reason)) in builds.into_iter().enumerate() {
            let id = format!("a-world-without-an-updater-{number}");
            assert_eq!(make_world_as(port, &id, options).await.status, 201);
            let mut page = Page::open(port, &id).await;
            let status = page.ask("check_for_update", Value::Null).await;
            assert_eq!(status["phase"]["type"], "off", "{status}");
            assert_eq!(status["phase"]["reason"], reason, "{status}");
            let refused = page
                .call("download_update", Value::Null)
                .await
                .expect_err("there is no updater");
            assert_eq!(refused["code"], "off", "{refused}");
        }
    });
}

#[test]
fn a_page_takes_the_link_its_app_was_opened_with_once() {
    on_the_runtime(async {
        let port = host().await;
        let npub = "npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg";
        let token = "AAAAAAAAAAAAAAAAAAAAAA";
        let link = &format!("https://on.peoples.chat/{npub}#{token}");
        for (number, device) in ["computer", "phone"].into_iter().enumerate() {
            let id = format!("a-world-opened-with-a-link-{number}");
            let options = json!({ device: "", "link": link });
            assert_eq!(make_world_as(port, &id, options).await.status, 201);
            let mut page = Page::open(port, &id).await;
            let taken = page.ask("take_opened_link", Value::Null).await;
            assert_eq!(taken, link.as_str());
            // The core says what it names: the page reads no link.
            let named = page.ask("resolve_link", json!({ "text": taken })).await;
            let invite = json!({ "type": "invite", "npub": npub, "token": token });
            assert_eq!(named, invite);
            // Also for a page that is loaded again: the system gave the link once.
            let mut again = Page::open(port, &id).await;
            let taken = again.ask("take_opened_link", Value::Null).await;
            assert_eq!(taken, Value::Null);
        }
        let id = "a-world-opened-without-a-link";
        assert_eq!(make_world(port, id).await.status, 201);
        let mut page = Page::open(port, id).await;
        let taken = page.ask("take_opened_link", Value::Null).await;
        assert_eq!(taken, Value::Null);
    });
}

/// A link has a page to be previewed from when it is one of the dev host's own, and previews are on when the page's
/// address says so. No page is fetched from anywhere.
#[test]
fn a_world_previews_the_pages_the_dev_host_has_when_its_address_turns_previews_on() {
    on_the_runtime(async {
        let port = host().await;
        let bread = json!({ "links": ["https://example.com/recipes/bread"] });

        // Off, as on a new install.
        let off = "a-world-without-previews";
        assert_eq!(make_world(port, off).await.status, 201);
        let mut page = Page::open(port, off).await;
        let preview = page.ask("link_preview", bread.clone()).await;
        assert_eq!(preview["type"], "off", "{preview}");

        let on = "a-world-with-its-previews";
        let made = make_world_as(port, on, json!({ "previews": "" })).await;
        assert_eq!(made.status, 201);
        let mut page = Page::open(port, on).await;
        let preview = page.ask("link_preview", bread).await;
        assert_eq!(preview["type"], "loaded", "{preview}");
        assert_eq!(preview["preview"]["title"], "A simple loaf for beginners");
        assert_eq!(preview["preview"]["imageUrl"], Value::Null);
        let quiet = json!({ "links": ["https://news.example.com/2026/03/the-quiet-web"] });
        let preview = page.ask("link_preview", quiet).await;
        let card = &preview["preview"];
        assert_eq!(card["host"], "news.example.com", "{preview}");
        assert!(
            card["summary"]
                .as_str()
                .is_some_and(|text| text.starts_with("Group chats"))
        );
        assert_eq!(card["imageUrl"], "https://pictures.example/quiet-web.jpg");

        // The card's picture is the dev host's too, by the scheme the page gets its pictures by; one does not load.
        let at = |name: &str| {
            format!("/worlds/{on}/avatar/welcome/picture/https://pictures.example/{name}")
        };
        let picture = request(port, "GET", &at("quiet-web.jpg"), &[], "").await;
        assert_eq!(picture.status, 200);
        assert_eq!(picture.header("content-type"), Some("image/png"));
        assert_eq!(
            request(port, "GET", &at("fail.jpg"), &[], "").await.status,
            404
        );

        // Any other page is not there, as without a network.
        let other = json!({ "links": ["https://example.com/"] });
        let preview = page.ask("link_preview", other).await;
        assert_eq!(preview["type"], "failed", "{preview}");
    });
}

/// Somebody declined the diagnostics question on a world's device, as on the fake's, unless the page's address says
/// that nobody answered it, as on a new install.
#[test]
fn a_world_s_device_answered_the_diagnostics_question_unless_its_address_says_nobody_did() {
    on_the_runtime(async {
        let port = host().await;
        let answered = "a-world-that-was-asked";
        assert_eq!(make_world(port, answered).await.status, 201);
        let mut page = Page::open(port, answered).await;
        let settings = page.ask("usage_diagnostics_settings", json!({})).await;
        assert_eq!(settings["decision"], "declined", "{settings}");

        let new = "a-world-nobody-asked";
        let made = make_world_as(port, new, json!({ "diagnostics": "ask" })).await;
        assert_eq!(made.status, 201);
        let mut page = Page::open(port, new).await;
        let settings = page.ask("usage_diagnostics_settings", json!({})).await;
        assert_eq!(settings["decision"], "acceptanceRequired", "{settings}");
    });
}

#[test]
fn a_world_offers_calls_unless_its_address_says_its_build_has_no_engine() {
    on_the_runtime(async {
        let port = host().await;
        let builds = [
            (json!({}), true),
            (json!({ "phone": "android" }), true),
            (json!({ "calls": "none" }), false),
            (json!({ "phone": "", "calls": "none" }), false),
        ];
        for (number, (options, offered)) in builds.into_iter().enumerate() {
            let id = format!("a-world-with-or-without-calls-{number}");
            assert_eq!(make_world_as(port, &id, options.clone()).await.status, 201);
            let mut page = Page::open(port, &id).await;
            let available = page.ask("calls_available", Value::Null).await;
            assert_eq!(available, offered, "{options}");
        }
    });
}

#[test]
fn an_option_the_dev_host_does_not_have_makes_no_world() {
    on_the_runtime(async {
        let port = host().await;
        let id = "a-world-that-is-not-made";
        let refused = make_world_as(port, id, json!({ "phone": "", "wall": "" })).await;
        assert_eq!(refused.status, 422);
        assert_eq!(
            refused.json()["error"],
            "the dev host has no option \"wall\""
        );
        let path = format!("/worlds/{id}");
        assert_eq!(request(port, "DELETE", &path, &[], "").await.status, 404);
    });
}

/// A page's person signs up under that name and is ready for others to start a chat with. The profile ID, and the
/// scope the page then acts in.
async fn signed_up(page: &mut Page, name: &str) -> (String, Value) {
    let profile = json!({ "name": name, "displayName": name });
    let created = page
        .ask("create_identity", json!({ "profile": profile }))
        .await;
    let account = json!({ "accountRef": created["account"]["label"] });
    let published = async {
        while page.ask("account_setup_readiness", account.clone()).await != "networkReady" {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(60), published)
        .await
        .unwrap_or_else(|_| panic!("{name}'s account is published in time"));
    let scope = page.ask("activate_account_scope", account).await;
    let npub = created["account"]["npub"].as_str().expect("a profile ID");
    (npub.to_owned(), scope["scopeId"].clone())
}

/// What the end-to-end scenarios are made of (docs/e2e.md): a dev host for each person, with its world on the tests'
/// relay and not on one of its own. Each world is one person alone, and the two reach each other over that relay.
#[test]
fn two_dev_hosts_on_the_tests_relay_have_a_person_each_who_reach_each_other() {
    on_the_runtime(async {
        let relay = TestRelay::start().await;
        let id = "a-world-on-the-tests-relay";
        let mut pages = Vec::new();
        for _ in 0..2 {
            let port = host_on(Some(relay.url())).await;
            let asked = r#"{ "scenario": "alone" }"#;
            let made = request(port, "PUT", &format!("/worlds/{id}"), &[], asked).await;
            assert_eq!(made.status, 201, "{}", String::from_utf8_lossy(&made.body));
            assert_eq!(made.json()["people"], json!([]));
            assert_eq!(made.json()["me"]["npub"], Value::Null);
            pages.push(Page::open(port, id).await);
        }
        let (mut bob, mut alice) = (pages.pop().expect("two"), pages.pop().expect("two"));
        let (_, alices) = signed_up(&mut alice, "Alice").await;
        let (bob_s_id, bobs) = signed_up(&mut bob, "Bob").await;

        // Alice finds Bob's key package on the relay, though Bob is another dev host's.
        let start =
            json!({ "scopeId": alices, "memberRef": bob_s_id, "disappearingMessageSecs": 0 });
        let chat = alice.ask("start_direct_conversation", start).await;
        let hello = json!({
            "scopeId": alices,
            "groupIdHex": chat,
            "text": "Hello from another dev host",
            "tags": [],
            "clientToken": "first",
        });
        alice.ask("send_text_with_client_token", hello).await;

        // Bob's app has the invitation and, once he accepted, what Alice wrote.
        let in_chat = json!({ "scopeId": bobs, "groupIdHex": chat });
        let heard = async {
            let mut accepted = false;
            loop {
                if !accepted {
                    let accept = bob.call("accept_group_invite", in_chat.clone()).await;
                    accepted = accept.is_ok();
                }
                let row = bob.call("presented_chat_list_row", in_chat.clone()).await;
                let text = row.map(|row| row["row"]["lastMessage"]["plaintext"].clone());
                if text.is_ok_and(|text| text == "Hello from another dev host") {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(60), heard)
            .await
            .expect("Alice's message reaches Bob");
    });
}

/// The other scenarios put people on a relay of the world's own, and a snapshot keeps what that relay stored: a dev
/// host on the tests' relay makes neither.
#[test]
fn a_dev_host_on_the_tests_relay_makes_only_a_person_alone_and_from_no_snapshot() {
    on_the_runtime(async {
        let relay = TestRelay::start().await;
        let port = host_on(Some(relay.url())).await;
        let path = "/worlds/a-world-that-is-not-made";
        let refused = request(port, "PUT", path, &[], r#"{ "scenario": "new" }"#).await;
        assert_eq!(refused.status, 422);
        assert_eq!(
            refused.json()["error"],
            "a dev host on the tests' relay makes the scenario \"alone\" only, not \"new\""
        );
        let asked = r#"{ "scenario": "alone", "slot": 1 }"#;
        let refused = request(port, "PUT", path, &[], asked).await;
        assert_eq!(refused.status, 422);
        assert_eq!(
            refused.json()["error"],
            "a dev host on the tests' relay has no snapshots"
        );
        assert_eq!(request(port, "DELETE", path, &[], "").await.status, 404);
    });
}

/// Nothing a world does is published: a relay elsewhere is refused before anything listens for a page.
#[test]
fn a_relay_that_is_not_on_this_machine_is_refused() {
    on_the_runtime(async {
        for relay in [
            "wss://relay.example",
            "ws://relay.example:7777",
            "ws://127.0.0.1.example:7777",
            "127.0.0.1:7777",
        ] {
            let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("listen");
            let refused = serve_on(listener, std::future::pending(), Some(relay.to_owned())).await;
            let refused = refused.expect_err("refused");
            assert_eq!(refused.kind(), io::ErrorKind::InvalidInput, "{relay}");
            assert_eq!(
                refused.to_string(),
                format!("the dev host uses a relay on this machine only, not {relay}")
            );
        }
    });
}

/// A person alone is a scenario of any dev host: there the world has a relay of its own, with nobody else on it.
#[test]
fn a_person_alone_is_a_new_install_with_nobody_else() {
    on_the_runtime(async {
        let port = host().await;
        let id = "a-world-of-one-person";
        let asked = r#"{ "scenario": "alone" }"#;
        let made = request(port, "PUT", &format!("/worlds/{id}"), &[], asked).await;
        assert_eq!(made.status, 201, "{}", String::from_utf8_lossy(&made.body));
        assert_eq!(made.json()["people"], json!([]));
        let mut page = Page::open(port, id).await;
        let accounts = page.ask("list_accounts", Value::Null).await;
        assert_eq!(accounts["accounts"], json!([]), "{accounts}");
    });
}

#[test]
fn a_name_is_this_machines_with_any_port_and_nothing_else() {
    for name in [
        "localhost",
        "localhost:1420",
        "127.0.0.1:9",
        "[::1]:80",
        "[::1]",
    ] {
        assert!(is_this_machine(name), "{name}");
    }
    for name in [
        "",
        "localhost.example.com",
        "example.com",
        "127.0.0.1.example.com:80",
        "localhost:80@example.com",
        "10.0.0.1",
        "localhost:port",
    ] {
        assert!(!is_this_machine(name), "{name}");
    }
}
