// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Components/WNPhotoSourcePicker.swift (the picked files the app copied)
// and whitenoise-mac/whitenoise-mac/Views/MessengerShellView.swift (the composer's `.fileImporter`), as the core asks
// for them
//! The files the system hands the app, as far as the commands ask for them: where the copy is that a phone's picker
//! made, and a computer's open panel. Which file goes into a draft, and what is made of it, is decided in
//! `media::write`. The picker itself, the share sheet and what another app shared are the app's
//! (src-tauri/src/commands/share.rs) until they move (docs/core-split/README.md, P2.2).

use std::path::PathBuf;

use async_trait::async_trait;

/// What a computer's open panel gave.
#[derive(Debug, PartialEq, Eq)]
pub enum OpenPanel {
    /// The files the user chose, in that order; none when the user closed the panel.
    Chosen(Vec<PathBuf>),
    /// No open panel here: a phone.
    Unsupported,
    /// The panel did not open.
    Failed,
}

#[async_trait]
pub trait Picker: Send + Sync {
    /// Where the copy is that the phone's picker made and `handle` names. None when no such handle was given, or its
    /// copy was released.
    fn picked_path(&self, handle: &str) -> Option<PathBuf>;

    /// Opens the computer's panel for several files with one of `extensions`. `filter_name` is what Windows and Linux
    /// show for the filter.
    async fn choose_files(&self, filter_name: String, extensions: Vec<&'static str>) -> OpenPanel;
}

/// A system that picked nothing and has no panel: a test's.
pub struct NoPicker;

#[async_trait]
impl Picker for NoPicker {
    fn picked_path(&self, _: &str) -> Option<PathBuf> {
        None
    }

    async fn choose_files(&self, _: String, _: Vec<&'static str>) -> OpenPanel {
        OpenPanel::Unsupported
    }
}
