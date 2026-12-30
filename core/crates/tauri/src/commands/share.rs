// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/ActivityShareSheet.swift, whitenoise-android's share/OutboundShare.kt
// (presentOutboundShareFailure: no target, or sharing did not open) and whitenoise-ios/whitenoise-ios/Components/
// WNPhotoSourcePicker.swift; save_to_photos from whitenoise-android's ui/conversation/media/MediaViewer.kt (the viewer's
// Save into the gallery) and MediaStoreSave.kt
//! The share sheet, the photo picker and the photo library. See plugins/share/README.md.

pub use pc_domain::api::share::*;

pc_domain::share_api!(table_commands $);
