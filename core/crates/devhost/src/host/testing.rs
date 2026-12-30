// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no dev host.
//! What the tests of the dev host share.

use std::sync::OnceLock;

use serde_json::Value;
use tokio::{
    io::{AsyncReadExt as _, AsyncWriteExt as _},
    net::TcpStream,
};

/// One runtime for every test of this process: the cores' tasks start on the runtime that was named first
/// (pc-marmot's executor.rs), so it has to outlive each test.
///
/// It stays when the last test's process leaves. So a test ends its worlds before it ends: a core that still read its
/// database then has crashed the process, since SQLCipher frees what it has when a process leaves.
pub(crate) fn runtime() -> &'static tokio::runtime::Runtime {
    static RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| super::runtime().expect("a runtime"))
}

/// The turn of a test that builds the state `default`: one at a time. Four people's apps build it, with real keys
/// and real groups, and each step of theirs is given a time. Plain `cargo test`, which CI runs, has every test of the
/// crate in one process on this one runtime: several of these at once, on a machine with few cores, do not keep
/// those times. With each test in a process of its own (cargo-nextest) nobody waits here.
pub(crate) async fn default_s_turn() -> tokio::sync::MutexGuard<'static, ()> {
    static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    TURN.lock().await
}

pub(crate) struct Answer {
    pub(crate) status: u16,
    /// The header lines, in lower case.
    pub(crate) headers: String,
    pub(crate) body: Vec<u8>,
}

impl Answer {
    pub(crate) fn json(&self) -> Value {
        serde_json::from_slice(&self.body).expect("JSON")
    }

    pub(crate) fn header(&self, name: &str) -> Option<&str> {
        let name = format!("{name}: ");
        self.headers
            .lines()
            .find_map(|line| line.strip_prefix(&name))
    }
}

/// One HTTP request, as a browser on this machine sends it, with more or other headers if given.
pub(crate) async fn request(
    port: u16,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &str,
) -> Answer {
    let mut stream = TcpStream::connect(("127.0.0.1", port))
        .await
        .expect("connect");
    let mut text = format!("{method} {path} HTTP/1.1\r\nConnection: close\r\n");
    if !headers.iter().any(|(name, _)| *name == "Host") {
        text.push_str(&format!("Host: 127.0.0.1:{port}\r\n"));
    }
    for (name, value) in headers {
        text.push_str(&format!("{name}: {value}\r\n"));
    }
    text.push_str(&format!("Content-Length: {}\r\n\r\n{body}", body.len()));
    stream.write_all(text.as_bytes()).await.expect("send");
    let mut answer = Vec::new();
    stream.read_to_end(&mut answer).await.expect("the answer");
    let end = answer
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .expect("the end of the headers");
    let head = String::from_utf8_lossy(&answer[..end]).to_lowercase();
    let (status, headers) = head.split_once("\r\n").unwrap_or((&head, ""));
    Answer {
        status: status
            .split(' ')
            .nth(1)
            .and_then(|status| status.parse().ok())
            .expect("a status"),
        headers: headers.replace("\r\n", "\n"),
        body: answer[end + 4..].to_vec(),
    }
}
