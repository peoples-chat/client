// SPDX-License-Identifier: AGPL-3.0-only
//! Pictures of stickers and custom emoji for the web view, over the scheme `sticker`. Bytes never cross as JSON.
//!
//! `sticker://localhost/<scope>/<picture>` is a picture that a command of that scope fetched or read, after MDK checked it.
//! A picture is named by the hash of its bytes, so an address never shows another one.

use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use tauri::{
    Manager, UriSchemeContext, UriSchemeResponder, Wry,
    http::{Request, Response, StatusCode, header},
};

use crate::{
    ipc::{U64Text, redact},
    scope::SessionState,
};

/// As much as a few full packs. What is dropped is fetched again when it is shown again.
const MAX_HELD_BYTES: usize = 48 * 1024 * 1024;

pub(crate) struct Picture {
    media_type: String,
    bytes: Vec<u8>,
}
redact!(Picture);

#[derive(Default)]
struct Held {
    pictures: HashMap<String, Arc<Picture>>,
    /// The longest unused first.
    order: VecDeque<String>,
    bytes: usize,
}

/// The pictures an account's front end was given. They go with the account's scope.
#[derive(Default)]
pub(crate) struct HeldPictures {
    held: Mutex<Held>,
}

impl HeldPictures {
    fn held(&self) -> MutexGuard<'_, Held> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Keeps a picture and answers its id. `sha256` is the hash of its bytes.
    pub(crate) fn hold(&self, sha256: String, media_type: String, bytes: Vec<u8>) -> String {
        let mut held = self.held();
        if held.pictures.contains_key(&sha256) {
            held.order.retain(|known| *known != sha256);
        } else {
            held.bytes += bytes.len();
            let picture = Arc::new(Picture { media_type, bytes });
            held.pictures.insert(sha256.clone(), picture);
        }
        held.order.push_back(sha256.clone());
        while held.bytes > MAX_HELD_BYTES {
            let Some(oldest) = held.order.pop_front() else {
                break;
            };
            if let Some(gone) = held.pictures.remove(&oldest) {
                held.bytes -= gone.bytes.len();
            }
        }
        sha256
    }

    fn get(&self, id: &str) -> Option<Arc<Picture>> {
        let mut held = self.held();
        let picture = held.pictures.get(id).cloned()?;
        held.order.retain(|known| known != id);
        held.order.push_back(id.to_owned());
        Some(picture)
    }
}

/// Serves pictures to the web view.
pub(crate) fn serve(
    context: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let session = context.app_handle().try_state::<SessionState>();
    responder.respond(respond(request.uri().path(), session.as_deref()));
}

/// Whatever is wrong is "not found", so that nothing can be told from it.
pub(crate) fn respond(path: &str, session: Option<&SessionState>) -> Response<Vec<u8>> {
    let found = session.and_then(|session| {
        let (scope, id) = parse(path)?;
        session.scope(scope.into()).ok()?.pictures().get(&id)
    });
    let response = Response::builder()
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CACHE_CONTROL, "no-store")
        .header(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; sandbox",
        );
    match found {
        Some(picture) => response
            .header(header::CONTENT_TYPE, &picture.media_type)
            .body(picture.bytes.clone()),
        None => response.status(StatusCode::NOT_FOUND).body(Vec::new()),
    }
    .unwrap_or_default()
}

/// The scope and the picture in the path of an address, which is percent-encoded as a whole.
fn parse(path: &str) -> Option<(U64Text, String)> {
    let path = percent_encoding::percent_decode_str(path.strip_prefix('/')?)
        .decode_utf8()
        .ok()?;
    let (scope, id) = path.split_once('/')?;
    Some((U64Text(scope.parse().ok()?), id.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_names_a_scope_and_a_picture() {
        for path in ["/7/abcd", "/7%2Fabcd"] {
            assert_eq!(parse(path), Some((U64Text(7), "abcd".to_owned())));
        }
        for bad in ["", "/", "/7", "/x/abcd"] {
            assert_eq!(parse(bad), None, "{bad}");
        }
        assert_eq!(respond("/7/abcd", None).status(), StatusCode::NOT_FOUND);
    }

    #[test]
    fn what_is_held_is_bounded_and_what_is_used_stays() {
        let held = HeldPictures::default();
        let hold = |number: u32| {
            let bytes = vec![0_u8; 4 * 1024 * 1024];
            held.hold(number.to_string(), "image/png".into(), bytes)
        };
        for number in 0..12 {
            assert_eq!(hold(number), number.to_string());
        }
        assert!(held.get("0").is_some());
        hold(1); // Again, as when it is shown twice.
        hold(12);
        assert!(held.get("2").is_none(), "the longest unused one went");
        assert!(["0", "1", "12"].iter().all(|id| held.get(id).is_some()));
        assert!(held.held().bytes <= MAX_HELD_BYTES);
    }
}
