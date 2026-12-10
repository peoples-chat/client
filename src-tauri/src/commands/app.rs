// SPDX-License-Identifier: AGPL-3.0-only
//! The build and the app itself.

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

area_commands!($ app [app_info]);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_info_names_the_app_and_mdk_versions() {
        let info = app_info();
        // Cargo built in the version of Cargo.toml; the release sets the same one in tauri.conf.json (scripts/version.ts).
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).expect("tauri.conf.json");
        assert_eq!(Some(info.version.as_str()), conf["version"].as_str());
        assert_eq!(info.mdk_version, "0.22.0");
        assert_eq!(info.mdk_commit, "6ef5a3480b93e1f7ba7ab2f12b997b6ce535b91b");
    }

    #[test]
    fn app_info_is_serialised_in_camel_case() {
        let json = serde_json::to_value(app_info()).expect("serialise");
        assert!(json.get("mdkVersion").is_some());
        assert!(json.get("mdkCommit").is_some());
    }

    /// Cargo drops a patch without failing when another version is locked; MDK v0.22.0 relies on this one for SQLCipher
    /// 4.20.0 (its Cargo.toml, RUSTSEC-2026-0502).
    #[test]
    fn sqlcipher_is_the_one_mdk_patches_in() {
        let lock = include_str!("../../Cargo.lock");
        assert!(!lock.contains("[[patch.unused]]"));
        assert!(lock.contains(
            "name = \"libsqlite3-sys\"\nversion = \"0.39.1\"\nsource = \"git+https://github.com/rusqlite/rusqlite.git?rev=0f1ab7393ae5d62d44a94a5a5107c00b23d4ed58"
        ));
    }
}
