// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/RemoteImageLoader.swift (fetching, limits, failures), and
// whitenoise-mac/whitenoise-mac/Core/AvatarAssetReads.swift
//! Pictures of people and groups for the web view, over the scheme `avatar`. Bytes never cross as JSON.
//!
//! `avatar://localhost/<scope>/asset/<revision>/<reference>` is a picture MDK keeps, and
//! `avatar://localhost/<scope>/picture/<address>` one that a profile names. The path is percent-encoded as a whole.
//! `avatar://localhost/welcome/picture/<address>` is one that a profile names while no account's scope is open: the
//! inviter's picture on the welcome of somebody who opened an invite link before having a profile (UI spec P0, card 9).

use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use marmot_app::{AvatarAssetRef, AvatarAvailability, MAX_AVATAR_BATCH_BYTES};
use tauri::http::{Response, StatusCode, header};
use tokio::{sync::OnceCell, time::Instant};

use super::{
    People,
    address::image_url,
    fetch::{FetchRequest, Transport},
};
use crate::{
    ipc::{U64Text, redact},
    runtime::AppRuntime,
    scope::SessionState,
};

const MAX_PICTURE_BYTES: usize = 2 * 1024 * 1024;
const PICTURE_TIMEOUT: Duration = Duration::from_secs(12);
const ACCEPT: &str = "image/avif,image/webp,image/apng,image/png,image/jpeg,image/gif,image/heic,image/heif,*/*;q=0.8";
/// Long enough that scrolling does not ask again and again, short enough that a picture comes back soon.
const FAILURE_TTL: Duration = Duration::from_secs(60);
const MAX_FAILURES: usize = 500;
const MAX_CACHED_BYTES: usize = 20 * 1024 * 1024;

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Picture {
    media_type: &'static str,
    bytes: Vec<u8>,
}
redact!(Picture);

type Fetch = Arc<OnceCell<Option<Arc<Picture>>>>;

#[derive(Default)]
struct Cache {
    /// Cleared caches keep nothing that was asked for before.
    generation: u64,
    pictures: HashMap<String, Arc<Picture>>,
    order: VecDeque<String>,
    bytes: usize,
    failures: HashMap<String, Instant>,
    under_way: HashMap<String, Fetch>,
}

/// Profile pictures, fetched once and kept in memory.
#[derive(Default)]
pub(crate) struct Pictures {
    cache: Mutex<Cache>,
}

impl Pictures {
    fn cache(&self) -> MutexGuard<'_, Cache> {
        self.cache.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn clear(&self) {
        let mut cache = self.cache();
        let generation = cache.generation + 1;
        *cache = Cache {
            generation,
            ..Cache::default()
        };
    }

    /// The picture at an address somebody published. Those who ask at the same time share one fetch.
    async fn picture(&self, transport: &Transport, address: &str) -> Option<Arc<Picture>> {
        let url = image_url(address)?;
        let key = url.to_string();
        let (fetch, generation) = {
            let mut cache = self.cache();
            if let Some(picture) = cache.pictures.get(&key).cloned() {
                cache.order.retain(|kept| *kept != key);
                cache.order.push_back(key);
                return Some(picture);
            }
            if let Some(until) = cache.failures.get(&key) {
                if Instant::now() < *until {
                    return None;
                }
                cache.failures.remove(&key);
            }
            let fetch = cache.under_way.entry(key.clone()).or_default().clone();
            (fetch, cache.generation)
        };
        let request = FetchRequest {
            url,
            accept: ACCEPT,
            timeout: PICTURE_TIMEOUT,
            max_bytes: MAX_PICTURE_BYTES,
            media_types: &[],
        };
        let picture = fetch
            .get_or_init(|| async {
                let bytes = transport(request).await.ok()?;
                let media_type = media_type(&bytes)?;
                Some(Arc::new(Picture { media_type, bytes }))
            })
            .await
            .clone();
        let mut cache = self.cache();
        if cache.generation == generation && cache.under_way.remove(&key).is_some() {
            match &picture {
                Some(picture) => cache.keep(key, picture.clone()),
                None => cache.fail(key),
            }
        }
        picture
    }
}

impl Cache {
    fn keep(&mut self, key: String, picture: Arc<Picture>) {
        self.bytes += picture.bytes.len();
        self.pictures.insert(key.clone(), picture);
        self.order.push_back(key);
        while self.bytes > MAX_CACHED_BYTES {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            if let Some(gone) = self.pictures.remove(&oldest) {
                self.bytes -= gone.bytes.len();
            }
        }
    }

    fn fail(&mut self, key: String) {
        let now = Instant::now();
        if self.failures.len() >= MAX_FAILURES {
            self.failures.retain(|_, until| now < *until);
        }
        if self.failures.len() >= MAX_FAILURES {
            let oldest = self.failures.iter().min_by_key(|(_, until)| **until);
            if let Some(oldest) = oldest.map(|(key, _)| key.clone()) {
                self.failures.remove(&oldest);
            }
        }
        self.failures.insert(key, now + FAILURE_TTL);
    }
}

/// What the bytes are, whatever the server called them. Drawings (SVG) are no pictures here.
fn media_type(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, ..] => Some("image/png"),
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => Some("image/gif"),
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => Some("image/webp"),
        [_, _, _, _, b'f', b't', b'y', b'p', brand @ ..] => match brand.get(..4)? {
            b"avif" | b"avis" => Some("image/avif"),
            b"heic" | b"heix" | b"hevc" | b"heim" | b"heis" | b"mif1" | b"msf1" => {
                Some("image/heic")
            }
            _ => None,
        },
        _ => None,
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Wanted {
    Asset(String),
    Picture(String),
}

/// Who asks: an account's scope, or the welcome before there is any.
#[derive(Debug, PartialEq, Eq)]
enum Asker {
    Scope(U64Text),
    /// Only a picture that a profile names, and only while no scope is open.
    Welcome,
}

/// Who asks and what is wanted, in the path of an address.
fn parse(path: &str) -> Option<(Asker, Wanted)> {
    let path = percent_encoding::percent_decode_str(path.strip_prefix('/')?)
        .decode_utf8()
        .ok()?;
    let (scope, rest) = path.split_once('/')?;
    let asker = match scope {
        "welcome" => Asker::Welcome,
        _ => Asker::Scope(U64Text(scope.parse().ok()?)),
    };
    let (kind, rest) = rest.split_once('/')?;
    let wanted = match kind {
        // The revision is there so that a newer picture has another address.
        "asset" if asker != Asker::Welcome => Wanted::Asset(rest.split_once('/')?.1.to_owned()),
        "picture" => Wanted::Picture(rest.to_owned()),
        _ => return None,
    };
    Some((asker, wanted))
}

/// Answers the web view. Whatever is wrong is "not found", so that nothing can be told from it.
pub(crate) async fn respond(
    path: &str,
    runtime: &AppRuntime,
    session: &SessionState,
    people: &People,
) -> Response<Vec<u8>> {
    match read(path, runtime, session, people).await {
        Some((media_type, bytes)) => answer(StatusCode::OK, Some(&media_type), bytes),
        None => not_found(),
    }
}

pub(crate) fn not_found() -> Response<Vec<u8>> {
    answer(StatusCode::NOT_FOUND, None, Vec::new())
}

async fn read(
    path: &str,
    runtime: &AppRuntime,
    session: &SessionState,
    people: &People,
) -> Option<(String, Vec<u8>)> {
    let (asker, wanted) = parse(path)?;
    let scope = match asker {
        Asker::Scope(scope_id) => Some(session.scope(scope_id.into()).ok()?),
        // Once an account is open, its scope asks.
        Asker::Welcome if session.active_scope().is_none() => None,
        Asker::Welcome => return None,
    };
    let reference = match wanted {
        Wanted::Picture(address) => {
            let picture = people.pictures.picture(&people.transport, &address).await?;
            return Some((picture.media_type.to_owned(), picture.bytes.clone()));
        }
        Wanted::Asset(reference) => AvatarAssetRef::from_opaque(&reference).ok()?,
    };
    let scope = scope?;
    let lease = runtime.lease().ok()?;
    let read = lease
        .runtime
        .read_avatar_assets(
            &scope.account().account_ref,
            vec![reference],
            MAX_AVATAR_BATCH_BYTES,
        )
        .await
        .ok()?
        .into_iter()
        .next()?
        .result;
    // The previous picture is shown while a newer one is fetched.
    let readable = matches!(
        read.status.availability,
        AvatarAvailability::Ready | AvatarAvailability::Stale
    );
    let image = read.image.filter(|_| readable)?;
    Some((
        image.format().media_type().to_owned(),
        image.bytes().to_vec(),
    ))
}

fn answer(status: StatusCode, media_type: Option<&str>, bytes: Vec<u8>) -> Response<Vec<u8>> {
    let mut response = Response::builder()
        .status(status)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CACHE_CONTROL, "no-store")
        // The app's page reads the own picture when re-cropping it. Only pages in this web view reach the scheme.
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; sandbox",
        );
    if let Some(media_type) = media_type {
        response = response.header(header::CONTENT_TYPE, media_type);
    }
    response.body(bytes).unwrap_or_default()
}

#[cfg(test)]
pub(crate) mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;
    use crate::people::fetch::FetchError;

    pub(crate) const PNG: &[u8] = b"\x89PNG\r\n\x1a\nrest";
    const ADDRESS: &str = "https://cdn.example/a.png";

    fn counting(answer: Result<Vec<u8>, FetchError>) -> (Transport, Arc<AtomicUsize>) {
        let calls = Arc::new(AtomicUsize::new(0));
        let counted = calls.clone();
        let transport: Transport = Arc::new(move |request| {
            assert_eq!(request.max_bytes, MAX_PICTURE_BYTES);
            counted.fetch_add(1, Ordering::Relaxed);
            let answer = answer.clone();
            Box::pin(async move {
                tokio::task::yield_now().await;
                answer
            })
        });
        (transport, calls)
    }

    #[test]
    fn an_address_names_a_scope_and_what_is_wanted() {
        let encoded = |path: &str| {
            let set = percent_encoding::NON_ALPHANUMERIC;
            let path = percent_encoding::utf8_percent_encode(path, set).to_string();
            parse(&format!("/{path}"))
        };
        assert_eq!(
            encoded("7/asset/3/a:b/c?d"),
            Some((Asker::Scope(U64Text(7)), Wanted::Asset("a:b/c?d".into())))
        );
        let address = "https://cdn.example/a%20b.png?x=1";
        assert_eq!(
            encoded(&format!("7/picture/{address}")),
            Some((Asker::Scope(U64Text(7)), Wanted::Picture(address.into())))
        );
        // Before any account: a picture that a profile names, and nothing that MDK keeps.
        assert_eq!(
            encoded(&format!("welcome/picture/{address}")),
            Some((Asker::Welcome, Wanted::Picture(address.into())))
        );
        for bad in [
            "",
            "7",
            "7/asset/3",
            "x/picture/a",
            "7/other/a",
            "welcome",
            "welcome/asset/3/a",
        ] {
            assert_eq!(encoded(bad), None, "{bad}");
        }
    }

    #[test]
    fn pictures_are_told_by_their_bytes() {
        let cases: [(&[u8], Option<&str>); 10] = [
            (PNG, Some("image/png")),
            (b"\xff\xd8\xff\xe0", Some("image/jpeg")),
            (b"GIF89a..", Some("image/gif")),
            (b"RIFF\0\0\0\0WEBPVP8 ", Some("image/webp")),
            (b"\0\0\0\x1cftypavif", Some("image/avif")),
            (b"\0\0\0\x1cftypheic", Some("image/heic")),
            (b"\0\0\0\x1cftypisom", None),
            (b"<svg xmlns='http://www.w3.org/2000/svg'/>", None),
            (b"<html>", None),
            (b"", None),
        ];
        for (bytes, expected) in cases {
            assert_eq!(media_type(bytes), expected);
        }
    }

    #[tokio::test]
    async fn a_picture_is_fetched_once_for_everybody_who_asks() {
        let (transport, calls) = counting(Ok(PNG.to_vec()));
        let pictures = Pictures::default();
        let (a, b) = tokio::join!(
            pictures.picture(&transport, ADDRESS),
            pictures.picture(&transport, ADDRESS)
        );
        assert_eq!(a.expect("picture").media_type, "image/png");
        assert!(b.is_some());
        assert!(pictures.picture(&transport, ADDRESS).await.is_some());
        assert_eq!(calls.load(Ordering::Relaxed), 1);
        pictures.clear();
        assert!(pictures.picture(&transport, ADDRESS).await.is_some());
        assert_eq!(calls.load(Ordering::Relaxed), 2);
    }

    #[tokio::test]
    async fn an_unsafe_address_is_not_fetched() {
        let transport: Transport = Arc::new(|_| panic!("fetched"));
        let pictures = Pictures::default();
        for address in ["http://cdn.example/a.png", "https://127.0.0.1/a.png", ""] {
            assert!(pictures.picture(&transport, address).await.is_none());
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_failure_is_not_tried_again_for_a_minute() {
        for answer in [Err(FetchError::TooLarge), Ok(b"<svg/>".to_vec())] {
            let (transport, calls) = counting(answer);
            let pictures = Pictures::default();
            for _ in 0..3 {
                assert!(pictures.picture(&transport, ADDRESS).await.is_none());
            }
            assert_eq!(calls.load(Ordering::Relaxed), 1);
            tokio::time::advance(FAILURE_TTL).await;
            assert!(pictures.picture(&transport, ADDRESS).await.is_none());
            assert_eq!(calls.load(Ordering::Relaxed), 2);
        }
    }

    #[tokio::test]
    async fn what_is_kept_is_bounded() {
        let mut cache = Cache::default();
        let big = Arc::new(Picture {
            media_type: "image/png",
            bytes: vec![0; MAX_PICTURE_BYTES],
        });
        for n in 0..12 {
            cache.keep(n.to_string(), big.clone());
        }
        assert!(cache.bytes <= MAX_CACHED_BYTES);
        assert!(!cache.pictures.contains_key("0") && cache.pictures.contains_key("11"));
        for n in 0..MAX_FAILURES + 20 {
            cache.fail(n.to_string());
        }
        assert_eq!(cache.failures.len(), MAX_FAILURES);
    }

    #[test]
    fn answers_are_taken_for_nothing_but_pictures() {
        let response = answer(StatusCode::OK, Some("image/png"), PNG.to_vec());
        assert_eq!(response.headers()["x-content-type-options"], "nosniff");
        assert_eq!(response.headers()["access-control-allow-origin"], "*");
        assert_eq!(response.headers()["content-type"], "image/png");
    }
}
