// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-iosTests/LinkPreviewTests.swift and
// whitenoise-mac/whitenoise-macTests/LinkPreviewTests.swift (loader, cache, limits)
//! Without the internet: pages come from a server on this computer. The resolver says the site is public, and the
//! connection goes to the server over plain HTTP, through the same request code as the real fetch.

use std::{
    net::IpAddr,
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
};

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

use super::*;
use crate::people::{Attempt, Endpoint, FetchedPage, PinnedFetcher, Resolver, exchange};

/// What the server was asked: the path and the headers, names in lower case.
type Seen = Arc<Mutex<Vec<(String, Vec<(String, String)>)>>>;

struct Server {
    port: u16,
    seen: Seen,
}

impl Server {
    /// Answers each path with what `answer` gives, as raw HTTP.
    async fn start(answer: impl Fn(&str) -> Vec<u8> + Send + Sync + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("address").port();
        let seen: Seen = Arc::default();
        let answer = Arc::new(answer);
        let log = seen.clone();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let answer = answer.clone();
                let log = log.clone();
                tokio::spawn(async move {
                    let mut request = Vec::new();
                    let mut buffer = [0; 4096];
                    while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                        let Ok(read) = stream.read(&mut buffer).await else {
                            return;
                        };
                        if read == 0 {
                            return;
                        }
                        request.extend_from_slice(&buffer[..read]);
                    }
                    let text = String::from_utf8_lossy(&request).into_owned();
                    let mut lines = text.split("\r\n");
                    let path = lines
                        .next()
                        .and_then(|line| line.split(' ').nth(1))
                        .unwrap_or_default()
                        .to_owned();
                    let headers = lines
                        .filter_map(|line| line.split_once(':'))
                        .map(|(name, value)| {
                            (name.trim().to_ascii_lowercase(), value.trim().to_owned())
                        })
                        .collect();
                    log.lock().unwrap().push((path.clone(), headers));
                    let _ = stream.write_all(&answer(&path)).await;
                    let _ = stream.shutdown().await;
                });
            }
        });
        Self { port, seen }
    }

    /// The real pinned fetch, but every public address it checked is this server.
    fn transport(&self) -> PageTransport {
        let port = self.port;
        let resolver: Resolver =
            Arc::new(|_| vec!["93.184.216.34".parse::<IpAddr>().expect("address")]);
        let attempt: Attempt =
            Arc::new(move |request: FetchRequest, endpoint: Endpoint, timeout| {
                Box::pin(async move {
                    let client = reqwest::Client::builder()
                        .no_proxy()
                        .redirect(reqwest::redirect::Policy::none())
                        .referer(false)
                        .timeout(timeout)
                        .resolve(
                            &endpoint.tls_server_name,
                            std::net::SocketAddr::from(([127, 0, 0, 1], port)),
                        )
                        .build()
                        .map_err(|_| FetchError::Failed)?;
                    let mut url = request.url.clone();
                    url.set_scheme("http").expect("http");
                    url.set_port(Some(port)).expect("port");
                    exchange(&client, url, &request).await
                })
            });
        PinnedFetcher::with(resolver, attempt, 6).pages()
    }

    fn paths(&self) -> Vec<String> {
        self.seen
            .lock()
            .unwrap()
            .iter()
            .map(|(path, _)| path.clone())
            .collect()
    }

    fn header(&self, index: usize, name: &str) -> Option<String> {
        let seen = self.seen.lock().unwrap();
        seen[index]
            .1
            .iter()
            .find(|(header, _)| header == name)
            .map(|(_, value)| value.clone())
    }
}

fn ok(media_type: &str, body: &str) -> Vec<u8> {
    format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {media_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
    .into_bytes()
}

fn redirect(to: &str) -> Vec<u8> {
    format!(
        "HTTP/1.1 302 Found\r\nLocation: {to}\r\nSet-Cookie: session=secret; Path=/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    )
    .into_bytes()
}

const PAGE: &str = r#"<html><head><title>Fallback</title>
<meta property="og:title" content="An &amp; example">
<meta name="description" content="What it is about">
<meta property="og:image" content="/cover.png">
</head><body>x</body></html>"#;

fn links(urls: &[&str]) -> Vec<String> {
    urls.iter().map(|url| (*url).to_owned()).collect()
}

fn loaded(load: LinkPreviewLoad) -> LinkPreview {
    match load {
        LinkPreviewLoad::Loaded { preview } => *preview,
        _ => panic!("no preview"),
    }
}

#[tokio::test]
async fn a_page_is_read_after_its_redirects_with_no_cookie_and_html_asked_for() {
    let server = Server::start(|path| match path {
        "/start" => redirect("/news/article"),
        "/news/article" => ok("text/html; charset=utf-8", PAGE),
        _ => b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".to_vec(),
    })
    .await;
    let previews = LinkPreviews::new(server.transport());
    let preview = loaded(
        previews
            .preview(&links(&["https://www.site.example/start"]), true)
            .await,
    );
    assert_eq!(preview.link.url, "https://www.site.example/start");
    // The card opens the link as the link in the text does: after asking, with the host said.
    assert!(matches!(
        preview.link.action,
        crate::conversation::LinkAction::ConfirmExternal { .. }
    ));
    assert_eq!(preview.host.as_deref(), Some("site.example"));
    assert_eq!(preview.title.as_deref(), Some("An & example"));
    assert_eq!(preview.summary.as_deref(), Some("What it is about"));
    // Against where the redirects ended.
    assert_eq!(
        preview.image_url.as_deref(),
        Some("https://www.site.example/cover.png")
    );
    assert_eq!(server.paths(), ["/start", "/news/article"]);
    assert_eq!(server.header(0, "accept").as_deref(), Some(ACCEPT));
    // The cookie the redirect set goes nowhere, and neither does where the link was.
    assert_eq!(server.header(1, "cookie"), None);
    assert_eq!(server.header(1, "referer"), None);
}

#[tokio::test]
async fn five_redirects_are_followed_and_a_sixth_is_a_failure() {
    let server = Server::start(|path| {
        let step: usize = path.trim_start_matches("/r").parse().unwrap_or(0);
        if path.starts_with("/r") && step < 6 {
            redirect(&format!("/r{}", step + 1))
        } else {
            ok("text/html", PAGE)
        }
    })
    .await;
    let previews = LinkPreviews::new(server.transport());
    // r1 to r6 is five redirects.
    assert!(matches!(
        previews
            .preview(&links(&["https://site.example/r1"]), true)
            .await,
        LinkPreviewLoad::Loaded { .. }
    ));
    // r0 to r6 is six.
    assert!(
        previews
            .preview(&links(&["https://site.example/r0"]), true)
            .await
            == LinkPreviewLoad::Failed
    );
}

#[tokio::test]
async fn what_is_not_html_has_nothing_to_show_and_is_not_fetched_again() {
    let server = Server::start(|_| ok("image/png", "PNG")).await;
    let previews = LinkPreviews::new(server.transport());
    let link = links(&["https://site.example/picture.png"]);
    assert!(previews.preview(&link, true).await == LinkPreviewLoad::Nothing);
    assert!(previews.preview(&link, true).await == LinkPreviewLoad::Nothing);
    assert_eq!(server.paths().len(), 1);
}

#[tokio::test]
async fn a_page_over_two_mebibytes_fails_and_is_asked_again_next_time() {
    let big = "a".repeat(MAX_SCANNED_BYTES + 1);
    let server = Server::start(move |_| ok("text/html", &big)).await;
    let previews = LinkPreviews::new(server.transport());
    let link = links(&["https://site.example/big"]);
    assert!(previews.preview(&link, true).await == LinkPreviewLoad::Failed);
    assert!(previews.preview(&link, true).await == LinkPreviewLoad::Failed);
    assert_eq!(server.paths().len(), 2);
}

#[tokio::test]
async fn an_error_status_fails_and_a_page_without_a_preview_is_nothing() {
    let server = Server::start(|path| match path {
        "/empty" => ok("text/html", "<html><head></head><body>Hello</body></html>"),
        _ => b"HTTP/1.1 500 Oops\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec(),
    })
    .await;
    let previews = LinkPreviews::new(server.transport());
    assert!(
        previews
            .preview(&links(&["https://site.example/down"]), true)
            .await
            == LinkPreviewLoad::Failed
    );
    assert!(
        previews
            .preview(&links(&["https://site.example/empty"]), true)
            .await
            == LinkPreviewLoad::Nothing
    );
}

#[tokio::test]
async fn nothing_is_fetched_while_previews_are_off() {
    let server = Server::start(|_| ok("text/html", PAGE)).await;
    let previews = LinkPreviews::new(server.transport());
    assert!(
        previews
            .preview(&links(&["https://site.example/"]), false)
            .await
            == LinkPreviewLoad::Off
    );
    assert!(server.paths().is_empty());
}

/// A transport that counts, and answers with `PAGE` from where it was asked.
fn counting() -> (
    PageTransport,
    Arc<AtomicUsize>,
    Arc<Mutex<Vec<FetchRequest>>>,
) {
    let count = Arc::new(AtomicUsize::new(0));
    let asked: Arc<Mutex<Vec<FetchRequest>>> = Arc::default();
    let (counter, log) = (count.clone(), asked.clone());
    let transport: PageTransport = Arc::new(move |request: FetchRequest| {
        counter.fetch_add(1, Ordering::SeqCst);
        log.lock().unwrap().push(request.clone());
        Box::pin(async move {
            tokio::time::sleep(Duration::from_millis(20)).await;
            Ok(FetchedPage {
                url: request.url,
                body: PAGE.as_bytes().to_vec(),
            })
        })
    });
    (transport, count, asked)
}

#[tokio::test]
async fn the_first_link_that_may_be_fetched_is_previewed_with_white_noise_limits() {
    let (transport, _, asked) = counting();
    let previews = LinkPreviews::new(transport);
    let candidates = links(&[
        "nostr:npub1xyz",
        "http://site.example/plain",
        "https://127.0.0.1/local",
        "https://site.example:8443/port",
        "https://user@site.example/userinfo",
        &format!("https://site.example/{}", "a".repeat(2048)),
        "https://site.example/chosen",
        "https://other.example/second",
    ]);
    let preview = loaded(previews.preview(&candidates, true).await);
    assert_eq!(preview.link.url, "https://site.example/chosen");
    {
        let asked = asked.lock().unwrap();
        assert_eq!(asked.len(), 1);
        assert_eq!(asked[0].timeout, Duration::from_secs(12));
        assert_eq!(asked[0].max_bytes, 2 * 1024 * 1024);
        assert_eq!(asked[0].media_types, ["text/html", "application/xhtml+xml"]);
    }
    assert!(
        previews
            .preview(&links(&["http://site.example/"]), true)
            .await
            == LinkPreviewLoad::Nothing
    );
}

#[tokio::test]
async fn messages_that_link_one_page_share_its_fetch_and_its_cache() {
    let (transport, count, _) = counting();
    let previews = Arc::new(LinkPreviews::new(transport));
    let link = links(&["https://site.example/shared"]);
    let both = futures_join(previews.clone(), link.clone()).await;
    assert!(both.0 == both.1);
    assert_eq!(count.load(Ordering::SeqCst), 1);
    let _ = previews.preview(&link, true).await;
    assert_eq!(count.load(Ordering::SeqCst), 1);
    // Erase App Data forgets them.
    previews.clear();
    let _ = previews.preview(&link, true).await;
    assert_eq!(count.load(Ordering::SeqCst), 2);
}

async fn futures_join(
    previews: Arc<LinkPreviews>,
    link: Vec<String>,
) -> (LinkPreviewLoad, LinkPreviewLoad) {
    let (one, other) = (previews.clone(), link.clone());
    let first = tokio::spawn(async move { one.preview(&other, true).await });
    let second = previews.preview(&link, true).await;
    (first.await.expect("join"), second)
}

#[tokio::test]
async fn at_most_three_pages_load_at_once() {
    let running = Arc::new(AtomicUsize::new(0));
    let most = Arc::new(AtomicUsize::new(0));
    let (now, top) = (running.clone(), most.clone());
    let transport: PageTransport = Arc::new(move |request: FetchRequest| {
        let (now, top) = (now.clone(), top.clone());
        Box::pin(async move {
            let current = now.fetch_add(1, Ordering::SeqCst) + 1;
            top.fetch_max(current, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(30)).await;
            now.fetch_sub(1, Ordering::SeqCst);
            Ok(FetchedPage {
                url: request.url,
                body: PAGE.as_bytes().to_vec(),
            })
        })
    });
    let previews = Arc::new(LinkPreviews::new(transport));
    let loads: Vec<_> = (0..8)
        .map(|n| {
            let previews = previews.clone();
            tokio::spawn(async move {
                previews
                    .preview(&[format!("https://site.example/{n}")], true)
                    .await
            })
        })
        .collect();
    for load in loads {
        load.await.expect("join");
    }
    assert_eq!(most.load(Ordering::SeqCst), MAX_CONCURRENT_LOADS);
}

#[test]
fn at_most_three_hundred_pages_are_kept() {
    let mut cache = Cache::default();
    for n in 0..=MAX_CACHED_PAGES {
        cache.keep(format!("https://site.example/{n}"), None);
    }
    assert_eq!(cache.pages.len(), MAX_CACHED_PAGES);
    assert!(!cache.pages.contains_key("https://site.example/0"));
}

#[test]
fn the_choice_is_read_once_and_kept_when_changed() {
    let folder = tempfile::tempdir().expect("folder");
    let (transport, _, _) = counting();
    let previews = LinkPreviews::new(transport);
    assert!(!previews.enabled(Some(folder.path())));
    assert!(
        previews
            .set_enabled(folder.path(), true)
            .expect("write")
            .enabled
    );
    assert!(previews.enabled(Some(folder.path())));
    assert!(LinkPreviews::new(counting().0).enabled(Some(folder.path())));
    previews.clear();
    assert!(!previews.enabled(None), "without a folder it is off");
}
