// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Conversation/LinkPreviewLoader.swift, LinkPreviewSettingsStore.swift,
// whitenoise-mac/whitenoise-mac/Core/LinkPreview/LinkPreviewLoader.swift and LinkPreviewPreference.swift
//! Link previews: the title, summary and picture of the first link of a message, and the card of a public Nostr event it
//! names. The page is fetched here, over HTTPS only, through the pinned fetch of `people::fetch` (public addresses only, no
//! cookies, no proxy, five redirects, 12 seconds an address, 2 MiB); its picture goes through the `avatar` scheme like any
//! picture somebody named. Nothing is fetched while "Show link previews" is off. The commands are in
//! commands/link_previews.rs. See docs/link-previews.md.

pub(crate) mod metadata;
pub mod nostr;
mod settings;
pub(crate) use pc_rules::preview_text as text;

use std::{
    collections::{HashMap, VecDeque},
    path::Path,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use serde::Serialize;
use specta::Type;
use tauri::{AppHandle, Manager};
use tokio::sync::{OnceCell, Semaphore};
use url::Url;

pub use nostr::{NostrEventBody, NostrEventCard, NostrEventPreview, NostrEventPreviewState};
pub(crate) use settings::FILE_NAME as SETTINGS_FILE;
pub use settings::LinkPreviewSettings;

use self::metadata::{MAX_SCANNED_BYTES, PageMetadata};
use crate::{
    ipc::redact,
    people::{FetchError, FetchRequest, PageTransport, PinnedFetcher, image_url},
};

/// `ContentSanitizer.maxImageURLLength`: no longer address is fetched or kept.
pub(crate) const MAX_URL_BYTES: usize = 2048;
/// `LinkPreviewLoader.maximumConcurrentLoads`.
const MAX_CONCURRENT_LOADS: usize = 3;
/// `metadataCache.countLimit`.
const MAX_CACHED_PAGES: usize = 300;
/// The time of `URLRequest`, which White Noise's pinned fetch takes for each address.
const PAGE_TIMEOUT: Duration = Duration::from_secs(12);
const ACCEPT: &str = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1";
const HTML: &[&str] = &["text/html", "application/xhtml+xml"];
/// The links of one message that are looked at.
pub(crate) const MAX_CANDIDATES: usize = 64;

/// What a card shows for a link.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LinkPreview {
    /// The link of the message the card opens.
    pub url: String,
    /// Without `www.`.
    pub host: Option<String>,
    pub title: Option<String>,
    pub summary: Option<String>,
    /// For the `avatar` scheme's `picture` path: the web view loads nothing from the network.
    pub image_url: Option<String>,
}
redact!(LinkPreview);

/// What became of a preview that was asked for.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum LinkPreviewLoad {
    Loaded {
        preview: LinkPreview,
    },
    /// No link may be fetched, or the page has nothing to show: asking again gives the same.
    Nothing,
    /// The network failed: the next time the message is on screen it is asked again.
    Failed,
    /// "Show link previews" is off, and nothing was fetched.
    Off,
}
redact!(LinkPreviewLoad);

/// Why a command about the choice of previews failed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LinkPreviewErrorCode {
    /// The platform names no folder for the app's files.
    Unavailable,
    /// The choice could not be written. Nothing changed.
    Unwritable,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, serde::Deserialize, Type)]
pub struct LinkPreviewError {
    pub code: LinkPreviewErrorCode,
}

impl LinkPreviewError {
    pub const UNAVAILABLE: Self = Self {
        code: LinkPreviewErrorCode::Unavailable,
    };
    pub const UNWRITABLE: Self = Self {
        code: LinkPreviewErrorCode::Unwritable,
    };
}

#[derive(Clone, PartialEq, Eq)]
enum Outcome {
    /// Kept: a page without a preview is not fetched again.
    Loaded(Option<PageMetadata>),
    /// Not kept.
    Failed,
}

type Shared = Arc<OnceCell<Outcome>>;

#[derive(Default)]
struct Cache {
    /// Cleared caches keep nothing that was under way before.
    generation: u64,
    pages: HashMap<String, Option<PageMetadata>>,
    order: VecDeque<String>,
    under_way: HashMap<String, Shared>,
}

impl Cache {
    fn keep(&mut self, key: String, page: Option<PageMetadata>) {
        if self.pages.insert(key.clone(), page).is_none() {
            self.order.push_back(key);
        }
        while self.order.len() > MAX_CACHED_PAGES {
            if let Some(oldest) = self.order.pop_front() {
                self.pages.remove(&oldest);
            }
        }
    }
}

/// The area's state.
pub struct LinkPreviews {
    transport: PageTransport,
    loads: Arc<Semaphore>,
    cache: Mutex<Cache>,
    /// What the file says, once read.
    enabled: Mutex<Option<bool>>,
}

impl LinkPreviews {
    pub(crate) fn new(transport: PageTransport) -> Self {
        Self {
            transport,
            loads: Arc::new(Semaphore::new(MAX_CONCURRENT_LOADS)),
            cache: Mutex::default(),
            enabled: Mutex::default(),
        }
    }

    fn cache(&self) -> MutexGuard<'_, Cache> {
        self.cache.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether previews are on, from the file in `folder` the first time.
    pub(crate) fn enabled(&self, folder: Option<&Path>) -> bool {
        let mut enabled = self.enabled.lock().unwrap_or_else(PoisonError::into_inner);
        *enabled.get_or_insert_with(|| folder.is_some_and(|folder| settings::read(folder).enabled))
    }

    pub(crate) fn set_enabled(
        &self,
        folder: &Path,
        on: bool,
    ) -> std::io::Result<LinkPreviewSettings> {
        let saved = settings::write(folder, on)?;
        *self.enabled.lock().unwrap_or_else(PoisonError::into_inner) = Some(on);
        Ok(saved)
    }

    /// Forgets every page, and lets no fetch still under way put one back (Erase App Data).
    pub(crate) fn clear(&self) {
        let mut cache = self.cache();
        let generation = cache.generation + 1;
        *cache = Cache {
            generation,
            ..Cache::default()
        };
        *self.enabled.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }

    /// The preview of the first of `candidates` that may be fetched: the links of a message, in the order it shows them.
    pub(crate) async fn preview(&self, candidates: &[String], enabled: bool) -> LinkPreviewLoad {
        if !enabled {
            return LinkPreviewLoad::Off;
        }
        let Some(url) = candidates
            .iter()
            .take(MAX_CANDIDATES)
            .find_map(|raw| image_url(raw))
        else {
            return LinkPreviewLoad::Nothing;
        };
        match self.metadata(url.clone()).await {
            Outcome::Loaded(Some(page)) => LinkPreviewLoad::Loaded {
                preview: LinkPreview {
                    host: url.host_str().and_then(text::display_host),
                    url: url.into(),
                    title: page.title,
                    summary: page.summary,
                    image_url: page.image_url.map(String::from),
                },
            },
            Outcome::Loaded(None) => LinkPreviewLoad::Nothing,
            Outcome::Failed => LinkPreviewLoad::Failed,
        }
    }

    /// The page at `url`, fetched once at a time however many messages link it.
    async fn metadata(&self, url: Url) -> Outcome {
        let key = url.to_string();
        let (shared, generation) = {
            let mut cache = self.cache();
            if let Some(page) = cache.pages.get(&key) {
                return Outcome::Loaded(page.clone());
            }
            let shared = cache.under_way.entry(key.clone()).or_default().clone();
            (shared, cache.generation)
        };
        let outcome = shared
            .get_or_init(|| async {
                let Ok(_place) = self.loads.clone().acquire_owned().await else {
                    return Outcome::Failed;
                };
                fetch(&self.transport, url).await
            })
            .await
            .clone();
        let mut cache = self.cache();
        if cache.generation == generation
            && cache.under_way.remove(&key).is_some()
            && let Outcome::Loaded(page) = &outcome
        {
            cache.keep(key, page.clone());
        }
        outcome
    }
}

/// Fetches the page and reads its `<head>`, against the address the redirects ended at.
async fn fetch(transport: &PageTransport, url: Url) -> Outcome {
    let request = FetchRequest {
        url,
        accept: ACCEPT,
        timeout: PAGE_TIMEOUT,
        max_bytes: MAX_SCANNED_BYTES,
        media_types: HTML,
    };
    match transport(request).await {
        Ok(page) => {
            let parsed =
                tokio::task::spawn_blocking(move || metadata::parse(&page.body, &page.url)).await;
            parsed.map_or(Outcome::Failed, Outcome::Loaded)
        }
        // Only HTML is read: anything else has nothing to show.
        Err(FetchError::UnsupportedMediaType | FetchError::InvalidRequest) => Outcome::Loaded(None),
        Err(_) => Outcome::Failed,
    }
}

/// Puts the area's state in the app's hands.
pub(crate) fn launch(app: &AppHandle) {
    app.manage(LinkPreviews::new(PinnedFetcher::page_transport()));
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
