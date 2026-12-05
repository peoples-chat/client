// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-iosTests/PinnedHTTPSFetcherTests.swift, PinnedHTTPSRedirectTests.swift,
// PinnedHTTPSFetchLifetimeTests.swift and HostResolutionGuardTests.swift
//! Without a network: the resolver and the connections are the tests'.

use std::sync::{
    Mutex,
    atomic::{AtomicUsize, Ordering},
    mpsc,
};

use tokio::io::AsyncReadExt;

use super::*;

fn url(text: &str) -> Url {
    Url::parse(text).expect("URL")
}

fn request(text: &str) -> FetchRequest {
    FetchRequest {
        url: url(text),
        accept: "*/*",
        timeout: Duration::from_secs(12),
        max_bytes: 1024,
        media_types: &[],
    }
}

fn address(text: &str) -> IpAddr {
    text.parse().expect("address")
}

fn resolving(addresses: &[&str]) -> Resolver {
    let addresses: Vec<IpAddr> = addresses.iter().map(|text| address(text)).collect();
    Arc::new(move |_| addresses.clone())
}

fn answer(status: u16, location: Option<&str>) -> Result<FetchResponse, FetchError> {
    Ok(FetchResponse {
        status,
        location: location.map(str::to_owned),
        media_type: Some("text/plain".to_owned()),
        body: b"body".to_vec(),
    })
}

fn answering(
    answer: impl Fn(&Endpoint) -> Result<FetchResponse, FetchError> + Send + Sync + 'static,
) -> Attempt {
    Arc::new(move |_, endpoint, _| {
        let answer = answer(&endpoint);
        Box::pin(async move { answer })
    })
}

fn resolved(text: &str, addresses: &[&str]) -> Result<Vec<Endpoint>, FetchError> {
    endpoints(&url(text), &*resolving(addresses))
}

#[test]
fn a_host_is_resolved_once_and_keeps_its_name_for_tls() {
    let calls = AtomicUsize::new(0);
    let found = endpoints(&url("https://cdn.example:443/a.png"), &|host: &str| {
        assert_eq!(host, "cdn.example");
        calls.fetch_add(1, Ordering::Relaxed);
        vec![address("93.184.216.34"), address("2001:4860:4860::8888")]
    })
    .expect("endpoints");
    assert_eq!(calls.into_inner(), 1);
    let found: Vec<_> = found
        .iter()
        .map(|e| (e.address.to_string(), e.tls_server_name.clone()))
        .collect();
    let named = |address: &str| (address.to_owned(), "cdn.example".to_owned());
    assert_eq!(
        found,
        [named("93.184.216.34"), named("2001:4860:4860::8888")]
    );
}

#[test]
fn one_answer_that_is_not_public_refuses_them_all() {
    for private in [
        "198.51.100.255",
        "100::1",
        "fec0::1",
        "2001:2::1",
        "127.0.0.1",
        "10.0.0.5",
    ] {
        for addresses in [
            vec![private],
            vec!["93.184.216.34", private],
            vec!["198.18.0.1", private],
        ] {
            assert_eq!(
                resolved("https://cdn.example/a", &addresses),
                Err(FetchError::ResolvesToPrivateAddress),
                "{addresses:?}"
            );
        }
    }
    assert_eq!(
        resolved("https://cdn.example/a", &[]),
        Err(FetchError::ResolutionFailed)
    );
}

#[test]
fn a_made_up_address_of_a_vpn_is_used_only_when_resolved_to() {
    let found = resolved("https://cdn.example/a", &["198.18.0.1"]).expect("endpoints");
    assert_eq!(found[0].tls_server_name, "cdn.example");
    assert_eq!(
        resolved("https://198.18.0.1/a", &["198.18.0.1"]),
        Err(FetchError::InvalidRequest)
    );
}

#[test]
fn only_https_at_its_usual_port_is_connected_to() {
    for text in [
        "https://cdn.example:8443/a",
        "http://cdn.example/a",
        "https://localhost/a",
    ] {
        assert_eq!(
            resolved(text, &["93.184.216.34"]),
            Err(FetchError::InvalidRequest)
        );
    }
}

#[test]
fn a_redirect_is_relative_to_the_last_address_and_checked_again() {
    let current = url("https://cdn.example/images/avatar.png");
    assert_eq!(
        redirected(&current, Some("../new.png")),
        Ok(url("https://cdn.example/new.png"))
    );
    for location in [
        "http://example.com/a.png",
        "https://localhost/a.png",
        "https://127.0.0.1/a.png",
        "https://169.254.169.254/latest/meta-data/",
        "https://[::1]/a.png",
        "https://[2002:7f00:1::]/a.png",
        "https://198.18.0.1/a.png",
        "https://example.com:8443/a.png",
        "https://user@example.com/a.png",
    ] {
        assert_eq!(
            redirected(&current, Some(location)),
            Err(FetchError::UnsafeRedirect),
            "{location}"
        );
    }
    assert_eq!(redirected(&current, None), Err(FetchError::UnsafeRedirect));
}

#[tokio::test]
async fn a_redirected_host_is_resolved_and_checked_before_it_is_connected_to() {
    let connections = Arc::new(AtomicUsize::new(0));
    let counted = connections.clone();
    let fetcher = PinnedFetcher::with(
        Arc::new(|host: &str| {
            let public = host == "cdn.example";
            vec![address(if public { "8.8.8.8" } else { "10.0.0.5" })]
        }),
        answering(move |_| {
            counted.fetch_add(1, Ordering::Relaxed);
            answer(302, Some("https://rebind.example/a"))
        }),
        1,
    );
    assert_eq!(
        fetcher.fetch(request("https://cdn.example/a")).await,
        Err(FetchError::ResolvesToPrivateAddress)
    );
    assert_eq!(connections.load(Ordering::Relaxed), 1);
}

#[tokio::test]
async fn five_redirects_are_followed_and_no_more() {
    for (hops, expected) in [
        (5, Ok(b"body".to_vec())),
        (6, Err(FetchError::TooManyRedirects)),
    ] {
        let seen = Arc::new(AtomicUsize::new(0));
        let counted = seen.clone();
        // One place is enough: a lookup that is done gives it back.
        let fetcher = PinnedFetcher::with(
            resolving(&["8.8.8.8"]),
            answering(move |_| {
                if counted.fetch_add(1, Ordering::Relaxed) < hops {
                    answer(302, Some("/next"))
                } else {
                    answer(200, None)
                }
            }),
            1,
        );
        assert_eq!(
            fetcher.fetch(request("https://cdn.example/a")).await,
            expected
        );
        assert_eq!(seen.load(Ordering::Relaxed), 6);
    }
}

#[tokio::test]
async fn what_is_not_a_success_is_an_error() {
    let fetcher = PinnedFetcher::with(resolving(&["8.8.8.8"]), answering(|_| answer(404, None)), 1);
    assert_eq!(
        fetcher.fetch(request("https://cdn.example/a")).await,
        Err(FetchError::HttpStatus(404))
    );
    assert_eq!(
        fetcher.fetch(request("http://cdn.example/a")).await,
        Err(FetchError::InvalidRequest)
    );
}

#[tokio::test]
async fn a_success_of_a_type_the_request_does_not_take_is_an_error() {
    let typed = |media_type: Option<&'static str>| {
        answering(move |_| {
            Ok(FetchResponse {
                status: 200,
                location: None,
                media_type: media_type.map(str::to_owned),
                body: b"GIF89a".to_vec(),
            })
        })
    };
    let gif = FetchRequest {
        media_types: &["image/gif", "application/octet-stream"],
        ..request("https://cdn.example/a.gif")
    };
    for (media_type, expected) in [
        (Some("image/gif"), Ok(b"GIF89a".to_vec())),
        (Some("application/octet-stream"), Ok(b"GIF89a".to_vec())),
        (Some("text/html"), Err(FetchError::UnsupportedMediaType)),
        (None, Err(FetchError::UnsupportedMediaType)),
    ] {
        let fetcher = PinnedFetcher::with(resolving(&["8.8.8.8"]), typed(media_type), 1);
        assert_eq!(fetcher.fetch(gif.clone()).await, expected, "{media_type:?}");
    }
    // A request that names no type takes any.
    let fetcher = PinnedFetcher::with(resolving(&["8.8.8.8"]), typed(None), 1);
    assert!(
        fetcher
            .fetch(request("https://cdn.example/a"))
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn the_next_address_is_tried_when_one_fails() {
    let fetcher = PinnedFetcher::with(
        resolving(&["8.8.8.8", "1.1.1.1"]),
        answering(|endpoint| {
            if endpoint.address == address("8.8.8.8") {
                Err(FetchError::Failed)
            } else {
                answer(200, None)
            }
        }),
        1,
    );
    assert_eq!(
        fetcher.fetch(request("https://cdn.example/a")).await,
        Ok(b"body".to_vec())
    );
}

/// The clock moves with the pauses in the attempts only.
#[tokio::test(start_paused = true)]
async fn redirects_and_addresses_share_one_budget() {
    let budgets = Arc::new(Mutex::new(Vec::new()));
    let seen = budgets.clone();
    let fetcher = PinnedFetcher::with(
        resolving(&["8.8.8.8", "1.1.1.1"]),
        Arc::new(move |_, endpoint, timeout| {
            let seconds = timeout.as_secs_f64().round() as u64;
            seen.lock().expect("budgets").push(seconds);
            Box::pin(async move {
                tokio::time::sleep(Duration::from_secs(11)).await;
                if endpoint.address == address("8.8.8.8") {
                    Err(FetchError::Failed)
                } else {
                    answer(302, Some("/next"))
                }
            })
        }),
        1,
    );
    assert_eq!(
        fetcher.fetch(request("https://cdn.example/start")).await,
        Err(FetchError::TimedOut)
    );
    assert_eq!(*budgets.lock().expect("budgets"), [12, 12, 12, 12, 12, 5]);
}

#[tokio::test(start_paused = true)]
async fn an_address_that_does_not_answer_is_left_after_its_time() {
    let fetcher = PinnedFetcher::with(
        resolving(&["8.8.8.8"]),
        Arc::new(|_, _, _| Box::pin(std::future::pending())),
        1,
    );
    let started = Instant::now();
    assert_eq!(
        fetcher.fetch(request("https://cdn.example/a")).await,
        Err(FetchError::TimedOut)
    );
    assert_eq!(started.elapsed().as_secs(), 12);
}

/// A resolver that hangs until it is released, or for 30 seconds.
fn hanging() -> (Resolver, mpsc::Receiver<()>, mpsc::Sender<()>) {
    let (started, starts) = mpsc::channel();
    let (release, released) = mpsc::channel::<()>();
    let (started, released) = (Mutex::new(started), Mutex::new(released));
    let resolver: Resolver = Arc::new(move |_| {
        let _ = started.lock().expect("started").send(());
        let released = released.lock().expect("released");
        let _ = released.recv_timeout(Duration::from_secs(30));
        vec![address("8.8.8.8")]
    });
    (resolver, starts, release)
}

#[tokio::test]
async fn a_lookup_nobody_waits_for_keeps_its_place_until_it_ends() {
    let (resolver, starts, release) = hanging();
    let connections = Arc::new(AtomicUsize::new(0));
    let counted = connections.clone();
    let fetcher = PinnedFetcher::with(
        resolver,
        answering(move |_| {
            counted.fetch_add(1, Ordering::Relaxed);
            answer(200, None)
        }),
        1,
    );
    let task = tokio::spawn({
        let fetcher = fetcher.clone();
        async move { fetcher.fetch(request("https://cdn.example/a")).await }
    });
    tokio::task::spawn_blocking(move || starts.recv_timeout(Duration::from_secs(30)))
        .await
        .expect("join")
        .expect("started");
    task.abort();
    assert!(task.await.is_err());
    assert_eq!(
        fetcher.fetch(request("https://cdn.example/a")).await,
        Err(FetchError::TooManyLookups)
    );
    release.send(()).expect("release");
    tokio::time::timeout(Duration::from_secs(30), async {
        while fetcher.lookups.available_permits() == 0 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("the place is free");
    assert_eq!(connections.load(Ordering::Relaxed), 0);
}

#[tokio::test(start_paused = true)]
async fn a_lookup_that_hangs_ends_the_fetch_and_connects_to_nothing() {
    let (resolver, starts, release) = hanging();
    let fetcher = PinnedFetcher::with(resolver, answering(|_| panic!("connected")), 1);
    let task = tokio::spawn(async move { fetcher.fetch(request("https://cdn.example/a")).await });
    tokio::task::spawn_blocking(move || starts.recv_timeout(Duration::from_secs(30)))
        .await
        .expect("join")
        .expect("started");
    tokio::time::advance(TOTAL_BUDGET).await;
    assert_eq!(task.await.expect("join"), Err(FetchError::TimedOut));
    release.send(()).expect("release");
}

#[tokio::test]
async fn a_failed_lookup_frees_its_place() {
    let fetcher = PinnedFetcher::with(
        resolving(&["127.0.0.1"]),
        answering(|_| panic!("connected")),
        1,
    );
    for _ in 0..2 {
        assert_eq!(
            fetcher.fetch(request("https://cdn.example/a")).await,
            Err(FetchError::ResolvesToPrivateAddress)
        );
    }
}

/// The real client, and a listener that records what it is sent.
#[tokio::test]
async fn the_client_connects_to_the_checked_address_and_names_the_host_in_tls() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let port = listener.local_addr().expect("address").port();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.expect("accept");
        let mut hello = vec![0; 4096];
        let read = stream.read(&mut hello).await.expect("read");
        hello.truncate(read);
        hello
    });
    let result = get(
        request(&format!("https://cdn.example:{port}/a")),
        Endpoint {
            address: address("127.0.0.1"),
            tls_server_name: "cdn.example".into(),
        },
        Duration::from_secs(10),
    )
    .await;
    assert!(result.is_err(), "the listener has no certificate");
    let hello = server.await.expect("join");
    assert_eq!(hello[0], 22, "a TLS handshake");
    assert!(hello.windows(11).any(|bytes| bytes == b"cdn.example"));
}

#[test]
fn debug_output_names_no_address() {
    let shown = format!("{:?}", request("https://cdn.example/secret"));
    assert_eq!(shown, "FetchRequest { .. }");
}
