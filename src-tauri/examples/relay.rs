// SPDX-License-Identifier: AGPL-3.0-only
//! The tests' relay, for trying the app without public ones: see docs/development.md. It keeps everything in memory and
//! forgets it when it ends. The argument is the port, 7777 without one.

#[allow(dead_code)] // It uses only part of it.
#[path = "../tests/support/relay.rs"]
mod relay;

#[tokio::main]
async fn main() {
    let port = std::env::args()
        .nth(1)
        .map_or(7777, |port| port.parse().expect("a port"));
    let relay = relay::TestRelay::start_on(port).await;
    println!("PEOPLES_CHAT_RELAY={}", relay.url());
    std::future::pending::<()>().await;
}
