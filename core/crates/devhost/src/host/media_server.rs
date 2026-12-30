// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no dev host.
//! A world's media server: where the cores of its people put what they send and their pictures, and get them from.
//! It is in this process, on a port of its own, and keeps what it is given in memory, as it was given: attachments
//! and group pictures arrive encrypted, profile pictures do not.
//!
//! It answers the part of Blossom that MDK uses: `PUT /upload` with the blob's hash in `X-SHA-256`, and `GET`, `HEAD`
//! and `DELETE /<hash>`, with or without an extension. It does not look at who uploads, and trusts the hash it is
//! told: the only clients it has are the cores of its world, and MDK checks what it gets back against the hash.

use std::{
    collections::HashMap,
    convert::Infallible,
    io,
    sync::{Arc, Mutex, PoisonError},
    time::{SystemTime, UNIX_EPOCH},
};

use http_body_util::{BodyExt as _, Full, Limited};
use hyper::{
    Method, Request, Response, StatusCode,
    body::{Bytes, Incoming},
    header::{self, HeaderName, HeaderValue},
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::TokioIo;
use serde_json::json;
use tokio::{net::TcpListener, task::JoinHandle};

use super::server::is_this_machine;

/// The most one blob may be: what MDK uploads at most.
const BLOB_LIMIT: usize = 512 * 1024 * 1024;

/// A blob and what its uploader said it is.
type Blob = (Option<HeaderValue>, Bytes);

/// The blobs by their hash, in lower-case hex.
type Blobs = Arc<Mutex<HashMap<String, Blob>>>;

/// What a media server keeps, as another one can be given it.
pub(crate) type Kept = HashMap<String, Blob>;

pub(crate) struct MediaServer {
    url: String,
    kept: Blobs,
    serving: JoinHandle<()>,
}

impl MediaServer {
    /// Starts one on a free port of this machine's own address.
    #[cfg(test)]
    pub(crate) async fn start() -> io::Result<Self> {
        Self::start_with(0, Kept::new()).await
    }

    /// The same on that port, or on a free one for 0, keeping those blobs from the start: what another one kept
    /// ([`MediaServer::kept`]).
    pub(crate) async fn start_with(port: u16, blobs: Kept) -> io::Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", port)).await?;
        let url = format!("http://{}", listener.local_addr()?);
        let blobs = Arc::new(Mutex::new(blobs));
        let (base, kept) = (url.clone(), blobs.clone());
        let serving = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let (base, kept) = (base.clone(), kept.clone());
                tokio::spawn(async move {
                    let service = service_fn(move |request| {
                        let (base, kept) = (base.clone(), kept.clone());
                        async move { Ok::<_, Infallible>(respond(&base, &kept, request).await) }
                    });
                    // A connection that fails is a core that went away.
                    let _ = http1::Builder::new()
                        .serve_connection(TokioIo::new(stream), service)
                        .await;
                });
            }
        });
        Ok(Self {
            url,
            kept: blobs,
            serving,
        })
    }

    /// Everything it keeps now.
    pub(crate) fn kept(&self) -> Kept {
        let kept = self.kept.lock().unwrap_or_else(PoisonError::into_inner);
        kept.clone()
    }

    /// Its address, as a core's configuration names a media server.
    pub(crate) fn url(&self) -> &str {
        &self.url
    }
}

impl Drop for MediaServer {
    fn drop(&mut self) {
        self.serving.abort();
    }
}

fn answer(
    status: StatusCode,
    media_type: Option<HeaderValue>,
    body: Bytes,
) -> Response<Full<Bytes>> {
    let mut response = Response::new(Full::new(body));
    *response.status_mut() = status;
    if let Some(media_type) = media_type {
        response
            .headers_mut()
            .insert(header::CONTENT_TYPE, media_type);
    }
    response
}

fn nothing(status: StatusCode) -> Response<Full<Bytes>> {
    answer(status, None, Bytes::new())
}

/// A hash as Blossom writes it: 64 hex digits. In lower case.
fn hash_of(text: &str) -> Option<String> {
    (text.len() == 64 && text.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .then(|| text.to_ascii_lowercase())
}

async fn respond(base: &str, blobs: &Blobs, request: Request<Incoming>) -> Response<Full<Bytes>> {
    let said = |name| {
        request
            .headers()
            .get(name)
            .and_then(|value: &HeaderValue| value.to_str().ok())
    };
    // Only by this machine's own name, and never for a page: a page of any site in the developer's browser could
    // otherwise read and write here.
    if !said(header::HOST).is_some_and(is_this_machine)
        || request.headers().contains_key(header::ORIGIN)
    {
        return nothing(StatusCode::FORBIDDEN);
    }
    let path = request.uri().path().trim_start_matches('/').to_owned();
    if request.method() == Method::PUT && path == "upload" {
        let Some(hash) = said(HeaderName::from_static("x-sha-256")).and_then(hash_of) else {
            return nothing(StatusCode::BAD_REQUEST);
        };
        let media_type = request.headers().get(header::CONTENT_TYPE).cloned();
        let body = Limited::new(request.into_body(), BLOB_LIMIT)
            .collect()
            .await;
        let Ok(body) = body.map(|body| body.to_bytes()) else {
            return nothing(StatusCode::PAYLOAD_TOO_LARGE);
        };
        let uploaded = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |since| since.as_secs());
        let described = json!({
            "url": format!("{base}/{hash}"),
            "sha256": hash,
            "size": body.len(),
            "type": media_type.as_ref().and_then(|said| said.to_str().ok()).unwrap_or("application/octet-stream"),
            "uploaded": uploaded,
        });
        blobs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(hash, (media_type, body));
        return answer(
            StatusCode::OK,
            Some(HeaderValue::from_static("application/json")),
            described.to_string().into(),
        );
    }
    // `<hash>` or `<hash>.<extension>`.
    let Some(hash) = hash_of(path.split('.').next().unwrap_or_default()) else {
        return nothing(StatusCode::NOT_FOUND);
    };
    let mut blobs = blobs.lock().unwrap_or_else(PoisonError::into_inner);
    match *request.method() {
        // To a HEAD the body is not sent, only how long it is.
        Method::GET | Method::HEAD => match blobs.get(&hash) {
            Some((media_type, body)) => answer(StatusCode::OK, media_type.clone(), body.clone()),
            None => nothing(StatusCode::NOT_FOUND),
        },
        Method::DELETE => match blobs.remove(&hash) {
            Some(_) => nothing(StatusCode::OK),
            None => nothing(StatusCode::NOT_FOUND),
        },
        _ => nothing(StatusCode::METHOD_NOT_ALLOWED),
    }
}

#[cfg(test)]
mod tests {
    use crate::host::testing::{request, runtime};

    use super::*;

    const HASH: &str = "9f86d081884c7d659a2feae0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

    fn port_of(server: &MediaServer) -> u16 {
        let port = server.url().rsplit_once(':').expect("a port").1;
        port.parse().expect("a number")
    }

    #[test]
    fn it_keeps_what_it_is_given_and_gives_it_back_until_it_is_deleted() {
        runtime().block_on(async {
            let server = MediaServer::start().await.expect("a server");
            let port = port_of(&server);
            let at = format!("/{HASH}");
            assert_eq!(request(port, "GET", &at, &[], "").await.status, 404);

            // The hash in any case; the answer names it in lower case, at this server.
            let given = [
                ("X-SHA-256", &*HASH.to_uppercase()),
                ("Content-Type", "image/png"),
            ];
            let put = request(port, "PUT", "/upload", &given, "test").await;
            assert_eq!(put.status, 200);
            let described = put.json();
            assert_eq!(described["url"], format!("{}/{HASH}", server.url()));
            assert_eq!(described["sha256"], HASH);
            assert_eq!(described["size"], 4);
            assert_eq!(described["type"], "image/png");

            for path in [at.clone(), format!("{at}.png")] {
                let got = request(port, "GET", &path, &[], "").await;
                assert_eq!((got.status, &*got.body), (200, &b"test"[..]), "{path}");
                assert_eq!(got.header("content-type"), Some("image/png"));
            }
            let head = request(port, "HEAD", &at, &[], "").await;
            assert_eq!(
                (head.status, head.header("content-length")),
                (200, Some("4"))
            );
            assert!(head.body.is_empty());

            assert_eq!(request(port, "DELETE", &at, &[], "").await.status, 200);
            assert_eq!(request(port, "GET", &at, &[], "").await.status, 404);
            assert_eq!(request(port, "DELETE", &at, &[], "").await.status, 404);
        });
    }

    #[test]
    fn it_takes_only_a_blob_with_its_hash_at_upload() {
        runtime().block_on(async {
            let server = MediaServer::start().await.expect("a server");
            let port = port_of(&server);
            let put = |path: &'static str, hash: &'static str| async move {
                let given = [("X-SHA-256", hash)];
                request(port, "PUT", path, &given, "test").await.status
            };
            assert_eq!(
                request(port, "PUT", "/upload", &[], "test").await.status,
                400
            );
            assert_eq!(put("/upload", "9f86d0").await, 400);
            assert_eq!(put("/elsewhere", HASH).await, 404);
            assert_eq!(
                request(port, "POST", &format!("/{HASH}"), &[], "")
                    .await
                    .status,
                405
            );
        });
    }

    /// A page of any site, open in the developer's browser, reaches this machine's ports. It is not answered, and
    /// neither is a name that only resolves to this machine.
    #[test]
    fn it_answers_no_page_and_only_by_this_machine_s_own_name() {
        runtime().block_on(async {
            let server = MediaServer::start().await.expect("a server");
            let port = port_of(&server);
            let hash = [("X-SHA-256", HASH)];
            assert_eq!(
                request(port, "PUT", "/upload", &hash, "test").await.status,
                200
            );
            let at = format!("/{HASH}");
            for from in [
                ("Origin", "http://localhost:5173"),
                ("Origin", "https://example.com"),
                ("Host", "example.com"),
            ] {
                assert_eq!(
                    request(port, "GET", &at, &[from], "").await.status,
                    403,
                    "{from:?}"
                );
                let put = request(port, "PUT", "/upload", &[from, hash[0]], "other").await;
                assert_eq!(put.status, 403, "{from:?}");
            }
            assert_eq!(request(port, "GET", &at, &[], "").await.body, b"test");
        });
    }
}
