// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Conversation/AttachmentHandoff.swift and
// whitenoise-mac/whitenoise-mac/Core/AttachmentHandoff.swift
//! The system's protection for the copy of an attachment that is lent (pc-domain's `media::read::handoff`), which asks
//! for it before anything sees the copy.

use std::path::Path;

/// MDK's copy stays readable on an iPhone that is locked. Before anything sees it, it is made unreadable then.
#[cfg(target_vendor = "apple")]
pub(crate) fn protect(path: &Path) -> bool {
    use objc2_foundation::{
        NSDictionary, NSFileManager, NSFileProtectionComplete, NSFileProtectionKey, NSString,
    };

    if !cfg!(target_os = "ios") {
        return true;
    }
    let Some(path) = path.to_str() else {
        return false;
    };
    let path = NSString::from_str(path);
    let files = NSFileManager::defaultManager();
    // SAFETY: the key and its value are constants of Foundation, which documents that they belong together.
    let set = unsafe {
        let attributes = NSDictionary::from_slices::<NSString>(
            &[NSFileProtectionKey],
            &[NSFileProtectionComplete.as_ref()],
        );
        files.setAttributes_ofItemAtPath_error(&attributes, &path)
    };
    if set.is_err() {
        return false;
    }
    let Ok(attributes) = files.attributesOfItemAtPath_error(&path) else {
        return false;
    };
    // SAFETY: as above.
    let (key, complete) = unsafe { (NSFileProtectionKey, NSFileProtectionComplete) };
    match attributes.objectForKey(key) {
        Some(applied) => applied
            .downcast_ref::<NSString>()
            .is_some_and(|applied| applied == complete),
        // The simulator protects nothing and says nothing.
        None => cfg!(target_abi = "sim"),
    }
}

#[cfg(not(target_vendor = "apple"))]
pub(crate) fn protect(_path: &Path) -> bool {
    true
}
