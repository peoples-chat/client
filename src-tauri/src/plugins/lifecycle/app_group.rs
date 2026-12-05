// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/Shared/AppContainerConfig.swift
//! Where the App Group container keeps our files. The app and its notification extension share them, so there is no
//! second place to fall back to: it would split the account's data between the two.

use std::path::PathBuf;

/// The folder of this product in the container. The storage root is `Marmot` in it.
const PRODUCT_DIRECTORY: &str = "peoples.chat";

/// `identifier` is the App Group of the build's Info.plist, `container` asks the system for its container.
pub(super) fn app_data(
    identifier: Option<String>,
    container: impl FnOnce(&str) -> Option<PathBuf>,
) -> Option<PathBuf> {
    let identifier = identifier.filter(|identifier| !identifier.is_empty())?;
    Some(container(&identifier)?.join(PRODUCT_DIRECTORY))
}
