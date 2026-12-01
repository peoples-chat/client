// SPDX-License-Identifier: AGPL-3.0-only
//! The commands the front end can call. Each is listed in bindings.rs, which generates its TypeScript.

use serde::Serialize;
use specta::Type;

/// What this build is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    /// The version of peoples.chat.
    pub version: String,
    /// The version of MDK (`marmot-app`) it links.
    pub mdk_version: String,
    /// The commit of MDK it links.
    pub mdk_commit: String,
}

/// The versions of the app and of MDK.
#[tauri::command]
#[specta::specta]
pub fn app_info() -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION").to_owned(),
        mdk_version: env!("MDK_VERSION").to_owned(),
        mdk_commit: env!("MDK_COMMIT").to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_info_names_the_app_and_mdk_versions() {
        let info = app_info();
        assert_eq!(info.version, "0.1.0");
        assert_eq!(info.mdk_version, "0.19.0");
        assert_eq!(info.mdk_commit, "3fce95465cdea1edc8456dbd1c6691d1c8dc1f2e");
    }

    #[test]
    fn app_info_is_serialised_in_camel_case() {
        let json = serde_json::to_value(app_info()).expect("serialise");
        assert!(json.get("mdkVersion").is_some());
        assert!(json.get("mdkCommit").is_some());
    }

    /// Cargo drops a patch without failing when another version is locked; MDK relies on this one for SQLCipher 4.17.
    #[test]
    fn sqlcipher_is_the_one_mdk_patches_in() {
        let lock = include_str!("../Cargo.lock");
        assert!(!lock.contains("[[patch.unused]]"));
        assert!(lock.contains(
            "name = \"libsqlite3-sys\"\nversion = \"0.38.1\"\nsource = \"git+https://github.com/rusqlite/rusqlite.git"
        ));
    }
}
