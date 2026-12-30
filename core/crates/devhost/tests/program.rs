// SPDX-License-Identifier: AGPL-3.0-only
//! The program `pc-devhost`, started as `npm run dev:host` and the browser tests start it.

use std::{
    io::{BufRead as _, BufReader, Read as _, Write as _},
    net::TcpStream,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

use pc_devhost::host::LISTENING;

/// Longer than a world takes to make and to end on a busy machine.
const WITHIN: Duration = Duration::from_secs(120);

fn request(port: u16, head: &str, body: &str) -> String {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("the dev host listens");
    stream.set_read_timeout(Some(WITHIN)).expect("a timeout");
    write!(
        stream,
        "{head} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    )
    .expect("the request is sent");
    let mut answer = String::new();
    stream
        .read_to_string(&mut answer)
        .expect("the answer is read");
    answer
}

#[test]
fn it_ends_when_its_input_closes_and_leaves_no_folder() {
    // Everything the program keeps is under the system's temporary folder: here, one of the test's own.
    let temporary = tempfile::tempdir().expect("a folder");
    let mut program = Command::new(env!("CARGO_BIN_EXE_pc-devhost"))
        .args(["--port", "0", "--until-input-closes"])
        .envs(["TMPDIR", "TMP", "TEMP"].map(|name| (name, temporary.path())))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("the program starts");

    let mut line = String::new();
    BufReader::new(program.stdout.take().expect("its output"))
        .read_line(&mut line)
        .expect("a line");
    let address = line
        .strip_prefix(LISTENING)
        .unwrap_or_else(|| panic!("it says where it listens first, not {line:?}"));
    let port: u16 = address
        .trim()
        .strip_prefix("http://127.0.0.1:")
        .and_then(|port| port.parse().ok())
        .unwrap_or_else(|| panic!("an address of this machine, not {address:?}"));

    let made = request(
        port,
        "PUT /worlds/a-world-of-the-test",
        r#"{"scenario":"new"}"#,
    );
    assert!(made.starts_with("HTTP/1.1 201"), "{made}");
    let kept = || {
        std::fs::read_dir(temporary.path())
            .expect("the folder")
            .count()
    };
    assert!(
        kept() > 0,
        "a world's people keep their data in a folder each"
    );

    // Whoever started it is gone, or stops it.
    drop(program.stdin.take());
    let started = Instant::now();
    let status = loop {
        if let Some(status) = program.try_wait().expect("the program's state") {
            break status;
        }
        if started.elapsed() > WITHIN {
            let _ = program.kill();
            panic!("the program did not end when its input closed");
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    assert!(status.success(), "{status}");
    assert_eq!(kept(), 0, "the worlds' folders are removed");
}

/// With `--relay` the program's worlds are on that relay (docs/e2e.md). One that is not on this machine ends the
/// program at once, and it says why: nothing a world does is published.
#[test]
fn it_refuses_a_relay_that_is_not_on_this_machine() {
    let program = Command::new(env!("CARGO_BIN_EXE_pc-devhost"))
        .args(["--port", "0", "--relay", "wss://relay.example"])
        .stdin(Stdio::null())
        .output()
        .expect("the program runs");
    assert!(!program.status.success(), "{:?}", program.status);
    let said = String::from_utf8_lossy(&program.stderr);
    assert_eq!(
        said.trim(),
        "pc-devhost: the dev host uses a relay on this machine only, not wss://relay.example"
    );

    // And a relay nobody named is not understood.
    let program = Command::new(env!("CARGO_BIN_EXE_pc-devhost"))
        .arg("--relay")
        .output()
        .expect("the program runs");
    assert_eq!(program.status.code(), Some(2));
}
