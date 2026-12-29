// SPDX-License-Identifier: AGPL-3.0-only
//! Spike S2 of docs/core-split/README.md: how long a world of the dev host takes to start from a snapshot, and how
//! much memory it holds. A world here is what dev-host.md says: one person's core, another person's core, and their
//! relay in memory. The snapshot is the two data folders, their secrets and the relay's events, after the two made a
//! chat and wrote in it.
//!
//! `cargo run --manifest-path src-tauri/Cargo.toml -p pc-devhost --example world_timing [--release]`. It prints what
//! it measured. `WORLDS`, `MESSAGES` and `SIDE_BY_SIDE` change the counts; `SQLITE_MEMSTATUS=off` turns off SQLite's
//! count of its memory, whose lock is what worlds that start at the same time wait for. `ONLY_SIDE_BY_SIDE` skips
//! the worlds one at a time. tests/world_timing.rs and tests/world_timing_quiet_sqlite.rs run the same on a CI runner.

/// Prints, also from a test that passes: the test harness keeps what `println!` says, and shows it only of a test that
/// fails. A write to the standard output itself is not kept.
macro_rules! say {
    ($($text:tt)*) => {{
        use std::io::Write as _;
        let _ = writeln!(std::io::stdout(), $($text)*);
    }};
}

use std::{
    path::Path,
    sync::Arc,
    time::{Duration, Instant},
};

use pc_devhost::{Outbox, call};
use pc_domain::{Core, api::app::AppInfo, ports::CoreEvent};
use pc_marmot::{
    executor,
    runtime::{
        AppRuntime, MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
};
use pc_testkit::two_clients::{Client, RelayEvent, TestRelay, wait_until};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::sync::mpsc;

/// One person of a scenario, frozen.
struct Frozen {
    folder: TempDir,
    secrets: MemorySecretStore,
    account: String,
}

/// A scenario, built once: every world of it starts from a copy.
struct Snapshot {
    /// The relay's port. The data folders name it (the accounts' relay lists, the chat's relays), so a world's relay
    /// has to listen on the same one.
    port: u16,
    events: Vec<RelayEvent>,
    alice: Frozen,
    bob: Frozen,
    group_hex: String,
}

struct Person {
    core: Core,
    owner: AppRuntime,
    _folder: TempDir,
}

struct World {
    alice: Person,
    bob: Person,
    _relay: TestRelay,
}

/// What starting one world took, by step.
#[derive(Clone, Copy, Default)]
struct Took {
    relay: Duration,
    copies: Duration,
    runtimes: Duration,
    first_screen: Duration,
    ready: Duration,
}

fn env(name: &str, default: usize) -> usize {
    std::env::var(name)
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(default)
}

fn copy_folder(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).expect("make a folder");
    for entry in std::fs::read_dir(from).expect("read a folder") {
        let entry = entry.expect("an entry");
        let target = to.join(entry.file_name());
        if entry.file_type().expect("its type").is_dir() {
            copy_folder(&entry.path(), &target);
        } else {
            std::fs::copy(entry.path(), target).expect("copy a file");
        }
    }
}

fn folder_bytes(folder: &Path) -> u64 {
    let mut bytes = 0;
    for entry in std::fs::read_dir(folder).expect("read a folder") {
        let entry = entry.expect("an entry");
        let about = entry.metadata().expect("its size");
        bytes += if about.is_dir() {
            folder_bytes(&entry.path())
        } else {
            about.len()
        };
    }
    bytes
}

/// The memory this process holds now, in MiB, as `ps` says.
fn resident_mib() -> f64 {
    let pid = std::process::id().to_string();
    let answer = std::process::Command::new("ps")
        .args(["-o", "rss=", "-p", &pid])
        .output()
        .expect("ask ps");
    let kib: f64 = String::from_utf8_lossy(&answer.stdout)
        .trim()
        .parse()
        .expect("a number of KiB");
    kib / 1024.0
}

/// Waits until nothing listens on the port any more: a relay that was dropped lets go of it a moment later.
async fn port_is_free(port: u16) {
    while std::net::TcpListener::bind(("127.0.0.1", port)).is_err() {
        tokio::time::sleep(Duration::from_millis(2)).await;
    }
}

async fn build(port: u16, messages: usize) -> Snapshot {
    let relay = TestRelay::start_on(port).await;
    let port = relay
        .url()
        .rsplit(':')
        .next()
        .and_then(|port| port.parse().ok())
        .expect("the relay's port");
    let alice = Client::with_account(&relay).await;
    let bob = Client::with_account(&relay).await;
    let group = alice.create_group("Friends", &[&bob]).await;
    bob.accept_invite(&group).await;
    // A few more rows for the list, which need nobody else.
    for name in ["Notes", "Shopping", "Trip", "Books", "Garden"] {
        alice.create_group(name, &[]).await;
    }
    for number in 0..messages {
        let writer = if number % 2 == 0 { &alice } else { &bob };
        writer.send(&group, &format!("Message {number}")).await;
    }
    wait_until("every message arrived", || {
        alice.messages(&group).len() >= messages && bob.messages(&group).len() >= messages
    })
    .await;
    let events = relay.events().await;
    alice.owner().shut_down().await;
    bob.owner().shut_down().await;
    let freeze = |client: &Client| {
        let folder = tempfile::tempdir().expect("temporary directory");
        copy_folder(client.app_data(), folder.path());
        Frozen {
            folder,
            secrets: client.secrets(),
            account: client.account().to_owned(),
        }
    };
    let snapshot = Snapshot {
        port,
        events,
        alice: freeze(&alice),
        bob: freeze(&bob),
        group_hex: hex::encode(group.as_slice()),
    };
    drop((alice, bob, relay));
    port_is_free(port).await;
    snapshot
}

fn about() -> AppInfo {
    AppInfo {
        version: "0.0.0".to_owned(),
        mdk_version: "0.0.0".to_owned(),
        mdk_commit: "spike".to_owned(),
    }
}

async fn person(frozen: &Frozen, relay: &str) -> (Person, Duration, Duration) {
    let started = Instant::now();
    let folder = tempfile::tempdir().expect("temporary directory");
    let (from, to) = (frozen.folder.path().to_owned(), folder.path().to_owned());
    tokio::task::spawn_blocking(move || copy_folder(&from, &to))
        .await
        .expect("copy");
    let copied = started.elapsed();
    let config = testing::config(vec![relay.to_owned()], frozen.secrets.copy());
    let owner = RuntimeOwner::new(MarmotHost::new(Some(folder.path().to_owned()), config));
    owner.start().await.expect("start the runtime");
    let core = Core::builder(owner.clone(), about(), Arc::new(|_: CoreEvent| {})).build();
    core.start();
    let person = Person {
        core,
        owner,
        _folder: folder,
    };
    (person, copied, started.elapsed() - copied)
}

fn nobody() -> Outbox {
    Outbox::new(|_| false)
}

async fn ask(core: &Core, name: &str, arguments: Value, outbox: &Outbox) -> Value {
    call(core, name, arguments, outbox)
        .expect("a command of that name")
        .await
        .unwrap_or_else(|refused| panic!("{name}: {refused}"))
}

/// A world is ready when the page could show its first screen: the account is active and the chat list answered.
async fn start(snapshot: Arc<Snapshot>) -> (World, Took, Value) {
    let started = Instant::now();
    let relay = TestRelay::start_with(snapshot.port, &snapshot.events).await;
    let relay_took = started.elapsed();
    let ((alice, copy_a, run_a), (bob, copy_b, run_b)) = tokio::join!(
        person(&snapshot.alice, relay.url()),
        person(&snapshot.bob, relay.url())
    );
    let before_screen = started.elapsed();
    let account = json!({ "accountRef": snapshot.alice.account });
    let scope = ask(&alice.core, "activate_account_scope", account, &nobody()).await;
    let list = json!({
        "scopeId": scope["scopeId"],
        "query": { "view": "chats", "filter": [] },
        "initialRows": 30,
    });
    let opened = ask(&alice.core, "open_chat_list_window", list, &nobody()).await;
    let rows = opened["snapshot"]["order"].as_array().map_or(0, Vec::len);
    assert_eq!(rows, 6, "the list of the snapshot: {opened}");
    let ready = started.elapsed();
    let took = Took {
        relay: relay_took,
        copies: copy_a.max(copy_b),
        runtimes: run_a.max(run_b),
        first_screen: ready - before_screen,
        ready,
    };
    let world = World {
        alice,
        bob,
        _relay: relay,
    };
    (world, took, scope["scopeId"].clone())
}

/// The copy is alive: what the other person writes now arrives. How long that took.
async fn a_message_crosses(world: &World, snapshot: &Snapshot, alice_scope: &Value) -> Duration {
    let started = Instant::now();
    let (sent, mut received) = mpsc::unbounded_channel();
    let outbox = Outbox::new(move |message| sent.send(message).is_ok());
    let open = json!({
        "scopeId": alice_scope,
        "groupIdHex": snapshot.group_hex,
        "target": { "type": "latest" },
        "initialRows": null,
        "timeoutMs": 0,
    });
    let opened = ask(&world.alice.core, "open_conversation_window", open, &outbox).await;
    let handled = json!({ "subId": opened["subId"] });
    let account = json!({ "accountRef": snapshot.bob.account });
    let scope = ask(
        &world.bob.core,
        "activate_account_scope",
        account,
        &nobody(),
    )
    .await;
    let send = json!({
        "scopeId": scope["scopeId"],
        "groupIdHex": snapshot.group_hex,
        "text": "Written in this world",
        "tags": [],
        "clientToken": "spike",
    });
    ask(
        &world.bob.core,
        "send_text_with_client_token",
        send,
        &nobody(),
    )
    .await;
    let arrived = async {
        while let Some(message) = received.recv().await {
            if message.to_string().contains("Written in this world") {
                return;
            }
            // As the page does: the next update comes when this one was handled.
            let core = &world.alice.core;
            ask(core, "ack_subscription", handled.clone(), &nobody()).await;
        }
        panic!("the window closed");
    };
    tokio::time::timeout(Duration::from_secs(30), arrived)
        .await
        .expect("the message arrives");
    started.elapsed()
}

async fn end(world: World, port: u16) {
    world.alice.owner.shut_down().await;
    world.bob.owner.shut_down().await;
    drop(world);
    port_is_free(port).await;
}

fn ms(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.0
}

/// The value below which `share` of them are.
fn percentile(sorted: &[f64], share: f64) -> f64 {
    let last = sorted.len() - 1;
    sorted[((last as f64) * share).ceil() as usize]
}

fn line(name: &str, mut values: Vec<f64>) {
    values.sort_by(f64::total_cmp);
    say!(
        "{name:<28} median {:>7.1} ms   p95 {:>7.1} ms   max {:>7.1} ms   (n = {})",
        percentile(&values, 0.5),
        percentile(&values, 0.95),
        values[values.len() - 1],
        values.len()
    );
}

fn report(title: &str, took: &[Took]) {
    say!("\n{title}");
    let of = |pick: fn(&Took) -> Duration| took.iter().map(|one| ms(pick(one))).collect::<Vec<_>>();
    line("  the relay with its events", of(|one| one.relay));
    line("  the two folders copied", of(|one| one.copies));
    line("  the two runtimes started", of(|one| one.runtimes));
    line("  scope and chat list", of(|one| one.first_screen));
    line("  ready, in all", of(|one| one.ready));
}

async fn measure(worlds: usize, messages: usize, side_by_side: usize) {
    say!(
        "A world: two cores and a relay. The scenario: a chat of two with {messages} messages, five more chats.\n\
         Built {}.",
        if cfg!(debug_assertions) {
            "without optimization"
        } else {
            "with optimization (--release)"
        }
    );

    // One snapshot for each world that runs at the same time: a world's relay listens on the port its snapshot
    // names, so two worlds of one snapshot cannot run side by side.
    let building = Instant::now();
    let mut snapshots = vec![Arc::new(build(0, messages).await)];
    say!(
        "A snapshot built in {:.1} s",
        building.elapsed().as_secs_f64()
    );
    let building = Instant::now();
    let more = (1..side_by_side).map(|_| build(0, messages));
    snapshots.extend(futures_join(more).await.into_iter().map(Arc::new));
    say!(
        "{} more built at the same time in {:.1} s",
        side_by_side - 1,
        building.elapsed().as_secs_f64()
    );
    let first = snapshots[0].clone();
    say!(
        "A snapshot: {} events on the relay, {:.1} MiB and {:.1} MiB of data folders",
        first.events.len(),
        folder_bytes(first.alice.folder.path()) as f64 / 1_048_576.0,
        folder_bytes(first.bob.folder.path()) as f64 / 1_048_576.0,
    );

    // One world at a time.
    let mut took = Vec::new();
    let mut crossing = Vec::new();
    let alone = if std::env::var_os("ONLY_SIDE_BY_SIDE").is_some() {
        1
    } else {
        worlds
    };
    for _ in 0..alone {
        let (world, one, scope) = start(first.clone()).await;
        took.push(one);
        crossing.push(ms(a_message_crosses(&world, &first, &scope).await));
        end(world, first.port).await;
    }
    report("One world at a time", &took);
    line("  then a message crosses", crossing);

    // As many at a time as there are snapshots.
    let resting = resident_mib();
    let mut took = Vec::new();
    let mut held = Vec::new();
    for round in 0..(worlds / side_by_side).max(1) {
        let started = snapshots.iter().cloned().map(start);
        let running: Vec<_> = futures_join(started).await;
        if round == 0 {
            held.push(resident_mib() - resting);
        }
        for ((world, one, _), snapshot) in running.into_iter().zip(&snapshots) {
            took.push(one);
            end(world, snapshot.port).await;
        }
    }
    report(
        &format!("{side_by_side} worlds started at the same time"),
        &took,
    );
    say!(
        "\nMemory: {resting:.0} MiB before, {:.0} MiB more with {side_by_side} worlds open: {:.0} MiB a world",
        held[0],
        held[0] / side_by_side as f64
    );
}

/// All of them at once, on the runtime's threads.
async fn futures_join<F>(futures: impl Iterator<Item = F>) -> Vec<F::Output>
where
    F: std::future::Future + Send + 'static,
    F::Output: Send + 'static,
{
    let tasks: Vec<_> = futures.map(tokio::spawn).collect();
    let mut answers = Vec::new();
    for task in tasks {
        answers.push(task.await.expect("a world starts"));
    }
    answers
}

// SQLite's own, which MDK links (SQLCipher through libsqlite3-sys).
unsafe extern "C" {
    fn sqlite3_config(option: std::ffi::c_int, ...) -> std::ffi::c_int;
}

/// `SQLITE_CONFIG_MEMSTATUS`.
const MEMORY_STATISTICS: std::ffi::c_int = 9;

/// SQLite counts the memory it holds, and for that every allocation of every connection in the process takes one
/// lock. Worlds that start at the same time wait for each other there. `SQLITE_MEMSTATUS=off` turns the counting off,
/// which has to be asked before SQLite is first used.
fn sqlite_without_memory_statistics() {
    // SAFETY: before anything opened a database, as SQLite asks; the option takes one int.
    let answer = unsafe { sqlite3_config(MEMORY_STATISTICS, 0) };
    assert_eq!(answer, 0, "SQLite refused the option");
    say!("SQLite does not count its memory.");
}

/// Measures and prints. `count_memory` is SQLite as MDK leaves it.
pub fn run(worlds: usize, messages: usize, side_by_side: usize, count_memory: bool) {
    if !count_memory {
        sqlite_without_memory_statistics();
    }
    // MDK's futures need more stack than Tokio gives a thread (pc-marmot's executor.rs).
    let runtime = executor::with_stack_size(executor::STACK_SIZE).expect("a Tokio runtime");
    executor::set(runtime.handle().clone());
    runtime.block_on(measure(worlds, messages, side_by_side));
}

fn main() {
    let count_memory = std::env::var("SQLITE_MEMSTATUS").as_deref() != Ok("off");
    run(
        env("WORLDS", 30),
        env("MESSAGES", 200),
        env("SIDE_BY_SIDE", 4),
        count_memory,
    );
}
