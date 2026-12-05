// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/sticker.rs
//! What sticker packs are on the wire, and the pictures of stickers and custom emoji for the web view. The commands are in
//! commands/stickers.rs. See docs/stickers.md.

pub(crate) mod pictures;

use marmot_app as app;
use serde::Serialize;
use specta::Type;

use crate::{chats::StickerRef, ipc::redact};

impl From<StickerRef> for app::AppStickerRef {
    fn from(value: StickerRef) -> Self {
        Self {
            pack_coordinate: value.pack_coordinate,
            shortcode: value.shortcode,
            plaintext_sha256: value.plaintext_sha256,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Sticker {
    pub pack_coordinate: String,
    pub shortcode: String,
    /// Where it is from. Not to be loaded: `fetchStickerAsset` checks what comes.
    pub url: String,
    /// The hash a `StickerRef` carries.
    pub plaintext_sha256: String,
    pub mime: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub alt: Option<String>,
    pub emoji: Option<String>,
}
redact!(Sticker);

impl From<app::AppSticker> for Sticker {
    fn from(value: app::AppSticker) -> Self {
        Self {
            pack_coordinate: value.pack_coordinate,
            shortcode: value.shortcode,
            url: value.url,
            plaintext_sha256: value.sha256,
            mime: value.mime,
            width: value.width,
            height: value.height,
            alt: value.alt,
            emoji: value.emoji,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StickerPack {
    pub coordinate: String,
    pub author_pubkey_hex: String,
    pub identifier: String,
    pub event_id_hex: String,
    #[specta(type = u32)]
    pub created_at: u64,
    pub title: String,
    pub description: Option<String>,
    pub cover: Option<Sticker>,
    pub stickers: Vec<Sticker>,
    pub license: Option<String>,
    pub installed: bool,
}
redact!(StickerPack);

impl From<app::AppStickerPack> for StickerPack {
    fn from(value: app::AppStickerPack) -> Self {
        Self {
            coordinate: value.coordinate,
            author_pubkey_hex: value.author_pubkey_hex,
            identifier: value.identifier,
            event_id_hex: value.event_id_hex,
            created_at: value.created_at,
            title: value.title,
            description: value.description,
            cover: value.cover.map(Into::into),
            stickers: value.stickers.into_iter().map(Into::into).collect(),
            license: value.license,
            installed: value.installed,
        }
    }
}

/// A sticker whose picture was fetched and checked: the web view can show `pictureId`.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StickerAsset {
    pub sticker: Sticker,
    pub picture_id: String,
}
redact!(StickerAsset);

impl StickerAsset {
    /// MDK checked that the sticker's hash is the hash of the bytes.
    pub(crate) fn held(asset: app::AppStickerAsset, pictures: &pictures::HeldPictures) -> Self {
        let app::AppStickerAsset { sticker, bytes } = asset;
        Self {
            picture_id: pictures.hold(sticker.sha256.clone(), sticker.mime.clone(), bytes),
            sticker: sticker.into(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StickerSyncResult {
    pub discovered: u32,
    pub updated: u32,
    pub installed: u32,
    /// Installs and removals that relays do not know yet.
    pub pending_operations: u32,
}

impl From<app::AppStickerSyncResult> for StickerSyncResult {
    fn from(value: app::AppStickerSyncResult) -> Self {
        Self {
            discovered: value.discovered,
            updated: value.updated,
            installed: value.installed,
            pending_operations: value.pending_operations,
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_fetched_sticker_is_named_by_its_hash_and_its_bytes_do_not_cross() {
        let asset = app::AppStickerAsset {
            sticker: app::AppSticker {
                pack_coordinate: "30031:PRIVATE:cats".into(),
                shortcode: "wave".into(),
                url: "https://cdn.example/hash.png".into(),
                sha256: "hash".into(),
                mime: "image/png".into(),
                width: Some(32),
                height: None,
                alt: None,
                emoji: Some("👋".into()),
            },
            bytes: vec![1, 2, 3],
        };
        let held = StickerAsset::held(asset, &pictures::HeldPictures::default());
        assert_eq!(format!("{held:?}"), "StickerAsset { .. }");
        assert_eq!(
            serde_json::to_value(&held).expect("serialise"),
            json!({
                "sticker": {
                    "packCoordinate": "30031:PRIVATE:cats",
                    "shortcode": "wave",
                    "url": "https://cdn.example/hash.png",
                    "plaintextSha256": "hash",
                    "mime": "image/png",
                    "width": 32,
                    "height": null,
                    "alt": null,
                    "emoji": "👋",
                },
                "pictureId": "hash",
            })
        );
    }
}
