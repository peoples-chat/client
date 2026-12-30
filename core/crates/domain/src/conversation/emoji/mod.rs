// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/emoji_set.rs
//! What emoji sets are on the wire. The commands are in api/emoji.rs. See docs/stickers.md.

pub mod installs;
pub mod library;

use std::collections::BTreeSet;

use marmot_app as app;
use serde::Serialize;
use specta::Type;

use crate::{ipc::redact, mutations::count};

/// Why an emoji of a set is not offered or was not installed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum EmojiSkipReason {
    /// Not 1 to 64 ASCII letters, digits, `-` and `_`.
    InvalidShortcode,
    /// Not a public HTTPS address.
    InvalidUrl,
    /// An earlier one has the shortcode.
    Duplicate,
    /// Past the number or the bytes a set may have.
    OverCap,
    DownloadFailed,
    /// Over 4 MiB, 4096 px per side or 200 frames.
    TooLarge,
    /// Not PNG, GIF, WebP or JPEG, or malformed.
    UnsupportedImage,
    /// The server called it something other than a picture.
    MimeMismatch,
}

impl From<app::AppEmojiSkipReason> for EmojiSkipReason {
    fn from(value: app::AppEmojiSkipReason) -> Self {
        use app::AppEmojiSkipReason as Native;
        match value {
            Native::InvalidShortcode => Self::InvalidShortcode,
            Native::InvalidUrl => Self::InvalidUrl,
            Native::Duplicate => Self::Duplicate,
            Native::OverCap => Self::OverCap,
            Native::DownloadFailed => Self::DownloadFailed,
            Native::TooLarge => Self::TooLarge,
            Native::UnsupportedImage => Self::UnsupportedImage,
            Native::MimeMismatch => Self::MimeMismatch,
        }
    }
}

/// An emoji that was skipped. `position` is there for one dropped when the set was read, `shortcode` when it is valid.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
pub struct EmojiSkip {
    pub position: Option<u32>,
    pub shortcode: Option<String>,
    pub reason: EmojiSkipReason,
}
redact!(EmojiSkip);

impl From<app::AppEmojiSkip> for EmojiSkip {
    fn from(value: app::AppEmojiSkip) -> Self {
        Self {
            position: value.position,
            shortcode: value.shortcode,
            reason: value.reason.into(),
        }
    }
}

/// An emoji of a set. Show the host of `url` to say where pictures come from; only `fetchEmojiSetAsset` loads it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
pub struct EmojiSetEmoji {
    pub shortcode: String,
    pub url: String,
}
redact!(EmojiSetEmoji);

/// What is installed of a set.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InstalledEmojiSetState {
    /// The version that was installed.
    pub event_id_hex: String,
    #[specta(type = u32)]
    pub created_at: u64,
    #[specta(type = u32)]
    pub installed_at: u64,
    pub emoji_count: u32,
    pub byte_len: u32,
    /// Another version is known; installing again takes it.
    pub update_available: bool,
}
redact!(InstalledEmojiSetState);

impl From<app::AppInstalledEmojiSetState> for InstalledEmojiSetState {
    fn from(value: app::AppInstalledEmojiSetState) -> Self {
        Self {
            event_id_hex: value.event_id_hex,
            created_at: value.created_at,
            installed_at: value.installed_at,
            emoji_count: value.emoji_count,
            byte_len: count(value.byte_len),
            update_available: value.update_available,
        }
    }
}

/// A set somebody published, or the loose emoji of an account's own list (`kind` 10030, empty `identifier`).
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EmojiSet {
    pub coordinate: String,
    pub kind: u16,
    pub author_pubkey_hex: String,
    pub identifier: String,
    /// Which version this is. Fetching its pictures and installing take it.
    pub event_id_hex: String,
    #[specta(type = u32)]
    pub created_at: u64,
    pub title: Option<String>,
    pub description: Option<String>,
    /// To say where it comes from; only `fetchEmojiSetCover` loads it.
    pub image_url: Option<String>,
    pub emoji: Vec<EmojiSetEmoji>,
    /// The hosts its pictures come from, sorted, to say so before anything is loaded.
    pub hosts: Vec<String>,
    /// At most 64; `skippedCount` counts all.
    pub skipped: Vec<EmojiSkip>,
    pub skipped_count: u32,
    pub installed: Option<InstalledEmojiSetState>,
}
redact!(EmojiSet);

impl From<app::AppEmojiSet> for EmojiSet {
    fn from(value: app::AppEmojiSet) -> Self {
        let addresses = value
            .image_url
            .iter()
            .chain(value.emoji.iter().map(|emoji| &emoji.url));
        let hosts = hosts(addresses);
        Self {
            coordinate: value.coordinate,
            kind: value.kind,
            author_pubkey_hex: value.author_pubkey_hex,
            identifier: value.identifier,
            event_id_hex: value.event_id_hex,
            created_at: value.created_at,
            title: value.title,
            description: value.description,
            image_url: value.image_url,
            emoji: value
                .emoji
                .into_iter()
                .map(|emoji| EmojiSetEmoji {
                    shortcode: emoji.shortcode,
                    url: emoji.url,
                })
                .collect(),
            hosts,
            skipped: value.skipped.into_iter().map(Into::into).collect(),
            skipped_count: value.skipped_count,
            installed: value.installed.map(Into::into),
        }
    }
}

/// The hosts of addresses, with their port when it is not the usual one; what is not an address is left out.
fn hosts<'a>(addresses: impl Iterator<Item = &'a String>) -> Vec<String> {
    let hosts: BTreeSet<String> = addresses
        .filter_map(|address| url::Url::parse(address).ok())
        .filter_map(|address| {
            let host = address.host_str()?;
            Some(match address.port() {
                Some(port) => format!("{host}:{port}"),
                None => host.to_owned(),
            })
        })
        .collect();
    hosts.into_iter().collect()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
pub struct EmojiSetSyncResult {
    pub discovered: u32,
    pub updated: u32,
    /// Every relay answered in full.
    pub complete: bool,
}

impl From<app::AppEmojiSetSyncResult> for EmojiSetSyncResult {
    fn from(value: app::AppEmojiSetSyncResult) -> Self {
        Self {
            discovered: value.discovered,
            updated: value.updated,
            complete: value.complete,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EmojiSetInstallResult {
    pub set: EmojiSet,
    pub installed_count: u32,
    /// First those that were dropped when the set was read.
    pub skipped: Vec<EmojiSkip>,
}
redact!(EmojiSetInstallResult);

impl From<app::AppEmojiSetInstallResult> for EmojiSetInstallResult {
    fn from(value: app::AppEmojiSetInstallResult) -> Self {
        Self {
            set: value.set.into(),
            installed_count: value.installed_count,
            skipped: value.skipped.into_iter().map(Into::into).collect(),
        }
    }
}

/// The account's own list, as suggestions. MDK never changes or publishes it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UserEmojiList {
    /// None: no relay has a list.
    pub event_id_hex: Option<String>,
    #[specta(type = Option<u32>)]
    pub created_at: Option<u64>,
    pub own_emoji: Option<EmojiSet>,
    pub sets: Vec<EmojiSet>,
    pub missing_set_coordinates: Vec<String>,
    /// When false, a missing set may exist.
    pub complete: bool,
}
redact!(UserEmojiList);

impl From<app::AppUserEmojiList> for UserEmojiList {
    fn from(value: app::AppUserEmojiList) -> Self {
        Self {
            event_id_hex: value.event_id_hex,
            created_at: value.created_at,
            own_emoji: value.own_emoji.map(Into::into),
            sets: value.sets.into_iter().map(Into::into).collect(),
            missing_set_coordinates: value.missing_set_coordinates,
            complete: value.complete,
        }
    }
}

/// A picture of a set that was fetched to be looked at: the web view can show `pictureId`. `shortcode` is null for the
/// cover. It is not stored.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EmojiSetAsset {
    pub set_coordinate: String,
    pub shortcode: Option<String>,
    pub mime: String,
    pub width: u32,
    pub height: u32,
    pub frames: u32,
    pub picture_id: String,
}
redact!(EmojiSetAsset);

/// How far an install is. `totalEmoji` is 0 until it has read the set.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EmojiSetInstallProgress {
    /// Stored, skipped or given up on.
    pub completed_emoji: u32,
    pub total_emoji: u32,
    pub transferred_bytes: u32,
}

impl From<app::EmojiSetInstallProgress> for EmojiSetInstallProgress {
    fn from(value: app::EmojiSetInstallProgress) -> Self {
        Self {
            completed_emoji: value.completed_emoji,
            total_emoji: value.total_emoji,
            transferred_bytes: count(value.transferred_bytes),
        }
    }
}

/// An installed emoji, for a picker.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InstalledCustomEmoji {
    pub set_coordinate: String,
    pub set_title: Option<String>,
    pub author_pubkey_hex: String,
    pub shortcode: String,
    pub mime: String,
    pub width: u32,
    pub height: u32,
    pub frames: u32,
    /// Of the stored bytes, fixed when it was installed.
    pub sha256: String,
    pub byte_len: u32,
    /// Another installed set has this shortcode too. The screen decides.
    pub shortcode_collision: bool,
}
redact!(InstalledCustomEmoji);

impl From<app::AppInstalledCustomEmoji> for InstalledCustomEmoji {
    fn from(value: app::AppInstalledCustomEmoji) -> Self {
        Self {
            set_coordinate: value.set_coordinate,
            set_title: value.set_title,
            author_pubkey_hex: value.author_pubkey_hex,
            shortcode: value.shortcode,
            mime: value.mime,
            width: value.width,
            height: value.height,
            frames: value.frames,
            sha256: value.sha256,
            byte_len: count(value.byte_len),
            shortcode_collision: value.shortcode_collision,
        }
    }
}

/// An installed emoji whose picture was read and checked: the web view can show `pictureId`.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InstalledCustomEmojiAsset {
    pub emoji: InstalledCustomEmoji,
    pub picture_id: String,
}
redact!(InstalledCustomEmojiAsset);

#[cfg(test)]
mod tests {
    #[test]
    fn a_set_says_the_hosts_its_pictures_come_from() {
        let addresses = [
            "https://emoji.example/a.png",
            "https://covers.example/cover.png",
            "https://emoji.example:8443/b.png",
            "https://emoji.example:443/c.png",
            "not an address",
        ]
        .map(String::from);
        assert_eq!(
            super::hosts(addresses.iter()),
            ["covers.example", "emoji.example", "emoji.example:8443"]
        );
    }
}
