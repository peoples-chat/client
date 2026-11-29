//! Finding people by their Nostr address, `name@domain` (NIP-05, #173).
//!
//! The address is a pointer to a key that the domain publishes: the core asks
//! `https://domain/.well-known/nostr.json?name=name` and reads `{"names": {"name": "<hex key>"}}`,
//! and the relays in `{"relays": {"<hex key>": […]}}` when there are any
//! (<https://github.com/nostr-protocol/nips/blob/master/05.md>). The key is what the core keeps;
//! the address is only how the user found it.
//!
//! Any domain works, so the answer comes from a server nobody vetted. The core follows no
//! redirects (NIP-05: the endpoint "MUST NOT return any HTTP redirects"), reads at most
//! [`MAX_ANSWER_BYTES`] and waits at most [`TIMEOUT`].

use std::time::Duration;

use crate::invite::Invite;

/// How long a lookup may take, from connecting to the last byte of the answer.
pub const TIMEOUT: Duration = Duration::from_secs(10);
/// The largest answer read. A domain that serves one static file for all its names may send
/// them all; 256 KiB holds a few thousand.
pub const MAX_ANSWER_BYTES: usize = 256 * 1024;
/// At most this many relays are read for the key, as from a link (`invite.rs`).
const MAX_RELAYS: usize = 5;
/// NIP-05 allows `a-z0-9-_.` in the name; White Noise for macOS and iOS allow up to 64.
const MAX_NAME_CHARS: usize = 64;
/// The longest domain name DNS allows, plus room for a port.
const MAX_DOMAIN_CHARS: usize = 253 + 6;

/// A Nostr address, `name@domain`, in lowercase.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Address {
    pub name: String,
    pub domain: String,
}

impl std::fmt::Display for Address {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}@{}", self.name, self.domain)
    }
}

/// Why an address gave no key, in words an interface shows as they are.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Nip05Error {
    /// The domain answered, and has no such name.
    #[error("Nobody is called {0}. Check the address.")]
    NotFound(Address),
    /// The domain didn't answer within [`TIMEOUT`].
    #[error("{} did not answer in time. Try again later.", .0.domain)]
    Timeout(Address),
    /// The domain could not be reached at all.
    #[error("Could not reach {}. Check the address, or try again later.", .0.domain)]
    Unreachable(Address),
    /// The domain answered with a redirect, which NIP-05 forbids.
    #[error("{} sent the request elsewhere, which a Nostr address may not do.", .0.domain)]
    Redirect(Address),
    /// The answer was larger than [`MAX_ANSWER_BYTES`].
    #[error("The answer from {} is too large to be a Nostr address.", .0.domain)]
    TooLarge(Address),
    /// The answer was not the JSON NIP-05 describes, or its key is not a key.
    #[error("The answer from {} is not a Nostr address.", .0.domain)]
    BadAnswer(Address),
}

impl Nip05Error {
    /// What went wrong, without the address, for the log.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::NotFound(_) => "not found",
            Self::Timeout(_) => "timeout",
            Self::Unreachable(_) => "unreachable",
            Self::Redirect(_) => "redirect refused",
            Self::TooLarge(_) => "answer too large",
            Self::BadAnswer(_) => "bad answer",
        }
    }
}

/// Reads `name@domain`, or `None` if the text is not shaped like a Nostr address. A bare
/// `@domain` is the domain's own name, `_@domain`, as NIP-05 says.
pub fn parse_address(text: &str) -> Option<Address> {
    let text = text.trim();
    let (name, domain) = text.split_once('@')?;
    let name = if name.is_empty() { "_" } else { name };
    let name_ok = name.len() <= MAX_NAME_CHARS
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if !name_ok || !is_domain(domain) {
        return None;
    }
    Some(Address {
        name: name.to_ascii_lowercase(),
        domain: domain.to_ascii_lowercase(),
    })
}

/// A host name with dots between its labels, and an optional port: `example.org`,
/// `on.peoples.chat`, `127.0.0.1:8080`. A name without a dot (`localhost`) is too: tests use it.
fn is_domain(text: &str) -> bool {
    if text.is_empty() || text.len() > MAX_DOMAIN_CHARS {
        return false;
    }
    let (host, port) = match text.rsplit_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (text, None),
    };
    let port_ok = port.is_none_or(|port| port.parse::<u16>().is_ok_and(|port| port > 0));
    let labels_ok = host.split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    });
    port_ok && labels_ok
}

/// Whether the address is on this machine, where tests run their servers.
fn is_loopback(address: &Address) -> bool {
    let host = address
        .domain
        .rsplit_once(':')
        .map_or(address.domain.as_str(), |(host, _)| host);
    host == "localhost"
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

/// Where the domain answers for the name. Always HTTPS, except on this machine when
/// `allow_loopback` is set (tests and local development, as for relays and photos).
pub fn lookup_url(address: &Address, allow_loopback: bool) -> String {
    let scheme = if allow_loopback && is_loopback(address) {
        "http"
    } else {
        "https"
    };
    // The name has only URL-safe characters (`parse_address`), so it needs no encoding.
    format!(
        "{scheme}://{}/.well-known/nostr.json?name={}",
        address.domain, address.name
    )
}

/// The key, and its relays if the domain lists any, that the domain publishes for `address`.
pub async fn resolve(address: &Address, allow_loopback: bool) -> Result<Invite, Nip05Error> {
    resolve_within(address, allow_loopback, TIMEOUT).await
}

async fn resolve_within(
    address: &Address,
    allow_loopback: bool,
    timeout: Duration,
) -> Result<Invite, Nip05Error> {
    let body = fetch(address, &lookup_url(address, allow_loopback), timeout).await?;
    read_answer(address, &body)
}

async fn fetch(address: &Address, url: &str, timeout: Duration) -> Result<Vec<u8>, Nip05Error> {
    let failed = |error: reqwest::Error| {
        if error.is_timeout() {
            Nip05Error::Timeout(address.clone())
        } else if error.is_connect() {
            Nip05Error::Unreachable(address.clone())
        } else {
            Nip05Error::BadAnswer(address.clone())
        }
    };
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .build()
        .map_err(failed)?;
    let mut response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(failed)?;
    let status = response.status();
    if status.is_redirection() {
        return Err(Nip05Error::Redirect(address.clone()));
    }
    if status == reqwest::StatusCode::NOT_FOUND {
        return Err(Nip05Error::NotFound(address.clone()));
    }
    if !status.is_success() {
        return Err(Nip05Error::BadAnswer(address.clone()));
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_ANSWER_BYTES as u64)
    {
        return Err(Nip05Error::TooLarge(address.clone()));
    }
    // The announced length may be missing or wrong, so the limit holds while reading too.
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(failed)? {
        if body.len() + chunk.len() > MAX_ANSWER_BYTES {
            return Err(Nip05Error::TooLarge(address.clone()));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

/// Reads `{"names": {…}, "relays": {…}}`. Names are matched without regard to case, since
/// some domains keep them as people typed them.
fn read_answer(address: &Address, body: &[u8]) -> Result<Invite, Nip05Error> {
    let bad = || Nip05Error::BadAnswer(address.clone());
    let answer: serde_json::Value = serde_json::from_slice(body).map_err(|_| bad())?;
    let names = answer
        .get("names")
        .and_then(serde_json::Value::as_object)
        .ok_or_else(bad)?;
    let Some(key) = names.get(&address.name).or_else(|| {
        names
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case(&address.name))
            .map(|(_, key)| key)
    }) else {
        return Err(Nip05Error::NotFound(address.clone()));
    };
    let key = key.as_str().ok_or_else(bad)?;
    let public_key_hex = nostr::key::PublicKey::from_hex(key)
        .map_err(|_| bad())?
        .to_hex();
    let relays = answer
        .get("relays")
        .and_then(|relays| relays.get(key).or_else(|| relays.get(&public_key_hex)))
        .and_then(serde_json::Value::as_array)
        .map(|relays| {
            relays
                .iter()
                .filter_map(serde_json::Value::as_str)
                .filter(|relay| relay.starts_with("wss://") || relay.starts_with("ws://"))
                .take(MAX_RELAYS)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    Ok(Invite {
        public_key_hex,
        relays,
        token: None,
    })
}

#[cfg(test)]
mod tests {
    //! Issue #173: lookups against a server on this machine.

    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    const KEY: &str = "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d";

    /// What the test server does with each request.
    #[derive(Clone)]
    enum Reply {
        /// Answers with this status and body.
        With(&'static str, String),
        /// Answers with a redirect to `Location`.
        Redirect(String),
        /// Sends a large body without saying how large.
        Endless,
        /// Reads the request and never answers.
        Silent,
    }

    /// A server on a free port: its domain, how many requests it got, and the paths asked for.
    struct Server {
        domain: String,
        requests: Arc<AtomicUsize>,
        paths: Arc<std::sync::Mutex<Vec<String>>>,
    }

    async fn serve(reply: Reply) -> Server {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let domain = listener.local_addr().unwrap().to_string();
        let requests = Arc::new(AtomicUsize::new(0));
        let paths = Arc::new(std::sync::Mutex::new(Vec::new()));
        let (count, seen) = (requests.clone(), paths.clone());
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let reply = reply.clone();
                let (count, seen) = (count.clone(), seen.clone());
                tokio::spawn(async move {
                    let mut request = vec![0; 4096];
                    let read = stream.read(&mut request).await.unwrap_or(0);
                    let request = String::from_utf8_lossy(&request[..read]).into_owned();
                    let path = request.split_whitespace().nth(1).unwrap_or_default();
                    seen.lock().unwrap().push(path.to_owned());
                    count.fetch_add(1, Ordering::SeqCst);
                    let head = |status: &str, extra: &str, length: Option<usize>| {
                        let length = length
                            .map(|length| format!("Content-Length: {length}\r\n"))
                            .unwrap_or_default();
                        format!(
                            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\n{extra}{length}Connection: close\r\n\r\n"
                        )
                    };
                    match reply {
                        Reply::With(status, body) => {
                            let head = head(status, "", Some(body.len()));
                            let _ = stream.write_all(head.as_bytes()).await;
                            let _ = stream.write_all(body.as_bytes()).await;
                        }
                        Reply::Redirect(location) => {
                            let head =
                                head("302 Found", &format!("Location: {location}\r\n"), Some(0));
                            let _ = stream.write_all(head.as_bytes()).await;
                        }
                        Reply::Endless => {
                            let _ = stream.write_all(head("200 OK", "", None).as_bytes()).await;
                            let chunk = vec![b' '; 16 * 1024];
                            for _ in 0..(2 * MAX_ANSWER_BYTES / chunk.len()) {
                                if stream.write_all(&chunk).await.is_err() {
                                    break;
                                }
                            }
                        }
                        Reply::Silent => {
                            tokio::time::sleep(Duration::from_secs(60)).await;
                        }
                    }
                    let _ = stream.shutdown().await;
                });
            }
        });
        Server {
            domain,
            requests,
            paths,
        }
    }

    fn address(name: &str, server: &Server) -> Address {
        parse_address(&format!("{name}@{}", server.domain)).unwrap()
    }

    fn ok(body: &str) -> Reply {
        Reply::With("200 OK", body.to_owned())
    }

    #[test]
    fn issue_173_reads_addresses_of_any_domain() {
        let address = parse_address("  Astrid.Holm@Example.ORG ").unwrap();
        assert_eq!(address.name, "astrid.holm");
        assert_eq!(address.domain, "example.org");
        assert_eq!(address.to_string(), "astrid.holm@example.org");
        assert_eq!(
            lookup_url(&address, true),
            "https://example.org/.well-known/nostr.json?name=astrid.holm"
        );
        assert_eq!(parse_address("@peoples.chat").unwrap().name, "_");
        assert_eq!(
            parse_address("bea_1-x@on.peoples.chat").unwrap().domain,
            "on.peoples.chat"
        );
        for text in [
            "Astrid Holm",
            "astrid",
            "astrid@",
            "astrid holm@example.org",
            "astrid@example..org",
            "astrid@-example.org",
            "astrid@example.org/path",
            "astrid@example.org:0",
            "astrid@example.org:http",
            "a@b@example.org",
            "astrid@exa mple.org",
        ] {
            assert_eq!(parse_address(text), None, "{text:?}");
        }
    }

    #[test]
    fn issue_173_uses_https_except_on_this_machine_in_tests() {
        let local = parse_address("bea@127.0.0.1:8080").unwrap();
        assert_eq!(
            lookup_url(&local, true),
            "http://127.0.0.1:8080/.well-known/nostr.json?name=bea"
        );
        assert!(lookup_url(&local, false).starts_with("https://"));
        let named = parse_address("bea@localhost:8080").unwrap();
        assert!(lookup_url(&named, true).starts_with("http://"));
    }

    #[tokio::test]
    async fn issue_173_found() {
        let body = format!(
            r#"{{"names":{{"bea":"{KEY}","other":"{KEY}"}},"relays":{{"{KEY}":["wss://relay.example","https://not.a.relay","wss://two.example"]}}}}"#
        );
        let server = serve(ok(&body)).await;
        let invite = resolve(&address("Bea", &server), true).await.unwrap();
        assert_eq!(invite.public_key_hex, KEY);
        assert_eq!(invite.relays, ["wss://relay.example", "wss://two.example"]);
        assert_eq!(invite.token, None);
        assert_eq!(
            server.paths.lock().unwrap().as_slice(),
            ["/.well-known/nostr.json?name=bea"]
        );

        // A name kept in capitals, an uppercase key, and no relays.
        let body = format!(r#"{{"names":{{"Bea":"{}"}}}}"#, KEY.to_uppercase());
        let server = serve(ok(&body)).await;
        let invite = resolve(&address("bea", &server), true).await.unwrap();
        assert_eq!(invite.public_key_hex, KEY);
        assert!(invite.relays.is_empty());
    }

    #[tokio::test]
    async fn issue_173_not_found() {
        let server = serve(ok(&format!(r#"{{"names":{{"other":"{KEY}"}}}}"#))).await;
        let bea = address("bea", &server);
        let error = resolve(&bea, true).await.unwrap_err();
        assert_eq!(error, Nip05Error::NotFound(bea.clone()));
        assert_eq!(
            error.to_string(),
            format!("Nobody is called bea@{}. Check the address.", server.domain)
        );

        let server = serve(Reply::With("404 Not Found", "not found".into())).await;
        let bea = address("bea", &server);
        assert_eq!(
            resolve(&bea, true).await,
            Err(Nip05Error::NotFound(bea.clone()))
        );
    }

    #[tokio::test]
    async fn issue_173_redirect_refused() {
        let target = serve(ok(&format!(r#"{{"names":{{"bea":"{KEY}"}}}}"#))).await;
        let location = format!("http://{}/.well-known/nostr.json?name=bea", target.domain);
        let server = serve(Reply::Redirect(location)).await;
        let bea = address("bea", &server);
        let error = resolve(&bea, true).await.unwrap_err();
        assert_eq!(error, Nip05Error::Redirect(bea));
        assert!(
            error.to_string().contains("sent the request elsewhere"),
            "{error}"
        );
        assert_eq!(server.requests.load(Ordering::SeqCst), 1);
        assert_eq!(target.requests.load(Ordering::SeqCst), 0, "followed it");
    }

    #[tokio::test]
    async fn issue_173_too_large() {
        // Said up front.
        let padding = " ".repeat(MAX_ANSWER_BYTES);
        let body = format!(r#"{{"names":{{"bea":"{KEY}"}}}}{padding}"#);
        let server = serve(ok(&body)).await;
        let bea = address("bea", &server);
        assert_eq!(
            resolve(&bea, true).await,
            Err(Nip05Error::TooLarge(bea.clone()))
        );

        // Not said: the core stops reading at the limit.
        let server = serve(Reply::Endless).await;
        let bea = address("bea", &server);
        assert_eq!(
            resolve(&bea, true).await,
            Err(Nip05Error::TooLarge(bea.clone()))
        );
    }

    #[tokio::test]
    async fn issue_173_timeout() {
        let server = serve(Reply::Silent).await;
        let bea = address("bea", &server);
        let started = std::time::Instant::now();
        let error = resolve_within(&bea, true, Duration::from_millis(300))
            .await
            .unwrap_err();
        assert_eq!(error, Nip05Error::Timeout(bea));
        assert!(started.elapsed() < Duration::from_secs(5));
        assert_eq!(
            error.to_string(),
            format!("{} did not answer in time. Try again later.", server.domain)
        );
        assert_eq!(TIMEOUT, Duration::from_secs(10));
    }

    #[tokio::test]
    async fn issue_173_bad_answers() {
        for body in [
            "not json".to_owned(),
            r#"{"nomes":{}}"#.to_owned(),
            r#"{"names":["bea"]}"#.to_owned(),
            r#"{"names":{"bea":"not a key"}}"#.to_owned(),
            r#"{"names":{"bea":42}}"#.to_owned(),
        ] {
            let server = serve(ok(&body)).await;
            let bea = address("bea", &server);
            assert_eq!(
                resolve(&bea, true).await,
                Err(Nip05Error::BadAnswer(bea.clone())),
                "{body}"
            );
        }
        let server = serve(Reply::With("500 Internal Server Error", "{}".into())).await;
        let bea = address("bea", &server);
        assert_eq!(
            resolve(&bea, true).await,
            Err(Nip05Error::BadAnswer(bea.clone()))
        );
    }

    #[tokio::test]
    async fn issue_173_unreachable() {
        // A port nobody listens on: bind one, then let it go.
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let domain = listener.local_addr().unwrap().to_string();
        drop(listener);
        let bea = parse_address(&format!("bea@{domain}")).unwrap();
        assert_eq!(
            resolve(&bea, true).await,
            Err(Nip05Error::Unreachable(bea.clone()))
        );
    }
}
