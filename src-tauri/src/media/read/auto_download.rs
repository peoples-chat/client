// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/MediaAutoDownloadPolicy.swift
//! What an account's user lets the app download by itself, by the kind of attachment and of network. A preference of this
//! device, so it is ours to keep, beside MDK's files.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::PathBuf,
    sync::{Mutex, MutexGuard, PoisonError},
};

use serde::{Deserialize, Serialize};
use specta::Type;

/// Whether this is a phone's build. What Tauri calls `mobile`, said without Tauri.
const ON_A_PHONE: bool = cfg!(any(target_os = "android", target_os = "ios"));

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MediaAutoDownloadType {
    Image,
    Audio,
    Video,
    Document,
}

impl MediaAutoDownloadType {
    const ALL: [Self; 4] = [Self::Image, Self::Audio, Self::Video, Self::Document];

    fn name(self) -> &'static str {
        match self {
            Self::Image => "image",
            Self::Audio => "audio",
            Self::Video => "video",
            Self::Document => "document",
        }
    }
}

/// What a connection is. It can be several at once.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum MediaNetwork {
    Wifi,
    Mobile,
    Metered,
}

impl MediaNetwork {
    const ALL: [Self; 3] = [Self::Wifi, Self::Mobile, Self::Metered];

    fn name(self) -> &'static str {
        match self {
            Self::Wifi => "wifi",
            Self::Mobile => "mobile",
            Self::Metered => "metered",
        }
    }

    /// What a connection counts as while only the web view tells, which knows whether there is one but not which. A
    /// computer's is Wi-Fi, as its cable is on the Mac. A phone's could be any, so it is all of them: what the user
    /// excluded on one of them is not downloaded.
    pub(crate) fn unknown(online: bool) -> BTreeSet<Self> {
        match (online, ON_A_PHONE) {
            (false, _) => BTreeSet::new(),
            (true, false) => BTreeSet::from([Self::Wifi]),
            (true, true) => BTreeSet::from(Self::ALL),
        }
    }
}

/// The choice for one kind of attachment. `wifiOnly` leaves metered connections out.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MediaAutoDownloadLevel {
    Never,
    WifiOnly,
    WifiAndCellular,
}

impl MediaAutoDownloadLevel {
    fn networks(self) -> &'static [MediaNetwork] {
        match self {
            Self::Never => &[],
            Self::WifiOnly => &[MediaNetwork::Wifi],
            Self::WifiAndCellular => &MediaNetwork::ALL,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MediaAutoDownloadLevels {
    pub image: MediaAutoDownloadLevel,
    pub audio: MediaAutoDownloadLevel,
    pub video: MediaAutoDownloadLevel,
    pub document: MediaAutoDownloadLevel,
}

/// What is enabled, by kind and network.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Matrix(BTreeSet<(MediaAutoDownloadType, MediaNetwork)>);

impl Default for Matrix {
    /// Photos and audio everywhere, video and files only on Wi-Fi that is not metered.
    fn default() -> Self {
        Self(BTreeSet::new())
            .setting(
                MediaAutoDownloadType::Image,
                MediaAutoDownloadLevel::WifiAndCellular,
            )
            .setting(
                MediaAutoDownloadType::Audio,
                MediaAutoDownloadLevel::WifiAndCellular,
            )
            .setting(
                MediaAutoDownloadType::Video,
                MediaAutoDownloadLevel::WifiOnly,
            )
            .setting(
                MediaAutoDownloadType::Document,
                MediaAutoDownloadLevel::WifiOnly,
            )
    }
}

impl Matrix {
    fn is_enabled(&self, kind: MediaAutoDownloadType, network: MediaNetwork) -> bool {
        self.0.contains(&(kind, network))
    }

    /// Enabled on mobile networks means everywhere, so that what an older version stored reads as a level too.
    fn level(&self, kind: MediaAutoDownloadType) -> MediaAutoDownloadLevel {
        if self.is_enabled(kind, MediaNetwork::Mobile) {
            MediaAutoDownloadLevel::WifiAndCellular
        } else if self.is_enabled(kind, MediaNetwork::Wifi) {
            MediaAutoDownloadLevel::WifiOnly
        } else {
            MediaAutoDownloadLevel::Never
        }
    }

    fn levels(&self) -> MediaAutoDownloadLevels {
        MediaAutoDownloadLevels {
            image: self.level(MediaAutoDownloadType::Image),
            audio: self.level(MediaAutoDownloadType::Audio),
            video: self.level(MediaAutoDownloadType::Video),
            document: self.level(MediaAutoDownloadType::Document),
        }
    }

    fn setting(mut self, kind: MediaAutoDownloadType, level: MediaAutoDownloadLevel) -> Self {
        self.0.retain(|(known, _)| *known != kind);
        self.0
            .extend(level.networks().iter().map(|network| (kind, *network)));
        self
    }

    /// Only when the kind is enabled for everything the connection is. Without one nothing is downloaded.
    fn allows(&self, kind: MediaAutoDownloadType, networks: &BTreeSet<MediaNetwork>) -> bool {
        !networks.is_empty()
            && networks
                .iter()
                .all(|network| self.is_enabled(kind, *network))
    }

    /// `type:network` pairs in a fixed order, as White Noise stores them.
    fn to_preference(&self) -> String {
        let mut cells = Vec::new();
        for kind in MediaAutoDownloadType::ALL {
            for network in MediaNetwork::ALL {
                if self.is_enabled(kind, network) {
                    cells.push(format!("{}:{}", kind.name(), network.name()));
                }
            }
        }
        cells.join(",")
    }

    fn from_preference(text: &str) -> Self {
        Self(
            text.split(',')
                .filter_map(|cell| {
                    let (kind, network) = cell.split_once(':')?;
                    let kind = MediaAutoDownloadType::ALL
                        .into_iter()
                        .find(|known| known.name() == kind)?;
                    let network = MediaNetwork::ALL
                        .into_iter()
                        .find(|known| known.name() == network)?;
                    Some((kind, network))
                })
                .collect(),
        )
    }
}

/// What an account may download by itself now.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Permission {
    pub(crate) images: bool,
    pub(crate) videos: bool,
    pub(crate) audio: bool,
    pub(crate) files: bool,
}

impl From<Permission> for marmot_app::AttachmentAutomaticPermission {
    fn from(value: Permission) -> Self {
        Self {
            images: value.images,
            videos: value.videos,
            audio: value.audio,
            files: value.files,
        }
    }
}

/// In the app's own data directory, beside MDK's folder.
pub(crate) const FILE: &str = "media-auto-download.json";

/// Every account's choices, and what the connection is now.
pub(crate) struct AutoDownload {
    /// None keeps the choices in memory only, when the platform names no data directory.
    file: Option<PathBuf>,
    state: Mutex<State>,
}

struct State {
    /// By account id. An account that chose nothing has the defaults.
    preferences: BTreeMap<String, String>,
    networks: BTreeSet<MediaNetwork>,
}

impl AutoDownload {
    pub(crate) fn open(file: Option<PathBuf>) -> Self {
        let preferences = file
            .as_ref()
            .and_then(|file| fs::read(file).ok())
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Self {
            file,
            state: Mutex::new(State {
                preferences,
                networks: BTreeSet::new(),
            }),
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn levels(&self, account_id_hex: &str) -> MediaAutoDownloadLevels {
        self.state().matrix(account_id_hex).levels()
    }

    pub(crate) fn set_level(
        &self,
        account_id_hex: &str,
        kind: MediaAutoDownloadType,
        level: MediaAutoDownloadLevel,
    ) -> MediaAutoDownloadLevels {
        let mut state = self.state();
        let matrix = state.matrix(account_id_hex).setting(kind, level);
        state
            .preferences
            .insert(account_id_hex.to_owned(), matrix.to_preference());
        self.save(&state);
        matrix.levels()
    }

    pub(crate) fn reset(&self, account_id_hex: &str) -> MediaAutoDownloadLevels {
        let mut state = self.state();
        if state.preferences.remove(account_id_hex).is_some() {
            self.save(&state);
        }
        Matrix::default().levels()
    }

    /// Whether that is another connection than before.
    pub(crate) fn set_networks(&self, networks: BTreeSet<MediaNetwork>) -> bool {
        let mut state = self.state();
        let changed = state.networks != networks;
        state.networks = networks;
        changed
    }

    /// Whether this kind comes by itself now, on this connection (iOS `MediaAutoDownloadStore.shouldAutoDownload`).
    pub(crate) fn allows_now(&self, account_id_hex: &str, kind: MediaAutoDownloadType) -> bool {
        let state = self.state();
        state.matrix(account_id_hex).allows(kind, &state.networks)
    }

    pub(crate) fn permission(&self, account_id_hex: &str) -> Permission {
        let state = self.state();
        let matrix = state.matrix(account_id_hex);
        let allows = |kind| matrix.allows(kind, &state.networks);
        Permission {
            images: allows(MediaAutoDownloadType::Image),
            videos: allows(MediaAutoDownloadType::Video),
            audio: allows(MediaAutoDownloadType::Audio),
            files: allows(MediaAutoDownloadType::Document),
        }
    }

    /// Best effort, as a preference is.
    fn save(&self, state: &State) {
        let Some(file) = &self.file else { return };
        let next = file.with_extension("new");
        let _ = file
            .parent()
            .map_or(Ok(()), fs::create_dir_all)
            .and_then(|()| serde_json::to_vec(&state.preferences).map_err(std::io::Error::other))
            .and_then(|bytes| fs::write(&next, bytes))
            .and_then(|()| fs::rename(&next, file));
    }
}

impl State {
    fn matrix(&self, account_id_hex: &str) -> Matrix {
        self.preferences
            .get(account_id_hex)
            .map_or_else(Matrix::default, |text| Matrix::from_preference(text))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use MediaAutoDownloadLevel::*;
    use MediaAutoDownloadType::*;
    use MediaNetwork::*;

    #[test]
    fn photos_and_audio_come_everywhere_and_the_rest_on_wifi_that_is_not_metered() {
        let matrix = Matrix::default();
        let on = |networks: &[MediaNetwork]| {
            let networks = networks.iter().copied().collect();
            MediaAutoDownloadType::ALL.map(|kind| matrix.allows(kind, &networks))
        };
        assert_eq!(on(&[Wifi]), [true, true, true, true]);
        assert_eq!(on(&[Mobile]), [true, true, false, false]);
        assert_eq!(
            on(&[Wifi, Metered]),
            [true, true, false, false],
            "a hotspot"
        );
        assert_eq!(on(&[]), [false; 4], "no connection");
        assert_eq!(
            matrix.levels(),
            MediaAutoDownloadLevels {
                image: WifiAndCellular,
                audio: WifiAndCellular,
                video: WifiOnly,
                document: WifiOnly,
            }
        );
    }

    #[test]
    fn the_strictest_rule_decides() {
        let matrix = Matrix::default().setting(Image, WifiOnly);
        let all = BTreeSet::from(MediaNetwork::ALL);
        assert!(!matrix.allows(Image, &all));
        assert!(matrix.allows(Audio, &all));
        let never = matrix.setting(Audio, Never);
        assert!(!never.allows(Audio, &BTreeSet::from([Wifi])));
        assert_eq!(never.level(Audio), Never);
    }

    #[test]
    fn a_preference_is_white_noises_and_unknown_parts_are_left_out() {
        let text = "image:wifi,image:mobile,image:metered,audio:wifi,audio:mobile,audio:metered,video:wifi,document:wifi";
        assert_eq!(Matrix::default().to_preference(), text);
        assert_eq!(Matrix::from_preference(text), Matrix::default());
        let odd = Matrix::from_preference("image:mobile,film:wifi,video,audio:moon,,video:wifi");
        assert_eq!(
            odd.level(Image),
            WifiAndCellular,
            "a cell of an old version"
        );
        assert_eq!((odd.level(Audio), odd.level(Video)), (Never, WifiOnly));
        assert_eq!(Matrix::from_preference("").to_preference(), "");
    }

    #[test]
    fn a_connection_the_web_view_tells_of() {
        assert!(MediaNetwork::unknown(false).is_empty());
        if !ON_A_PHONE {
            assert_eq!(MediaNetwork::unknown(true), BTreeSet::from([Wifi]));
        }
    }

    #[test]
    fn a_kind_comes_by_itself_now_only_where_its_level_and_the_connection_allow() {
        let store = AutoDownload::open(None);
        assert!(!store.allows_now("a", Image), "no connection yet");
        store.set_networks(BTreeSet::from([Wifi]));
        assert!(store.allows_now("a", Image), "the default");
        store.set_level("a", Image, Never);
        assert!(!store.allows_now("a", Image), "never");
        assert!(store.allows_now("b", Image), "another account's choice");
        store.set_level("a", Image, WifiOnly);
        assert!(store.allows_now("a", Image));
        store.set_networks(BTreeSet::from([Mobile]));
        assert!(!store.allows_now("a", Image), "Wi-Fi only, on mobile data");
        assert_eq!(store.allows_now("a", Image), store.permission("a").images);
    }

    #[test]
    fn choices_are_an_accounts_own_and_outlive_the_process() {
        let dir = tempfile::tempdir().expect("temporary directory");
        let file = dir.path().join("new").join(FILE);
        let store = AutoDownload::open(Some(file.clone()));
        assert_eq!(
            store.permission("a"),
            Permission::default(),
            "no connection yet"
        );
        assert!(store.set_networks(BTreeSet::from([Mobile])));
        assert!(!store.set_networks(BTreeSet::from([Mobile])), "the same");
        assert_eq!(store.set_level("a", Image, WifiOnly).image, WifiOnly);
        assert_eq!(store.set_level("a", Video, WifiAndCellular).image, WifiOnly);
        let only = Permission {
            videos: true,
            audio: true,
            ..Permission::default()
        };
        assert_eq!(store.permission("a"), only);
        let usual = Permission {
            images: true,
            audio: true,
            ..Permission::default()
        };
        assert_eq!(store.permission("b"), usual);

        let reopened = AutoDownload::open(Some(file.clone()));
        assert_eq!(reopened.levels("a"), store.levels("a"));
        assert_eq!(
            reopened.permission("a"),
            Permission::default(),
            "not the connection"
        );
        assert_eq!(reopened.reset("a"), Matrix::default().levels());
        let reopened = AutoDownload::open(Some(file.clone()));
        assert_eq!(reopened.levels("a"), Matrix::default().levels());
        fs::write(&file, "not JSON").expect("write");
        let damaged = AutoDownload::open(Some(file));
        assert_eq!(damaged.levels("a"), Matrix::default().levels());
        let memory = AutoDownload::open(None);
        assert_eq!(memory.set_level("a", Audio, Never).audio, Never);
    }
}
