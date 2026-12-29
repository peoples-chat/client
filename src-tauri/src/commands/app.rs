// SPDX-License-Identifier: AGPL-3.0-only
//! The build and the app itself.

pub use pc_domain::api::app::*;

pc_domain::app_api!(table_commands $);

/// What this build is. Cargo and the build script say it of the app; the core is a crate of its own.
pub(crate) fn about() -> AppInfo {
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
        let info = about();
        // Cargo built in the version of Cargo.toml; the release sets the same one in tauri.conf.json (scripts/version.ts).
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).expect("tauri.conf.json");
        assert_eq!(Some(info.version.as_str()), conf["version"].as_str());
        assert_eq!(info.mdk_version, "0.24.0");
        assert_eq!(info.mdk_commit, "17ed88612429cab69d16886fd2660a4572bbfd75");
    }

    #[test]
    fn app_info_is_serialised_in_camel_case() {
        let json = serde_json::to_value(about()).expect("serialise");
        assert!(json.get("mdkVersion").is_some());
        assert!(json.get("mdkCommit").is_some());
    }

    /// Cargo drops a patch without failing when another version is locked; MDK v0.24.0 relies on this one for SQLCipher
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
