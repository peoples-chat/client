// SPDX-License-Identifier: AGPL-3.0-only
// The cases of whitenoise-ios/Shared/RemoteGiphyMedia.swift (validatedMediaURL) and
// whitenoise-ios/whitenoise-ios/Conversation/GiphyRemoteMedia.swift (GiphyPlaybackLoadState.failed)
//! Without a network: the transport is the tests'.

use std::sync::{
    Arc, Mutex,
    atomic::{AtomicUsize, Ordering},
};

use pc_media::gif::sample;

use super::*;

const GIF: &str = "https://media.giphy.com/media/abc/giphy.gif";

fn answering(answer: Result<Vec<u8>, FetchError>) -> (Transport, Arc<Mutex<Vec<FetchRequest>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let kept = seen.clone();
    let transport: Transport = Arc::new(move |request| {
        kept.lock().expect("requests").push(request);
        let answer = answer.clone();
        Box::pin(async move { answer })
    });
    (transport, seen)
}

#[test]
fn only_a_gif_at_giphys_media_hosts_is_fetched() {
    for good in [
        GIF,
        "https://i.giphy.com/abc.gif",
        "https://media4.giphy.com/media/abc/200.GIF",
        "https://MEDIA2.giphy.com/media/abc/giphy.gif?cid=1",
    ] {
        assert!(gif_url(good).is_some(), "{good}");
    }
    for bad in [
        "http://media.giphy.com/media/abc/giphy.gif",
        "https://media.giphy.com:8443/media/abc/giphy.gif",
        "https://user@media.giphy.com/media/abc/giphy.gif",
        "https://giphy.com/media/abc/giphy.gif",
        "https://mediax.giphy.com/media/abc/giphy.gif",
        "https://media.giphy.com.evil.example/abc/giphy.gif",
        "https://evil.example/media.giphy.com/giphy.gif",
        // Films and WebP need GIPHY's search service, and its key.
        "https://media.giphy.com/media/abc/giphy.mp4",
        "https://media.giphy.com/media/abc/giphy.webp",
        "https://media.giphy.com/media/abc/giphy",
        "https://media.giphy.com/media/abc/giphy.gif extra",
        "",
    ] {
        assert!(gif_url(bad).is_none(), "{bad}");
    }
}

#[tokio::test]
async fn the_request_is_white_noises() {
    let gif = sample(64, 36, 4);
    let (transport, seen) = answering(Ok(gif.clone()));
    assert_eq!(
        load(&transport, GIF).await,
        RemoteGifLoad::Loaded {
            data: STANDARD.encode(gif),
            width: 64,
            height: 36,
        }
    );
    let seen = seen.lock().expect("requests");
    let [request] = seen.as_slice() else {
        panic!("one request");
    };
    assert_eq!(request.url.as_str(), GIF);
    assert_eq!(request.accept, "image/gif");
    assert_eq!(request.timeout, Duration::from_secs(12));
    assert_eq!(request.max_bytes, 5 * 1024 * 1024);
    assert_eq!(
        request.media_types,
        &["image/gif", "application/octet-stream"]
    );
}

#[tokio::test]
async fn an_address_that_is_not_a_gif_at_giphy_asks_nobody() {
    let calls = Arc::new(AtomicUsize::new(0));
    let counted = calls.clone();
    let transport: Transport = Arc::new(move |_| {
        counted.fetch_add(1, Ordering::Relaxed);
        Box::pin(async { Ok(b"GIF89a".to_vec()) })
    });
    for address in [
        "https://media.giphy.com/media/abc/giphy.mp4",
        "https://evil.example/a.gif",
    ] {
        assert_eq!(load(&transport, address).await, RemoteGifLoad::Unavailable);
    }
    assert_eq!(calls.load(Ordering::Relaxed), 0);
}

#[tokio::test]
async fn what_is_wrong_with_the_gif_is_final_and_the_network_may_be_tried_again() {
    for (answer, expected) in [
        (Ok(Vec::new()), RemoteGifLoad::Unavailable),
        // Not a GIF, one that does not move, and one with something after its end.
        (Ok(b"GIF89a".to_vec()), RemoteGifLoad::Unavailable),
        (Ok(sample(16, 16, 1)), RemoteGifLoad::Unavailable),
        (
            Ok([sample(64, 36, 4), vec![0]].concat()),
            RemoteGifLoad::Unavailable,
        ),
        (Err(FetchError::TooLarge), RemoteGifLoad::Unavailable),
        (Err(FetchError::HttpStatus(404)), RemoteGifLoad::Unavailable),
        (Err(FetchError::HttpStatus(410)), RemoteGifLoad::Unavailable),
        (
            Err(FetchError::UnsupportedMediaType),
            RemoteGifLoad::Unavailable,
        ),
        (
            Err(FetchError::ResolvesToPrivateAddress),
            RemoteGifLoad::Unavailable,
        ),
        (Err(FetchError::UnsafeRedirect), RemoteGifLoad::Unavailable),
        (
            Err(FetchError::TooManyRedirects),
            RemoteGifLoad::Unavailable,
        ),
        (Err(FetchError::HttpStatus(503)), RemoteGifLoad::Failed),
        (Err(FetchError::TimedOut), RemoteGifLoad::Failed),
        (Err(FetchError::ResolutionFailed), RemoteGifLoad::Failed),
        (Err(FetchError::TooManyLookups), RemoteGifLoad::Failed),
        (Err(FetchError::Failed), RemoteGifLoad::Failed),
    ] {
        let shown = format!("{answer:?}");
        let (transport, _) = answering(answer);
        assert!(load(&transport, GIF).await == expected, "{shown}");
    }
}

#[test]
fn the_answer_has_the_shape_the_front_end_reads() {
    let json = |load: RemoteGifLoad| serde_json::to_value(load).expect("json");
    assert_eq!(
        json(RemoteGifLoad::Loaded {
            data: "R0lG".into(),
            width: 64,
            height: 36,
        }),
        serde_json::json!({ "type": "loaded", "data": "R0lG", "width": 64, "height": 36 })
    );
    assert_eq!(
        json(RemoteGifLoad::Unavailable),
        serde_json::json!({ "type": "unavailable" })
    );
    assert_eq!(
        json(RemoteGifLoad::Failed),
        serde_json::json!({ "type": "failed" })
    );
}
