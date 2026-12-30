// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/Shared/RemoteGiphyMedia.swift (validatedMediaURL, isAllowedMediaHost), and in
// whitenoise-ios/whitenoise-ios/: Conversation/GiphyRemoteMedia.swift (GiphyRemoteMediaLoader, GiphyPlaybackLoadState.failed),
// Conversation/GiphySearchClient.swift (maximumMediaBytes) and Core/RemoteImageLoader.swift (RemoteImageFetch.request)
//! A GIF at GIPHY, which a message names by its address. The web view loads nothing from the network, so the back end
//! fetches it: only from GIPHY's media hosts, only a `.gif` (a film or WebP of an older app needs GIPHY's search service and
//! its key), through the pinned fetch of `people::fetch`. Its blocks are read before it is handed on: one that would be
//! too much work to play, or is not what GIPHY sends, is not shown (pc-media's `gif`).

use std::time::Duration;

use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Serialize;
use specta::Type;
use url::Url;

use pc_media::gif::{MAX_REMOTE_GIF_BYTES, admit_remote_gif};

use crate::people::{FetchError, FetchRequest, Transport, image_url};

/// `RemoteImageFetch.request`'s.
const TIMEOUT: Duration = Duration::from_secs(12);
const ACCEPT: &str = "image/gif";
const MEDIA_TYPES: &[&str] = &["image/gif", "application/octet-stream"];

/// What became of a GIF that was asked for.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum RemoteGifLoad {
    /// The GIF, in base64, and how large its pictures are.
    #[serde(rename_all = "camelCase")]
    Loaded {
        data: String,
        width: u32,
        height: u32,
    },
    /// A verdict on the GIF itself: asking again gives the same.
    Unavailable,
    /// The network failed: asking again may work.
    Failed,
}
crate::ipc::redact!(RemoteGifLoad);

/// `media.giphy.com`, `i.giphy.com`, and `media` with a number.
fn is_media_host(host: &str) -> bool {
    let Some(label) = host.strip_suffix(".giphy.com") else {
        return false;
    };
    if label == "media" || label == "i" {
        return true;
    }
    label
        .strip_prefix("media")
        .is_some_and(|digits| !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()))
}

/// The address of a GIF at GIPHY that may be fetched without GIPHY's key.
pub fn gif_url(raw: &str) -> Option<Url> {
    let url = image_url(raw)?;
    let plain = url.username().is_empty() && url.password().is_none() && url.port().is_none();
    let extension = url
        .path_segments()
        .and_then(|mut segments| segments.next_back())
        .and_then(|name| name.rsplit_once('.'))
        .map(|(_, extension)| extension.to_ascii_lowercase());
    (plain && url.host_str().is_some_and(is_media_host) && extension.as_deref() == Some("gif"))
        .then_some(url)
}

/// Fetches the GIF at `raw`.
pub async fn load(transport: &Transport, raw: &str) -> RemoteGifLoad {
    let Some(url) = gif_url(raw) else {
        return RemoteGifLoad::Unavailable;
    };
    let request = FetchRequest {
        url,
        accept: ACCEPT,
        timeout: TIMEOUT,
        max_bytes: MAX_REMOTE_GIF_BYTES,
        media_types: MEDIA_TYPES,
    };
    match transport(request).await {
        Ok(body) => match admit_remote_gif(&body) {
            Some(gif) => RemoteGifLoad::Loaded {
                data: STANDARD.encode(body),
                width: gif.width,
                height: gif.height,
            },
            None => RemoteGifLoad::Unavailable,
        },
        Err(error) => failed(error),
    }
}

/// Which failures are the GIF's, as `GiphyPlaybackLoadState.failed` tells them.
fn failed(error: FetchError) -> RemoteGifLoad {
    match error {
        FetchError::InvalidRequest
        | FetchError::HttpStatus(404 | 410)
        | FetchError::UnsupportedMediaType
        | FetchError::ResolvesToPrivateAddress
        | FetchError::UnsafeRedirect
        | FetchError::TooManyRedirects
        | FetchError::TooLarge => RemoteGifLoad::Unavailable,
        FetchError::HttpStatus(_)
        | FetchError::ResolutionFailed
        | FetchError::TooManyLookups
        | FetchError::TimedOut
        | FetchError::Failed => RemoteGifLoad::Failed,
    }
}

#[cfg(test)]
#[path = "giphy_tests.rs"]
mod tests;
