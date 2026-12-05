// SPDX-License-Identifier: AGPL-3.0-only
//! The tests' relay, for trying the app without public ones (docs/development.md) and for the end-to-end tests
//! (docs/e2e.md). It keeps everything in memory and forgets it when it ends. The argument is the port, 7777 without one,
//! a free one with 0. It ends with the program that started it.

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
    #[cfg(unix)]
    {
        use std::os::unix::process::parent_id;
        let parent = parent_id();
        while parent_id() == parent {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
    }
    #[cfg(not(unix))]
    std::future::pending::<()>().await;
}
